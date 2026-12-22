#![doc = include_str!("../README.md")]

mod client;
mod commands;
mod config;
mod error;
mod grpc;
mod helpers;
#[cfg(feature = "http")]
mod http;
#[allow(missing_docs, clippy::all)]
#[rustfmt::skip] // generated
mod pb;
mod types;
mod value;

#[cfg(test)]
mod tests;

pub use client::{Client, KeyIterator};
pub use config::{Options, Transport};
pub use error::Error;
pub use helpers::{Election, Job, Lease, Lock, Process, Queue, QueueAdd, Topic, TopicGroup, Worker};
pub use types::{
    AtomicResult, BitOperation, Check, GeoMember, GeoUnit, KeyEntry, KeyPage, KeyPageOptions, Operation, RateLimit, RateLimitResult,
    ScanKeysOptions, ScanKeysResult, ScanOptions, ScanResult, ScoreRange, SetOptions, StreamEntry, Ttl,
};
pub use value::Value;

/// The result of every call.
pub type Result<T> = std::result::Result<T, Error>;
