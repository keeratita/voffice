//! Deterministic 100-actor Criterion benchmark.
//!
//! Drives the real `SpaceHandle` actor with 100 joined participants at a
//! logical clock: one participant moves every tick, the actor recomputes scope
//! diffs, and every participant's outbox is drained as the WS pumps do. This
//! complements `tooling/perf/soak100.ts` (100 live WebSockets over time).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use criterion::{black_box, criterion_group, criterion_main, Criterion};
use voffice_server::config::{Config, TurnSettings};
use voffice_server::map;
use voffice_server::protocol::{Frame, FrameKind, MovePayload};
use voffice_server::session::{hue_of, Session, Store};
use voffice_server::space::SpaceHandle;

const ACTORS: usize = 100;
const TICK_MS: u64 = 50;
const START_NOW: u64 = 1_000;
const HALL_X: f64 = 1_250.0;
const HALL_Y: f64 = 520.0;

fn repo_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("server crate sits in the repo root")
        .to_path_buf()
}

fn handle(tag: &str) -> Arc<SpaceHandle> {
    let dir = tempfile::Builder::new()
        .prefix(&format!("voffice-bench-{tag}-"))
        .tempdir()
        .expect("temp data dir")
        .keep();
    let cfg = Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: repo_root().join("maps/office.json"),
        session_secret: "bench-secret".into(),
        invite: "bench-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().expect("origin"),
        turn: TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    });
    let map = Arc::new(map::load_and_audit(&cfg.map_file).expect("map + golden"));
    Arc::new(SpaceHandle::new(
        cfg,
        map,
        Store::new(),
        Vec::new(),
        Vec::new(),
    ))
}

fn session(id: &str, name: &str) -> Session {
    let now = SystemTime::now();
    Session {
        id: id.into(),
        username: name.to_lowercase(),
        name: name.into(),
        hue: hue_of(name),
        is_admin: false,
        created: now,
        expires: now + Duration::from_secs(3_600),
    }
}

fn move_frame(x: f64, y: f64) -> Frame {
    Frame::new(
        FrameKind::Move,
        serde_json::to_value(MovePayload {
            x,
            y,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: false,
        })
        .expect("move payload"),
    )
}

struct Swarm {
    hub: Arc<SpaceHandle>,
    ids: Vec<String>,
    next: AtomicU64,
    now: u64,
}

impl Swarm {
    fn new() -> Self {
        let hub = handle("100");
        let mut ids = Vec::with_capacity(ACTORS);
        for i in 0..ACTORS {
            let id = format!("bench-{i:03}");
            let s = session(&id, &format!("Bench {i:03}"));
            hub.join_at(&s, START_NOW + i as u64, HALL_X, HALL_Y)
                .expect("benchmark join accepted");
            ids.push(id);
        }
        hub.step_at(START_NOW + ACTORS as u64 + TICK_MS);
        // Flush connect bursts before measuring steady-state operation.
        for id in &ids {
            let _ = hub.drain(id);
        }
        Self {
            hub,
            ids,
            next: AtomicU64::new(0),
            now: START_NOW + ACTORS as u64 + TICK_MS,
        }
    }

    fn advance(&mut self) {
        let index = (self.next.fetch_add(1, Ordering::Relaxed) as usize) % self.ids.len();
        self.now += TICK_MS;
        let phase = ((self.next.load(Ordering::Relaxed) / self.ids.len() as u64) & 1) as usize;
        let offset = if phase == 0 { 2.0 } else { -2.0 };
        let moved = move_frame(HALL_X + offset, HALL_Y);
        self.hub.handle_at(self.now, &self.ids[index], moved);
        self.hub.step_at(self.now);
        for id in &self.ids {
            black_box(self.hub.drain(id));
        }
        black_box(self.hub.participant_count());
    }
}

fn actor_100(c: &mut Criterion) {
    let mut group = c.benchmark_group("actor_100");
    group.sample_size(30);
    group.measurement_time(Duration::from_secs(5));
    group.bench_function("100_actors_move_tick_flush", |b| {
        let mut swarm = Swarm::new();
        b.iter(|| swarm.advance());
    });
    group.finish();
}

criterion_group!(benches, actor_100);
criterion_main!(benches);
