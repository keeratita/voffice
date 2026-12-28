//! Application layer: stateful services, Space actor, session /
//! account tables, limits and SQLite persistence ownership. Must not depend
//! on HTTP/WS transport crates (axum/tower) or the infra adapter modules.

pub mod accounts;
pub mod db;
pub mod limits;
pub mod persistence;
pub mod redis;
pub mod session;
pub mod sfu;
pub mod space;
