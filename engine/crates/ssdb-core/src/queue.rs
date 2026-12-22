//! Job queues (Phase 12, step 12.5; design `docs/superpowers/specs/2026-12-22-job-queues.md`).
//!
//! One record per queue, `q:<escaped name>` (a new prefix; KEYS and SCAN do
//! not show it), holds its jobs, repeat definitions, pause flag and rate
//! window as JSON. Every operation reads, edits and writes it under the queue's
//! key lock, so a job is never handed to two workers.
//!
//! A job is `waiting` (ready), `delayed` (ready at `runAt`), `active` (held by
//! a worker until `leaseUntil`), `completed` or `dead` (out of attempts).
//! Housekeeping runs at the start of every operation: delayed jobs whose time
//! has come become waiting, expired leases count as a failed attempt, due
//! repeats add a job, and old completed and dead jobs beyond the keep limits
//! are dropped.
use crate::core::{Core, CoreError, Result};
use crate::cron::Cron;
use crate::js_json;
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};
use serde::{Deserialize, Serialize};
use ssdb_storage::Storage;

/// The storage key of queue `name`.
pub fn queue_key(name: &str) -> String {
    format!("q:{}", keys::escape_key_name(name))
}

/// Completed and dead jobs kept per queue unless the queue says otherwise.
pub const DEFAULT_KEEP: usize = 1000;
/// Most jobs one `reserve` hands out.
pub const MAX_RESERVE: usize = 1000;

fn bad(message: impl Into<String>) -> CoreError {
    CoreError::Type(message.into())
}

/// How long to wait before retrying a failed job.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Backoff {
    /// `fixed` or `exponential`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Milliseconds (the first retry's wait for `exponential`).
    pub delay: u64,
}
impl Backoff {
    fn wait(&self, attempts_made: u32) -> u64 {
        if self.kind == "exponential" {
            self.delay
                .saturating_mul(1u64 << attempts_made.saturating_sub(1).min(30))
        } else {
            self.delay
        }
    }
}

/// How a job repeats.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Repeat {
    /// Every this many milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub every: Option<u64>,
    /// A five-field cron expression, UTC.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cron: Option<String>,
    /// Stop after this many runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

