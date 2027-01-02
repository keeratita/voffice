//! Infrastructure layer: thin Axum HTTP/WS edges, configuration,
//! static/asset loading, tracing/metrics, RTC config endpoint.

pub mod attachments;
pub mod auth;
pub mod blob;
pub mod bookings;
pub mod config;
pub mod guest;
pub mod http_gzip;
pub mod invites;
pub mod map;
pub mod map_compiler;
pub mod maps;
pub mod members;
pub mod metrics;
pub mod reset;
pub mod reset_delivery;
pub mod rtc;
pub mod sfu;
pub mod state;
#[cfg(test)]
pub mod test_support;
pub mod wire_codec;
pub mod ws;
