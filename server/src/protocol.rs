//! Wire protocol facade: the single source of truth now lives in
//! the `voffice-contract` crate. This module re-exports the contract types so
//! existing server modules/integration tests keep their import path; any
//! frame/status/limit change happens in `server/contract` and regenerates the
//! client bindings + golden fixtures via `emit-contract`.

pub use voffice_contract::*;