/// Options of [`Core::queue_add`].
#[derive(Clone, Debug, Default)]
pub struct AddOptions {
    /// Milliseconds before the job may run.
    pub delay: u64,
    /// Lower runs first; equal priorities run in the order added.
    pub priority: i64,
    /// Times the job may run before it is dead (at least 1).
    pub attempts: u32,
    /// Wait between attempts.
    pub backoff: Option<Backoff>,
    /// Caller-chosen ID: adding an ID that exists returns it and adds nothing.
    pub job_id: Option<String>,
    /// Make it a repeating job.
    pub repeat: Option<Repeat>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: String,
    data: String,
    state: String,
    priority: i64,
    attempts: u32,
    attempts_made: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backoff: Option<Backoff>,
    seq: u64,
    created_at: u64,
    run_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    worker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lease_until: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    progress: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    result: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    finished_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    repeat_key: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct RepeatDef {
    key: String,
    repeat: Repeat,
    data: String,
    priority: i64,
    attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backoff: Option<Backoff>,
    next: u64,
    runs: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct RateLimit {
    max: u32,
    per: u64,
    #[serde(default)]
    recent: Vec<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Queue {
    #[serde(default)]
    paused: bool,
    #[serde(default)]
    seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rate: Option<RateLimit>,
    #[serde(default)]
    repeats: Vec<RepeatDef>,
    #[serde(default)]
    jobs: Vec<Job>,
    #[serde(default = "default_keep")]
    keep_completed: usize,
    #[serde(default = "default_keep")]
    keep_dead: usize,
}
fn default_keep() -> usize {
    DEFAULT_KEEP
}
impl Default for Queue {
    fn default() -> Self {
        Self {
            paused: false,
            seq: 0,
            rate: None,
            repeats: vec![],
            jobs: vec![],
            keep_completed: DEFAULT_KEEP,
            keep_dead: DEFAULT_KEEP,
        }
    }
}

fn wire(value: &Value) -> String {
    js_json::stringify(&value.to_wire())
}
fn unwire(text: &str) -> Value {
    js_json::parse(text)
        .map(Value::from_wire)
        .unwrap_or(Value::Null)
}
fn s(text: impl Into<String>) -> Value {
    Value::String(text.into())
}
fn num(n: u64) -> Value {
    Value::Number(n as f64)
}
fn opt_num(n: Option<u64>) -> Value {
    n.map_or(Value::Null, num)
}

impl Job {
    fn to_value(&self) -> Value {
        Value::Object(vec![
            ("id".into(), s(&self.id)),
            ("data".into(), unwire(&self.data)),
            ("state".into(), s(&self.state)),
            ("priority".into(), Value::Number(self.priority as f64)),
            ("attempts".into(), num(u64::from(self.attempts))),
            ("attemptsMade".into(), num(u64::from(self.attempts_made))),
            ("createdAt".into(), num(self.created_at)),
            ("runAt".into(), num(self.run_at)),
            ("startedAt".into(), opt_num(self.started_at)),
            ("worker".into(), self.worker.as_ref().map_or(Value::Null, s)),
            ("leaseUntil".into(), opt_num(self.lease_until)),
            (
                "progress".into(),
                self.progress.as_deref().map_or(Value::Null, unwire),
            ),
            (
                "result".into(),
                self.result.as_deref().map_or(Value::Null, unwire),
            ),
            ("error".into(), self.error.as_ref().map_or(Value::Null, s)),
            ("finishedAt".into(), opt_num(self.finished_at)),
            (
                "repeatKey".into(),
                self.repeat_key.as_ref().map_or(Value::Null, s),
            ),
        ])
    }
    /// One attempt failed: retry (delayed by the backoff) or dead.
    fn failed(&mut self, error: String, now: u64) {
        self.error = Some(error);
        self.worker = None;
        self.lease_until = None;
        if self.attempts_made >= self.attempts {
            self.state = "dead".into();
            self.finished_at = Some(now);
        } else {
            let wait = self
                .backoff
                .as_ref()
                .map_or(0, |b| b.wait(self.attempts_made));
            self.run_at = now + wait;
            self.state = if wait > 0 { "delayed" } else { "waiting" }.into();
        }
    }
}

fn next_run(repeat: &Repeat, after: u64) -> Result<Option<u64>> {
    match (repeat.every, &repeat.cron) {
        (Some(every), None) if every > 0 => Ok(Some(after + every)),
        (None, Some(expr)) => Ok(Cron::parse(expr)?.next_after(after)),
        _ => Err(bad(
            "repeat takes exactly one of { every: ms } (more than 0) or { cron: \"m h dom mon dow\" }",
        )),
    }
}

impl Queue {
    fn job(&mut self, id: &str) -> Result<&mut Job> {
        self.jobs
            .iter_mut()
            .find(|j| j.id == id)
            .ok_or_else(|| bad(format!("No job {id} in this queue")))
    }
    fn housekeeping(&mut self, now: u64) {
        for job in &mut self.jobs {
            if job.state == "delayed" && job.run_at <= now {
                job.state = "waiting".into();
            }
            if job.state == "active" && job.lease_until.is_some_and(|t| t <= now) {
                job.failed(
                    "lease expired: the worker did not ack or fail in time".into(),
                    now,
                );
            }
        }
        let mut added = vec![];
        for def in &mut self.repeats {
            let busy = self.jobs.iter().any(|j| {
                j.repeat_key.as_deref() == Some(&def.key)
                    && matches!(j.state.as_str(), "waiting" | "delayed" | "active")
            });
            if def.next > now || busy || def.repeat.limit.is_some_and(|l| def.runs >= l) {
                continue;
            }
            self.seq += 1;
            def.runs += 1;
            added.push(Job {
                id: format!("{}:{}", def.key, def.next),
                data: def.data.clone(),
                state: "waiting".into(),
                priority: def.priority,
                attempts: def.attempts,
                attempts_made: 0,
                backoff: def.backoff.clone(),
                seq: self.seq,
                created_at: now,
                run_at: now,
                started_at: None,
                worker: None,
                lease_until: None,
                progress: None,
                result: None,
                error: None,
                finished_at: None,
                repeat_key: Some(def.key.clone()),
            });
            def.next = next_run(&def.repeat, def.next.max(now))
                .ok()
                .flatten()
                .unwrap_or(u64::MAX);
        }
        self.jobs.extend(added);
        for (state, keep) in [("completed", self.keep_completed), ("dead", self.keep_dead)] {
            let mut finished: Vec<(u64, u64)> = self
                .jobs
                .iter()
                .filter(|j| j.state == state)
                .map(|j| (j.finished_at.unwrap_or(0), j.seq))
                .collect();
            if finished.len() > keep {
                finished.sort_unstable();
                let drop: Vec<u64> = finished[..finished.len() - keep]
                    .iter()
                    .map(|(_, seq)| *seq)
                    .collect();
                self.jobs
                    .retain(|j| j.state != state || !drop.contains(&j.seq));
            }
        }
        if let Some(rate) = &mut self.rate {
            rate.recent.retain(|t| *t + rate.per > now);
        }
    }
    /// When the next delayed job, lease or repeat becomes due (for blocking waits).
    fn next_due(&self) -> Option<u64> {
        let jobs = self.jobs.iter().filter_map(|j| match j.state.as_str() {
            "delayed" => Some(j.run_at),
            "active" => j.lease_until,
            _ => None,
        });
        let repeats = self
            .repeats
            .iter()
            .map(|d| d.next)
            .filter(|n| *n != u64::MAX);
        let rate = self
            .rate
            .as_ref()
            .and_then(|r| r.recent.iter().min().map(|t| t + r.per));
        jobs.chain(repeats).chain(rate).min()
    }
}

/// Counts of a queue's jobs by state.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct QueueCounts {
    /// Ready to run.
    pub waiting: usize,
    /// Waiting for their time.
    pub delayed: usize,
    /// Held by workers.
    pub active: usize,
    /// Finished (kept up to the keep limit).
    pub completed: usize,
    /// Out of attempts (kept up to the keep limit).
    pub dead: usize,
    /// Whether the queue is paused.
    pub paused: bool,
    /// Repeat definitions.
    pub repeats: usize,
}

impl<S: Storage> Core<S> {
    async fn with_queue<T>(
        &self,
        name: &str,
        edit: impl FnOnce(&mut Queue, u64) -> Result<T>,
    ) -> Result<T> {
        let key = queue_key(name);
        let _guard = self.locks.lock(key.as_bytes()).await;
        let before = match self.read_live_record(&key).await? {
            Some(r) => match decode_payload(&r.payload) {
                Ok(Value::String(text)) => {
                    serde_json::from_str(&text).map_err(|_| bad("The queue record is damaged"))?
                }
                _ => return Err(bad("The queue record is damaged")),
            },
            None => Queue::default(),
        };
        let mut queue = before.clone();
        let now = self.now();
        queue.housekeeping(now);
        let result = edit(&mut queue, now)?;
        if queue != before {
            if queue == Queue::default() {
                self.remove_live_record(&key).await?;
            } else {
                let text =
                    serde_json::to_string(&queue).map_err(|_| bad("The queue cannot be saved"))?;
                self.write_record(&key, &encode_payload(&Value::String(text)), None, None)
                    .await?;
            }
        }
        Ok(result)
    }

    /// Add a job (or a repeating job); returns its ID. With a `job_id` that
    /// already exists, returns it and adds nothing.
    pub async fn queue_add(
        &self,
        name: &str,
        data: &Value,
        options: &AddOptions,
    ) -> Result<String> {
        let attempts = options.attempts.max(1);
        if let Some(b) = &options.backoff {
            if b.kind != "fixed" && b.kind != "exponential" {
                return Err(bad("backoff type must be \"fixed\" or \"exponential\""));
            }
        }
        let data = wire(data);
        self.with_queue(name, |q, now| {
            if let Some(repeat) = &options.repeat {
                let first = if options.delay > 0 || repeat.cron.is_some() {
                    match repeat.cron {
                        Some(_) => next_run(repeat, now + options.delay)?,
                        None => {
                            next_run(repeat, now)?;
                            Some(now + options.delay)
                        }
                    }
                } else {
                    next_run(repeat, now)?;
                    Some(now)
                };
                let Some(first) = first else {
                    return Err(bad("This cron expression never matches"));
                };
                q.seq += 1;
                let key = options
                    .job_id
                    .clone()
                    .unwrap_or_else(|| format!("repeat-{}", q.seq));
                if q.repeats.iter().any(|d| d.key == key) {
                    return Ok(key);
                }
                q.repeats.push(RepeatDef {
                    key: key.clone(),
                    repeat: repeat.clone(),
                    data,
                    priority: options.priority,
                    attempts,
                    backoff: options.backoff.clone(),
                    next: first,
                    runs: 0,
                });
                q.housekeeping(now);
                return Ok(key);
            }
            if let Some(id) = &options.job_id {
                if q.jobs.iter().any(|j| &j.id == id) {
                    return Ok(id.clone());
                }
            }
            q.seq += 1;
            let id = options.job_id.clone().unwrap_or_else(|| q.seq.to_string());
            q.jobs.push(Job {
                id: id.clone(),
                data,
                state: if options.delay > 0 {
                    "delayed"
                } else {
                    "waiting"
                }
                .into(),
                priority: options.priority,
                attempts,
                attempts_made: 0,
                backoff: options.backoff.clone(),
                seq: q.seq,
                created_at: now,
                run_at: now + options.delay,
                started_at: None,
                worker: None,
                lease_until: None,
                progress: None,
                result: None,
                error: None,
                finished_at: None,
                repeat_key: None,
            });
            Ok(id)
        })
        .await
    }

    /// Hand up to `count` ready jobs to `worker`, each held for `visibility`
    /// milliseconds. Empty when the queue is paused, rate-limited or has
    /// nothing ready. The second value is when something next becomes due.
    pub async fn queue_reserve(
        &self,
        name: &str,
        worker: &str,
        count: usize,
        visibility: u64,
    ) -> Result<(Vec<Value>, Option<u64>)> {
        if visibility == 0 {
            return Err(bad("visibility must be at least 1 ms"));
        }
        let count = count.clamp(1, MAX_RESERVE);
        self.with_queue(name, |q, now| {
            if q.paused {
                return Ok((vec![], None));
            }
            let allowed = q.rate.as_ref().map_or(count, |r| {
                (r.max as usize).saturating_sub(r.recent.len()).min(count)
            });
            let mut ready: Vec<(i64, u64)> = q
                .jobs
                .iter()
                .filter(|j| j.state == "waiting")
                .map(|j| (j.priority, j.seq))
                .collect();
            ready.sort_unstable();
            ready.truncate(allowed);
            let mut taken = vec![];
            for (_, seq) in ready {
                let job = q
                    .jobs
                    .iter_mut()
                    .find(|j| j.seq == seq)
                    .expect("job by seq");
                job.state = "active".into();
                job.attempts_made += 1;
                job.started_at = Some(now);
                job.worker = Some(worker.into());
                job.lease_until = Some(now + visibility);
                job.error = None;
                taken.push(job.to_value());
                if let Some(rate) = &mut q.rate {
                    rate.recent.push(now);
                }
            }
            Ok((taken, q.next_due()))
        })
        .await
    }

    /// Mark an active job completed, with an optional result. False when the
    /// job is not active (its lease expired and it was handed out again).
    pub async fn queue_ack(&self, name: &str, id: &str, result: Option<&Value>) -> Result<bool> {
        self.with_queue(name, |q, now| {
            let job = q.job(id)?;
            if job.state != "active" {
                return Ok(false);
            }
            job.state = "completed".into();
            job.result = result.map(wire);
            job.finished_at = Some(now);
            job.lease_until = None;
            Ok(true)
        })
        .await
    }

    /// Fail an active job's attempt; returns its new state (`waiting`,
    /// `delayed` for a retry after the backoff, or `dead`), or `None` when it
    /// was not active.
    pub async fn queue_fail(&self, name: &str, id: &str, error: &str) -> Result<Option<String>> {
        self.with_queue(name, |q, now| {
            let job = q.job(id)?;
            if job.state != "active" {
                return Ok(None);
            }
            job.failed(error.into(), now);
            Ok(Some(job.state.clone()))
        })
        .await
    }

    /// Hold an active job `ms` longer (a worker still busy with it).
    pub async fn queue_extend(&self, name: &str, id: &str, ms: u64) -> Result<bool> {
        self.with_queue(name, |q, now| {
            let job = q.job(id)?;
            if job.state != "active" {
                return Ok(false);
            }
            job.lease_until = Some(now + ms);
            Ok(true)
        })
        .await
    }

    /// Record a job's progress (any value).
    pub async fn queue_progress(&self, name: &str, id: &str, progress: &Value) -> Result<()> {
        let progress = wire(progress);
        self.with_queue(name, |q, _| {
            q.job(id)?.progress = Some(progress);
            Ok(())
        })
        .await
    }

    /// One job, or `None`.
    pub async fn queue_get(&self, name: &str, id: &str) -> Result<Option<Value>> {
        self.with_queue(name, |q, _| {
            Ok(q.jobs.iter().find(|j| j.id == id).map(Job::to_value))
        })
        .await
    }

    /// Jobs in a state (`waiting` in run order, others newest first), paged.
    pub async fn queue_list(
        &self,
        name: &str,
        state: &str,
        start: usize,
        count: usize,
    ) -> Result<Vec<Value>> {
        if !matches!(
            state,
            "waiting" | "delayed" | "active" | "completed" | "dead"
        ) {
            return Err(bad(
                "state must be waiting, delayed, active, completed or dead",
            ));
        }
        self.with_queue(name, |q, _| {
            let mut jobs: Vec<&Job> = q.jobs.iter().filter(|j| j.state == state).collect();
            match state {
                "waiting" => jobs.sort_by_key(|j| (j.priority, j.seq)),
                "delayed" => jobs.sort_by_key(|j| (j.run_at, j.seq)),
                _ => {
                    jobs.sort_by_key(|j| std::cmp::Reverse((j.finished_at.or(j.started_at), j.seq)))
                }
            }
            Ok(jobs
                .into_iter()
                .skip(start)
                .take(count)
                .map(Job::to_value)
                .collect())
        })
        .await
    }

    /// Counts of jobs by state.
    pub async fn queue_counts(&self, name: &str) -> Result<QueueCounts> {
        self.with_queue(name, |q, _| {
            let mut c = QueueCounts {
                paused: q.paused,
                repeats: q.repeats.len(),
                ..Default::default()
            };
            for j in &q.jobs {
                match j.state.as_str() {
                    "waiting" => c.waiting += 1,
                    "delayed" => c.delayed += 1,
                    "active" => c.active += 1,
                    "completed" => c.completed += 1,
                    _ => c.dead += 1,
                }
            }
            Ok(c)
        })
        .await
    }

    /// Pause (`true`) or resume (`false`): a paused queue hands out no jobs.
    pub async fn queue_pause(&self, name: &str, paused: bool) -> Result<()> {
        self.with_queue(name, |q, _| {
            q.paused = paused;
            Ok(())
        })
        .await
    }

    /// Allow at most `max` jobs to start per `per` milliseconds, or no limit (`None`).
    pub async fn queue_rate_limit(&self, name: &str, limit: Option<(u32, u64)>) -> Result<()> {
        if limit.is_some_and(|(max, per)| max == 0 || per == 0) {
            return Err(bad("rate limit needs max and per of at least 1"));
        }
        self.with_queue(name, |q, _| {
            q.rate = limit.map(|(max, per)| RateLimit {
                max,
                per,
                recent: vec![],
            });
            Ok(())
        })
        .await
    }

    /// How many completed and dead jobs to keep.
    pub async fn queue_keep(
        &self,
        name: &str,
        completed: Option<usize>,
        dead: Option<usize>,
    ) -> Result<()> {
        self.with_queue(name, |q, now| {
            if let Some(n) = completed {
                q.keep_completed = n;
            }
            if let Some(n) = dead {
                q.keep_dead = n;
            }
            q.housekeeping(now);
            Ok(())
        })
        .await
    }

    /// Put a dead (or completed) job back in the queue with fresh attempts.
    pub async fn queue_retry(&self, name: &str, id: &str) -> Result<bool> {
        self.with_queue(name, |q, now| {
            let job = q.job(id)?;
            if !matches!(job.state.as_str(), "dead" | "completed") {
                return Ok(false);
            }
            job.state = "waiting".into();
            job.attempts_made = 0;
            job.run_at = now;
            job.finished_at = None;
            job.error = None;
            job.result = None;
            Ok(true)
        })
        .await
    }

    /// Remove a job, or a repeat definition by its key.
    pub async fn queue_remove(&self, name: &str, id: &str) -> Result<bool> {
        self.with_queue(name, |q, _| {
            let before = q.jobs.len() + q.repeats.len();
            q.jobs.retain(|j| j.id != id);
            q.repeats.retain(|d| d.key != id);
            Ok(q.jobs.len() + q.repeats.len() < before)
        })
        .await
    }

    /// Delete a queue with all its jobs; whether it existed.
    pub async fn queue_delete(&self, name: &str) -> Result<bool> {
        let key = queue_key(name);
        let _guard = self.locks.lock(key.as_bytes()).await;
        Ok(self.remove_live_record(&key).await? > 0)
    }

    /// Repeat definitions: `[{ key, every | cron, limit, next, runs }]`.
    pub async fn queue_repeats(&self, name: &str) -> Result<Vec<Value>> {
        self.with_queue(name, |q, _| {
            Ok(q.repeats
                .iter()
                .map(|d| {
                    Value::Object(vec![
                        ("key".into(), s(&d.key)),
                        ("every".into(), opt_num(d.repeat.every)),
                        ("cron".into(), d.repeat.cron.as_ref().map_or(Value::Null, s)),
                        ("limit".into(), opt_num(d.repeat.limit.map(u64::from))),
                        (
                            "next".into(),
                            if d.next == u64::MAX {
                                Value::Null
                            } else {
                                num(d.next)
                            },
                        ),
                        ("runs".into(), num(u64::from(d.runs))),
                    ])
                })
                .collect())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssdb_storage::MemStorage;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    async fn db() -> (Core<MemStorage>, Arc<AtomicU64>) {
        let clock = Arc::new(AtomicU64::new(1_000_000));
        let c = clock.clone();
        let options = crate::core::CoreOptions {
            clock: Arc::new(move || c.load(Ordering::SeqCst)),
            ..Default::default()
        };
        (Core::open(MemStorage::new(), options).await.unwrap(), clock)
    }
    fn id(v: &Value) -> String {
        match v {
            Value::Object(f) => match &f.iter().find(|(k, _)| k == "id").unwrap().1 {
                Value::String(s) => s.clone(),
                _ => unreachable!(),
            },
            _ => unreachable!(),
        }
    }
    fn field<'a>(v: &'a Value, k: &str) -> &'a Value {
        match v {
            Value::Object(f) => &f.iter().find(|(n, _)| n == k).unwrap().1,
            _ => unreachable!(),
        }
    }

    #[tokio::test]
    async fn priority_dedupe_ack_and_counts() {
        let (q, _) = db().await;
        let low = AddOptions {
            priority: 5,
            ..Default::default()
        };
        let high = AddOptions {
            priority: 1,
            ..Default::default()
        };
        q.queue_add("mail", &s("low"), &low).await.unwrap();
        q.queue_add("mail", &s("high"), &high).await.unwrap();
        let dedupe = AddOptions {
            job_id: Some("welcome-42".into()),
            ..Default::default()
        };
        assert_eq!(
            q.queue_add("mail", &s("a"), &dedupe).await.unwrap(),
            "welcome-42"
        );
        assert_eq!(
            q.queue_add("mail", &s("b"), &dedupe).await.unwrap(),
            "welcome-42"
        );
        assert_eq!(q.queue_counts("mail").await.unwrap().waiting, 3);

        let (jobs, _) = q.queue_reserve("mail", "w1", 2, 30_000).await.unwrap();
        assert_eq!(jobs.len(), 2);
        // priority 0 (welcome-42) first, then priority 1
        assert_eq!(id(&jobs[0]), "welcome-42");
        assert_eq!(field(&jobs[1], "data"), &s("high"));
        assert!(
            q.queue_ack("mail", &id(&jobs[0]), Some(&s("sent")))
                .await
                .unwrap()
        );
        assert!(
            !q.queue_ack("mail", &id(&jobs[0]), None).await.unwrap(),
            "only active jobs ack"
        );
        let done = q.queue_get("mail", "welcome-42").await.unwrap().unwrap();
        assert_eq!(field(&done, "state"), &s("completed"));
        assert_eq!(field(&done, "result"), &s("sent"));
        let c = q.queue_counts("mail").await.unwrap();
        assert_eq!((c.waiting, c.active, c.completed), (1, 1, 1));
    }

    #[tokio::test]
    async fn retries_backoff_dead_letters_and_leases() {
        let (q, clock) = db().await;
        let opts = AddOptions {
            attempts: 3,
            backoff: Some(Backoff {
                kind: "exponential".into(),
                delay: 1000,
            }),
            ..Default::default()
        };
        let job = q.queue_add("jobs", &s("x"), &opts).await.unwrap();
        q.queue_reserve("jobs", "w", 1, 5000).await.unwrap();
        assert_eq!(
            q.queue_fail("jobs", &job, "boom").await.unwrap().as_deref(),
            Some("delayed")
        );
        assert!(
            q.queue_reserve("jobs", "w", 1, 5000)
                .await
                .unwrap()
                .0
                .is_empty(),
            "waits 1 s"
        );
        clock.fetch_add(1000, Ordering::SeqCst);
        assert_eq!(
            q.queue_reserve("jobs", "w", 1, 5000).await.unwrap().0.len(),
            1
        );
        // The worker vanishes: the lease expires and counts as the second failure (wait 2 s).
        clock.fetch_add(5000, Ordering::SeqCst);
        let c = q.queue_counts("jobs").await.unwrap();
        assert_eq!(c.delayed, 1);
        clock.fetch_add(2000, Ordering::SeqCst);
        let (third, _) = q.queue_reserve("jobs", "w", 1, 5000).await.unwrap();
        assert_eq!(field(&third[0], "attemptsMade"), &Value::Number(3.0));
        assert_eq!(
            q.queue_fail("jobs", &job, "boom").await.unwrap().as_deref(),
            Some("dead")
        );
        assert_eq!(q.queue_list("jobs", "dead", 0, 10).await.unwrap().len(), 1);
        assert!(q.queue_retry("jobs", &job).await.unwrap());
        assert_eq!(q.queue_counts("jobs").await.unwrap().waiting, 1);
    }

    #[tokio::test]
    async fn delay_pause_rate_limit_repeat_and_keep() {
        let (q, clock) = db().await;
        q.queue_add(
            "t",
            &s("later"),
            &AddOptions {
                delay: 500,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let (none, due) = q.queue_reserve("t", "w", 5, 1000).await.unwrap();
        assert!(none.is_empty());
        assert_eq!(due, Some(1_000_500));
        clock.fetch_add(500, Ordering::SeqCst);
        q.queue_pause("t", true).await.unwrap();
        assert!(
            q.queue_reserve("t", "w", 5, 1000)
                .await
                .unwrap()
                .0
                .is_empty()
        );
        q.queue_pause("t", false).await.unwrap();
        assert_eq!(q.queue_reserve("t", "w", 5, 1000).await.unwrap().0.len(), 1);

        q.queue_rate_limit("r", Some((2, 1000))).await.unwrap();
        for _ in 0..3 {
            q.queue_add("r", &s("j"), &AddOptions::default())
                .await
                .unwrap();
        }
        assert_eq!(
            q.queue_reserve("r", "w", 10, 1000).await.unwrap().0.len(),
            2
        );
        assert!(
            q.queue_reserve("r", "w", 10, 1000)
                .await
                .unwrap()
                .0
                .is_empty()
        );
        clock.fetch_add(1000, Ordering::SeqCst);
        assert_eq!(
            q.queue_reserve("r", "w", 10, 1000).await.unwrap().0.len(),
            1
        );

        let every = AddOptions {
            repeat: Some(Repeat {
                every: Some(60_000),
                cron: None,
                limit: Some(2),
            }),
            job_id: Some("report".into()),
            ..Default::default()
        };
        q.queue_add("cron", &s("tick"), &every).await.unwrap();
        let (first, _) = q.queue_reserve("cron", "w", 5, 1000).await.unwrap();
        assert_eq!(first.len(), 1);
        q.queue_ack("cron", &id(&first[0]), None).await.unwrap();
        assert!(
            q.queue_reserve("cron", "w", 5, 1000)
                .await
                .unwrap()
                .0
                .is_empty()
        );
        clock.fetch_add(60_000, Ordering::SeqCst);
        let (second, _) = q.queue_reserve("cron", "w", 5, 1000).await.unwrap();
        assert_eq!(second.len(), 1);
        q.queue_ack("cron", &id(&second[0]), None).await.unwrap();
        clock.fetch_add(60_000, Ordering::SeqCst);
        assert!(
            q.queue_reserve("cron", "w", 5, 1000)
                .await
                .unwrap()
                .0
                .is_empty(),
            "limit 2"
        );
        let bad_cron = AddOptions {
            repeat: Some(Repeat {
                cron: Some("not cron".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert!(q.queue_add("cron", &s("x"), &bad_cron).await.is_err());

        q.queue_keep("cron", Some(1), None).await.unwrap();
        assert_eq!(q.queue_counts("cron").await.unwrap().completed, 1);
        assert!(q.queue_delete("cron").await.unwrap());
        assert_eq!(
            q.queue_counts("cron").await.unwrap(),
            QueueCounts::default()
        );
    }
}

#[cfg(test)]
mod flush_tests {
    use super::*;
    use crate::keys::server_namespace_prefix;
    use ssdb_storage::MemStorage;

    #[tokio::test]
    async fn record_names_list_one_namespace() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let (a, b) = (server_namespace_prefix("a"), server_namespace_prefix("b"));
        for (p, name) in [(&a, "mail"), (&a, "odd:name%"), (&b, "other")] {
            db.queue_add(&format!("{p}{name}"), &Value::Null, &AddOptions::default())
                .await
                .unwrap();
        }
        db.xadd(
            &format!("{a}events"),
            &Value::Object(vec![("n".into(), Value::Number(1.0))]),
            &Value::Undefined,
        )
        .await
        .unwrap();
        assert_eq!(
            db.record_names("q", &a, 100).await.unwrap(),
            ["mail", "odd:name%"]
        );
        assert_eq!(db.record_names("q", &b, 100).await.unwrap(), ["other"]);
        assert_eq!(db.record_names("x", &a, 100).await.unwrap(), ["events"]);
        assert_eq!(db.record_names("q", &a, 1).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn namespace_flush_removes_queues_and_groups() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let (a, b) = (server_namespace_prefix("a"), server_namespace_prefix("b"));
        for p in [&a, &b] {
            db.queue_add(&format!("{p}mail"), &Value::Null, &AddOptions::default())
                .await
                .unwrap();
            db.xgroup_create(&format!("{p}events"), "g", "$", true)
                .await
                .unwrap();
        }
        db.flush_namespace("a").await.unwrap();
        assert_eq!(
            db.queue_counts(&format!("{a}mail")).await.unwrap().waiting,
            0
        );
        assert_eq!(
            db.queue_counts(&format!("{b}mail")).await.unwrap().waiting,
            1
        );
        assert!(
            db.read_live_record(&crate::stream_group::groups_key(&format!("{a}events")))
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.read_live_record(&crate::stream_group::groups_key(&format!("{b}events")))
                .await
                .unwrap()
                .is_some()
        );
    }
}
