//! Pure domain layer: deterministic rules with no axum, tokio,
//! persistence or IO dependencies — directly testable as value functions.

pub mod collision;
pub mod generated_layout_rules;
pub mod identity;
pub mod rate;
pub mod voice_policy;
