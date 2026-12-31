//! RAII WebSocket attachment seam for `SpaceHandle`.
//!
//! Encapsulates per-session connection slot limits (`MAX_WS_PER_SESSION`),
//! join-generation fencing, replacement stop signals, outbox ownership, and
//! atomic disconnect teardown so transport callers cannot leak a candidate or
//! invoke the wrong cleanup path.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;
use voffice_contract::FastInbound;

use super::outbox::{OutEvent, SessionOutbox};
use super::{now_ms, JoinCapabilities, JoinClaimError, SpaceHandle};
use crate::protocol::WelcomePayload;
use crate::session::Session;

/// Per-session cap on concurrent WebSocket connections (pre-join included).
pub const MAX_WS_PER_SESSION: usize = 4;

pub(super) struct WsSessionSlot {
    pub(super) count: usize,
    /// Generation currently owning the participant/outbox row.
    pub(super) active_generation: u64,
    pub(super) active_stop: Option<watch::Sender<bool>>,
    /// Latest claimed join generation awaiting actor join confirmation.
    /// Replacing this does not signal the active owner until the new join succeeds.
    pub(super) candidate: Option<(u64, watch::Sender<bool>)>,
}

#[derive(Default)]
pub(super) struct WsRegistry {
    slots: Mutex<HashMap<String, WsSessionSlot>>,
    generation: AtomicU64,
}

impl WsRegistry {
    pub(super) fn reserve(&self, session_id: &str) -> bool {
        let mut map = self.slots.lock().unwrap();
        let slot = map.entry(session_id.to_string()).or_insert(WsSessionSlot {
            count: 0,
            active_generation: 0,
            active_stop: None,
            candidate: None,
        });
        if slot.count >= MAX_WS_PER_SESSION {
            return false;
        }
        slot.count += 1;
        true
    }

    fn release_socket(&self, session_id: &str) {
        let mut map = self.slots.lock().unwrap();
        let remove = match map.get_mut(session_id) {
            Some(slot) => {
                slot.count = slot.count.saturating_sub(1);
                slot.count == 0 && slot.active_generation == 0 && slot.candidate.is_none()
            }
            None => false,
        };
        if remove {
            map.remove(session_id);
        }
    }

    fn claim_candidate(&self, session_id: &str) -> (u64, watch::Receiver<bool>) {
        let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = watch::channel(false);
        let mut map = self.slots.lock().unwrap();
        let slot = map.entry(session_id.to_string()).or_insert(WsSessionSlot {
            count: 0,
            active_generation: 0,
            active_stop: None,
            candidate: None,
        });
        slot.candidate = Some((generation, tx));
        (generation, rx)
    }

    fn clear_candidate(&self, session_id: &str, generation: u64) {
        let mut map = self.slots.lock().unwrap();
        let remove = match map.get_mut(session_id) {
            Some(slot) => {
                if slot
                    .candidate
                    .as_ref()
                    .is_some_and(|(gen, _)| *gen == generation)
                {
                    slot.candidate = None;
                }
                slot.count == 0 && slot.active_generation == 0 && slot.candidate.is_none()
            }
            None => false,
        };
        if remove {
            map.remove(session_id);
        }
    }

    pub(super) fn lock_slots(&self) -> std::sync::MutexGuard<'_, HashMap<String, WsSessionSlot>> {
        self.slots.lock().unwrap()
    }
}

/// RAII lease reserving one per-session WebSocket slot before upgrade.
pub struct WsSocketLease {
    space: Arc<SpaceHandle>,
    session_id: String,
}

impl WsSocketLease {
    pub(super) fn new(space: Arc<SpaceHandle>, session_id: String) -> Self {
        Self { space, session_id }
    }

    /// Claim a candidate join generation bound to this session lease.
    /// Dropping the returned claim without joining clears the candidate automatically.
    pub fn claim_join(&self) -> WsJoinClaim {
        let (generation, stop_rx) = self.space.ws_registry.claim_candidate(&self.session_id);
        WsJoinClaim {
            space: self.space.clone(),
            session_id: self.session_id.clone(),
            generation,
            stop_rx: Some(stop_rx),
            pending: true,
        }
    }
}

impl Drop for WsSocketLease {
    fn drop(&mut self) {
        self.space.ws_registry.release_socket(&self.session_id);
    }
}

/// RAII candidate generation awaiting actor join confirmation.
/// Dropping before confirmation clears the candidate without disturbing any active owner.
pub struct WsJoinClaim {
    space: Arc<SpaceHandle>,
    session_id: String,
    generation: u64,
    stop_rx: Option<watch::Receiver<bool>>,
    pending: bool,
}

impl WsJoinClaim {
    /// Complete the actor join under this generation fence. On success, returns
    /// an owned [`WsAttachment`] whose `Drop` tears down the exact generation
    /// atomically; on error, clears the candidate cleanly.
    pub fn join_with_caps(
        mut self,
        session: &Session,
        x: f64,
        y: f64,
        caps: JoinCapabilities,
    ) -> Result<(WsAttachment, WelcomePayload), JoinClaimError> {
        let (welcome, outbox) = self.space.join_claimed_internal(
            session,
            now_ms(&self.space.base),
            x,
            y,
            caps,
            self.generation,
        )?;
        self.pending = false;
        let stop_rx = self
            .stop_rx
            .take()
            .expect("stop receiver present while claim is pending");
        Ok((
            WsAttachment {
                space: self.space.clone(),
                session_id: self.session_id.clone(),
                generation: self.generation,
                outbox,
                stop_rx,
                active: true,
            },
            welcome,
        ))
    }
}

impl Drop for WsJoinClaim {
    fn drop(&mut self) {
        if self.pending {
            self.space
                .ws_registry
                .clear_candidate(&self.session_id, self.generation);
        }
    }
}

/// Owned active WebSocket attachment to a Space participant.
/// Dropping or calling [`Self::detach`] atomically verifies generation
/// ownership and tears down the participant without disturbing a replacement.
pub struct WsAttachment {
    space: Arc<SpaceHandle>,
    session_id: String,
    generation: u64,
    outbox: SessionOutbox,
    stop_rx: watch::Receiver<bool>,
    active: bool,
}

impl WsAttachment {
    pub fn outbox(&self) -> &SessionOutbox {
        &self.outbox
    }

    pub fn drain_outbox(&self) -> Option<Vec<OutEvent>> {
        self.space.drain_outbox(&self.outbox, &self.session_id)
    }

    pub fn is_replaced(&self) -> bool {
        *self.stop_rx.borrow()
    }

    pub async fn replaced_changed(&mut self) -> Result<(), watch::error::RecvError> {
        self.stop_rx.changed().await
    }

    pub fn handle_inbound(&self, inbound: FastInbound<'_>) {
        self.space.handle_inbound(&self.session_id, inbound);
    }

    pub fn touch(&self) {
        self.space.touch(&self.session_id);
    }

    /// Atomically tear down this attachment if it still owns the participant.
    pub fn detach(self) -> bool {
        let now = now_ms(&self.space.base);
        self.detach_at(now)
    }

    /// Deterministic generation-fenced teardown for tests.
    #[doc(hidden)]
    pub fn detach_at(mut self, now: u64) -> bool {
        self.active = false;
        self.space
            .finish_ws_join_internal(now, &self.session_id, self.generation)
    }
}

impl Drop for WsAttachment {
    fn drop(&mut self) {
        if self.active {
            self.active = false;
            let now = now_ms(&self.space.base);
            self.space
                .finish_ws_join_internal(now, &self.session_id, self.generation);
        }
    }
}
