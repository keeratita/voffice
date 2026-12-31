//! Voffice server library target: the binary
//! (`main.rs`) is a thin shell around this crate so the crate is testable
//! from `server/tests/` (integration tests import modules by
//! `voffice_server:…`).
//!
//! Layering:
//!   domain/  pure deterministic rules (no axum/tokio/serde/IO)
//!   app/     stateful services, Space actor, persistence ownership
//!   infra/   thin Axum routes, WS pump, config, map/static adapters
//! Root module re-exports keep existing integration-test and binary import
//! paths (`voffice_server:space`, `voffice_server:config`, …) stable.

pub mod app;
pub mod domain;
pub mod infra;
pub mod messages;
pub mod protocol;

pub use app::{
    accounts, db, ephemeral_store, event_bus, limits, persistence, ports, redis, redis_async,
    session, sfu, space, whisper_store,
};
pub use infra::{
    attachments, auth, blob, bookings, config, guest, http_gzip, invites, map, map_compiler, maps,
    members, metrics, reset, rtc, wire_codec, ws,
};
