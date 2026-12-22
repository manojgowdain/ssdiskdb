//! Job queues, event topics, locks and leader election (step 12.9).
//!
//! Thin layers over the server's 1.0 operations (`queueAdd`, `xreadgroup`,
//! `lockAcquire`, ...), so they work the same over gRPC and HTTP. Get them
//! from a client: `db.queue("emails")`, `db.topic("orders")`, `db.lock(..)`.
use crate::{
    Client, Error, Result, StreamEntry, Value,
    client::Access::{Read, Write},
    value::Answer,
};
use serde_json::{Value as Json, json};
use std::{
    future::Future,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{sync::watch, task::JoinHandle};

fn take<T: Answer>(answer: &mut Json, name: &str) -> Result<T> {
    T::read(answer.get_mut(name).map(Json::take).unwrap_or_default())
}

fn random_name(prefix: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{:x}", nanos ^ (n.wrapping_mul(0x9E37_79B9_7F4A_7C15)) ^ u64::from(std::process::id()))
}

fn ms(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// A loop started by [`Queue::process`] or [`TopicGroup::consume`].
#[derive(Debug)]
pub struct Worker {
    stop: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

impl Worker {
    /// Stops taking new work and waits for the work in hand to finish.
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        for task in self.tasks {
            let _ = task.await;
        }
    }
}

fn start<F, Fut>(threads: usize, loop_body: F) -> Worker
where
    F: Fn(watch::Receiver<bool>) -> Fut,
    Fut: Future<Output = ()> + Send + 'static,
{
    let (stop, stopped) = watch::channel(false);
    let tasks = (0..threads.max(1)).map(|_| tokio::spawn(loop_body(stopped.clone()))).collect();
    Worker { stop, tasks }
}

/// Waits `delay`, or less if the worker is stopped meanwhile.
async fn rest(stopped: &mut watch::Receiver<bool>, delay: Duration) {
    let _ = tokio::time::timeout(delay, stopped.changed()).await;
}

// ---- Queues ----

/// One job of a queue.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    /// Its ID.
    pub id: String,
    /// What was added.
    pub data: Value,
    /// `waiting`, `delayed`, `active`, `completed` or `dead`.
    pub state: String,
    /// Runs it may take.
    pub attempts: i64,
    /// Runs it has taken.
    pub attempts_made: i64,
    /// The handler's result, once completed.
    pub result: Option<Value>,
    /// The last error.
    pub error: Option<String>,
}

impl Answer for Job {
    fn read(mut json: Json) -> Result<Self> {
        Ok(Self {
            id: take(&mut json, "id")?,
            data: take(&mut json, "data")?,
            state: take(&mut json, "state")?,
            attempts: take(&mut json, "attempts")?,
            attempts_made: take(&mut json, "attemptsMade")?,
            result: Option::<Value>::read(json.get_mut("result").map(Json::take).unwrap_or_default())?.filter(|v| *v != Value::Null),
            error: json.get("error").and_then(Json::as_str).map(Into::into),
        })
    }
}

/// Options of [`Queue::add`]; all are optional.
#[derive(Debug, Clone, Default)]
pub struct QueueAdd {
    options: serde_json::Map<String, Json>,
}

impl QueueAdd {
    /// No options.
    pub fn new() -> Self {
        Self::default()
    }
    /// Waits this long before the job may run.
    pub fn delay(mut self, delay: Duration) -> Self {
        self.options.insert("delay".into(), json!(ms(delay)));
        self
    }
    /// Lower runs first.
    pub fn priority(mut self, priority: i64) -> Self {
        self.options.insert("priority".into(), json!(priority));
        self
    }
    /// Runs it may take before it is dead (default 1).
    pub fn attempts(mut self, attempts: u32) -> Self {
        self.options.insert("attempts".into(), json!(attempts));
        self
    }
    /// The wait between attempts, doubled each time when `exponential`.
    pub fn backoff(mut self, delay: Duration, exponential: bool) -> Self {
        let kind = if exponential { "exponential" } else { "fixed" };
        self.options.insert("backoff".into(), json!({"type": kind, "delay": ms(delay)}));
        self
    }
    /// Your own ID: adding an ID that exists adds nothing.
    pub fn job_id(mut self, id: &str) -> Self {
        self.options.insert("jobId".into(), json!(id));
        self
    }
    /// Repeats on a five-field UTC cron schedule.
    pub fn cron(mut self, schedule: &str) -> Self {
        self.options.insert("repeat".into(), json!({"cron": schedule}));
        self
    }
    /// Repeats every `interval`.
    pub fn every(mut self, interval: Duration) -> Self {
        self.options.insert("repeat".into(), json!({"every": ms(interval)}));
        self
    }
}

/// Options of [`Queue::process`].
#[derive(Debug, Clone)]
pub struct Process {
    /// Jobs handled at once (default 1).
    pub concurrency: usize,
    /// How long a job is held before it counts as failed (default 30 s).
    pub visibility: Duration,
    /// How long one reserve waits for a job (default 5 s).
    pub block: Duration,
    /// This worker's name (default a random one).
    pub worker: Option<String>,
}

impl Default for Process {
    fn default() -> Self {
        Self { concurrency: 1, visibility: Duration::from_secs(30), block: Duration::from_secs(5), worker: None }
    }
}

/// A job queue; see [`Client::queue`].
#[derive(Debug, Clone)]
pub struct Queue {
    client: Client,
    name: String,
}

impl Client {
    /// The job queue called `name`.
    pub fn queue(&self, name: &str) -> Queue {
        Queue { client: self.clone(), name: name.into() }
    }

    /// The event topic called `name`: a stream with consumer groups.
    pub fn topic(&self, name: &str) -> Topic {
        Topic { client: self.clone(), name: name.into() }
    }

    /// The lock called `name`, held for `ttl` at a time.
    pub fn lock(&self, name: &str, ttl: Duration) -> Lock {
        Lock { client: self.clone(), name: name.into(), owner: random_name("owner"), ttl, limit: None, mode: None }
    }

    /// Runs `work` while holding lock `name`, renewing the lease in the
    /// background and releasing it afterwards. Waits up to `wait` for the lock.
    pub async fn with_lock<T, Fut>(&self, name: &str, ttl: Duration, wait: Duration, work: impl FnOnce(Lease) -> Fut) -> Result<T>
    where
        Fut: Future<Output = T>,
    {
        let lock = self.lock(name, ttl);
        let Some(lease) = lock.acquire(wait).await? else {
            return Err(Error::Operation {
                action: "lockAcquire".into(),
                status: 409,
                message: format!("lock \"{name}\" is held by someone else (waited {wait:?})"),
            });
        };
        let renewer = lock.clone();
        let (stop, mut stopped) = watch::channel(false);
        let renewing = tokio::spawn(async move {
            let every = (renewer.ttl / 3).max(Duration::from_millis(50));
            while tokio::time::timeout(every, stopped.changed()).await.is_err() {
                let _ = renewer.renew().await;
            }
        });
        let result = work(lease).await;
        let _ = stop.send(true);
        let _ = renewing.await;
        let _ = lock.release().await;
        Ok(result)
    }

    /// Campaigns for leader of `group` until [`Election::stop`].
    pub async fn elect_leader(&self, group: &str, candidate: &str, ttl: Duration) -> Election {
        let state = Arc::new(Mutex::new(None));
        let election =
            Election { client: self.clone(), group: group.into(), candidate: candidate.into(), ttl, lease: state.clone(), stop: None };
        election.campaign().await;
        let runner = Election { stop: None, ..election.clone_parts() };
        let (stop, mut stopped) = watch::channel(false);
        let task = tokio::spawn(async move {
            let every = (ttl / 3).max(Duration::from_millis(50));
            while tokio::time::timeout(every, stopped.changed()).await.is_err() {
                runner.campaign().await;
            }
        });
        Election { stop: Some((stop, task)), ..election }
    }
}

impl Queue {
    /// Adds a job; returns its ID (or the repeat key).
    pub async fn add(&self, data: impl Into<Value>, options: QueueAdd) -> Result<String> {
        let data = data.into().to_wire()?;
        self.client.call(Write, "queueAdd", vec![json!(self.name), data, Json::Object(options.options)]).await
    }

    /// Takes up to `count` ready jobs for `worker`, each held for `visibility`;
    /// waits up to `block` for one.
    pub async fn reserve(&self, worker: &str, count: u32, visibility: Duration, block: Option<Duration>) -> Result<Vec<Job>> {
        let mut options = json!({"count": count, "visibility": ms(visibility)});
        if let Some(block) = block {
            options["block"] = json!(ms(block));
        }
        self.client.call(Write, "queueReserve", vec![json!(self.name), json!(worker), options]).await
    }

    /// Marks an active job done; false if it was no longer active.
    pub async fn ack(&self, id: &str, result: Option<Value>) -> Result<bool> {
        let mut args = vec![json!(self.name), json!(id)];
        if let Some(result) = result {
            args.push(result.to_wire()?);
        }
        self.client.call(Write, "queueAck", args).await
    }

    /// Fails this attempt; returns the job's new state, or `None` if it was not active.
    pub async fn fail(&self, id: &str, error: &str) -> Result<Option<String>> {
        let state: Json = self.client.call(Write, "queueFail", vec![json!(self.name), json!(id), json!(error)]).await?;
        Ok(state.as_str().map(Into::into))
    }

    /// A job, or `None`.
    pub async fn get(&self, id: &str) -> Result<Option<Job>> {
        let job: Json = self.client.call(Read, "queueGet", vec![json!(self.name), json!(id)]).await?;
        if job.is_null() { Ok(None) } else { Job::read(job).map(Some) }
    }

    /// Jobs in one state, oldest first.
    pub async fn list(&self, state: &str, start: u32, count: u32) -> Result<Vec<Job>> {
        let options = json!({"start": start, "count": count});
        self.client.call(Read, "queueList", vec![json!(self.name), json!(state), options]).await
    }

    /// The number of jobs in each state (`waiting`, `delayed`, `active`,
    /// `completed`, `dead`), and `paused`.
    pub async fn counts(&self) -> Result<Json> {
        self.client.call(Read, "queueCounts", vec![json!(self.name)]).await
    }

    /// Deletes the queue and its jobs.
    pub async fn delete(&self) -> Result<bool> {
        self.client.call(Write, "queueDelete", vec![json!(self.name)]).await
    }

    /// Runs `handler` for each job until stopped: `Ok(result)` acks the job,
    /// `Err(message)` fails the attempt.
    pub fn process<F, Fut>(&self, handler: F, options: Process) -> Worker
    where
        F: Fn(Job) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = std::result::Result<Option<Value>, String>> + Send,
    {
        let handler = Arc::new(handler);
        let worker = options.worker.clone().unwrap_or_else(|| random_name("worker"));
        start(options.concurrency, |mut stopped| {
            let (queue, handler, worker, options) = (self.clone(), handler.clone(), worker.clone(), options.clone());
            async move {
                while !*stopped.borrow() {
                    let jobs = match queue.reserve(&worker, 1, options.visibility, Some(options.block)).await {
                        Ok(jobs) => jobs,
                        Err(_) => {
                            rest(&mut stopped, Duration::from_secs(1)).await;
                            continue;
                        }
                    };
                    for job in jobs {
                        let id = job.id.clone();
                        match handler(job).await {
                            Ok(result) => drop(queue.ack(&id, result).await),
                            Err(message) => drop(queue.fail(&id, &message).await),
                        }
                    }
                }
            }
        })
    }
}

// ---- Topics ----

/// An event topic; see [`Client::topic`].
#[derive(Debug, Clone)]
pub struct Topic {
    client: Client,
    name: String,
}

impl Topic {
    /// Appends an event; returns its ID.
    pub async fn publish<K: Into<String>, V: Into<Value>>(&self, fields: impl IntoIterator<Item = (K, V)>) -> Result<String> {
        self.client.xadd(&self.name, fields).await
    }

    /// Entries from a point in time onwards.
    pub async fn replay(&self, since: SystemTime, count: Option<u32>) -> Result<Vec<StreamEntry>> {
        let since = since.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        self.client.xrange(&self.name, &format!("{since}-0"), "+", count).await
    }

    /// The number of entries.
    pub async fn length(&self) -> Result<i64> {
        self.client.call(Read, "xlen", vec![json!(self.name)]).await
    }

    /// The consumer group called `name`.
    pub fn group(&self, name: &str) -> TopicGroup {
        TopicGroup { client: self.client.clone(), topic: self.name.clone(), name: name.into() }
    }
}

/// A consumer group of a topic.
#[derive(Debug, Clone)]
pub struct TopicGroup {
    client: Client,
    topic: String,
    name: String,
}

impl TopicGroup {
    /// Creates the group reading from `start` (`$` new entries, `0-0` all);
    /// false if it exists already.
    pub async fn create(&self, start: &str) -> Result<bool> {
        let args = vec![json!(self.topic), json!(self.name), json!(start), json!({"mkstream": true})];
        match self.client.call::<Json>(Write, "xgroupCreate", args).await {
            Ok(_) => Ok(true),
            Err(Error::Operation { message, .. }) if message.contains("BUSYGROUP") => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// New entries for `consumer`, waiting up to `block` for some.
    pub async fn read(&self, consumer: &str, count: u32, block: Option<Duration>) -> Result<Vec<StreamEntry>> {
        let mut options = json!({"count": count});
        if let Some(block) = block {
            options["block"] = json!(ms(block));
        }
        let args = vec![json!(self.name), json!(consumer), json!({ self.topic.clone(): ">" }), options];
        let mut answer: Vec<Json> = self.client.call(Write, "xreadgroup", args).await?;
        match answer.first_mut() {
            Some(stream) => take(stream, "entries"),
            None => Ok(Vec::new()),
        }
    }

    /// Acknowledges entries; returns how many were pending.
    pub async fn ack(&self, ids: &[&str]) -> Result<i64> {
        self.client.call(Write, "xack", vec![json!(self.topic), json!(self.name), json!(ids)]).await
    }

    /// How many entries were delivered and not acknowledged.
    pub async fn pending(&self) -> Result<i64> {
        let mut answer: Json = self.client.call(Read, "xpending", vec![json!(self.topic), json!(self.name)]).await?;
        take(&mut answer, "count")
    }

    /// Creates the group if needed (from new entries), then runs `handler` for
    /// each new entry until stopped, acknowledging it when `handler` returns true.
    pub async fn consume<F, Fut>(&self, handler: F, block: Duration) -> Result<Worker>
    where
        F: Fn(StreamEntry) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = bool> + Send,
    {
        self.create("$").await?;
        let consumer = random_name("consumer");
        let handler = Arc::new(handler);
        Ok(start(1, |mut stopped| {
            let (group, handler, consumer) = (self.clone(), handler.clone(), consumer.clone());
            async move {
                while !*stopped.borrow() {
                    let entries = match group.read(&consumer, 10, Some(block)).await {
                        Ok(entries) => entries,
                        Err(_) => {
                            rest(&mut stopped, Duration::from_secs(1)).await;
                            continue;
                        }
                    };
                    for entry in entries {
                        let id = entry.id.clone();
                        if handler(entry).await {
                            let _ = group.ack(&[&id]).await;
                        }
                    }
                }
            }
        }))
    }
}

// ---- Locks ----

/// A held lock: its fencing token and when it runs out (ms since 1970).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lease {
    /// Higher than every earlier lease of the same lock.
    pub token: i64,
    /// When the lease runs out unless renewed.
    pub expires_at: i64,
}

impl Answer for Lease {
    fn read(mut json: Json) -> Result<Self> {
        Ok(Self { token: take(&mut json, "token")?, expires_at: take(&mut json, "expiresAt")? })
    }
}

fn lease(json: Json) -> Result<Option<Lease>> {
    if json.is_null() { Ok(None) } else { Lease::read(json).map(Some) }
}

/// A distributed lock with fencing tokens; see [`Client::lock`].
#[derive(Debug, Clone)]
pub struct Lock {
    client: Client,
    name: String,
    owner: String,
    ttl: Duration,
    limit: Option<u32>,
    mode: Option<&'static str>,
}

impl Lock {
    /// Lets up to `limit` holders in at once (a semaphore).
    pub fn limit(mut self, limit: u32) -> Self {
        self.limit = Some(limit);
        self
    }
    /// Shared (`read`) holders; the default is exclusive.
    pub fn shared(mut self) -> Self {
        self.mode = Some("read");
        self
    }
    /// Names this holder (default a random name).
    pub fn owner(mut self, owner: &str) -> Self {
        self.owner = owner.into();
        self
    }

    /// Takes the lock, waiting up to `wait`; `None` when it is still taken.
    pub async fn acquire(&self, wait: Duration) -> Result<Option<Lease>> {
        let mut options = json!({"ttl": ms(self.ttl)});
        if let Some(limit) = self.limit {
            options["limit"] = json!(limit);
        }
        if let Some(mode) = self.mode {
            options["mode"] = json!(mode);
        }
        if !wait.is_zero() {
            options["block"] = json!(ms(wait));
        }
        lease(self.client.call(Write, "lockAcquire", vec![json!(self.name), json!(self.owner), options]).await?)
    }

    /// Extends the lease; `None` when it was lost.
    pub async fn renew(&self) -> Result<Option<Lease>> {
        lease(self.client.call(Write, "lockRenew", vec![json!(self.name), json!(self.owner), json!(ms(self.ttl))]).await?)
    }

    /// Gives the lock up; false if this owner did not hold it.
    pub async fn release(&self) -> Result<bool> {
        self.client.call(Write, "lockRelease", vec![json!(self.name), json!(self.owner)]).await
    }

    /// Whether `token` is still a current lease of this lock.
    pub async fn is_valid(&self, token: i64) -> Result<bool> {
        self.client.call(Read, "lockValid", vec![json!(self.name), json!(token)]).await
    }
}

// ---- Leader election ----

/// Campaigns for leader of a group; see [`Client::elect_leader`].
#[derive(Debug)]
pub struct Election {
    client: Client,
    group: String,
    candidate: String,
    ttl: Duration,
    lease: Arc<Mutex<Option<Lease>>>,
    stop: Option<(watch::Sender<bool>, JoinHandle<()>)>,
}

impl Election {
    fn clone_parts(&self) -> Self {
        Self {
            client: self.client.clone(),
            group: self.group.clone(),
            candidate: self.candidate.clone(),
            ttl: self.ttl,
            lease: self.lease.clone(),
            stop: None,
        }
    }

    async fn campaign(&self) {
        let args = vec![json!(self.group), json!(self.candidate), json!({"ttl": ms(self.ttl)})];
        let answer = self.client.call::<Json>(Write, "leaderElect", args).await.and_then(lease);
        let mut state = self.lease.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match answer {
            Ok(next) => *state = next,
            Err(_) => {
                if state.is_some_and(|l| l.expires_at <= now_ms()) {
                    *state = None;
                }
            }
        }
    }

    /// Whether this candidate leads now.
    pub fn is_leader(&self) -> bool {
        self.lease.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_some_and(|l| l.expires_at > now_ms())
    }

    /// The fencing token of the current leadership.
    pub fn token(&self) -> Option<i64> {
        self.lease.lock().unwrap_or_else(std::sync::PoisonError::into_inner).map(|l| l.token)
    }

    /// Stops campaigning and steps down.
    pub async fn stop(mut self) -> Result<()> {
        if let Some((stop, task)) = self.stop.take() {
            let _ = stop.send(true);
            let _ = task.await;
        }
        let leading = self.lease.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take().is_some();
        if leading {
            self.client.call::<Json>(Write, "leaderResign", vec![json!(self.group), json!(self.candidate)]).await?;
        }
        Ok(())
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}
