//! Local pub/sub broker shared by RESP, gRPC, REST/SSE and the admin API.
//!
//! Design: `docs/superpowers/specs/2026-12-22-pubsub.md`. At-most-once, not
//! stored. Every listener has a bounded queue; a listener that falls behind is
//! closed with [`Closed::SlowConsumer`] instead of growing memory.
use crate::core::{Core, glob_matches};
use ssdb_storage::Storage;
use std::sync::atomic::{AtomicU8, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::sync::mpsc::{self, Receiver, Sender, error::TrySendError};

/// Messages a listener may have queued before it counts as slow.
pub const QUEUE_MESSAGES: usize = 4096;
/// Payload bytes a listener may have queued before it counts as slow.
pub const QUEUE_BYTES: usize = 8 << 20;
/// Longest subject or channel accepted by the subject API.
pub const MAX_SUBJECT_BYTES: usize = 256;
/// Most tokens in a subject.
pub const MAX_SUBJECT_TOKENS: usize = 16;
/// Most subjects in one subscription.
pub const MAX_SUBJECTS: usize = 1024;
/// Default request/reply wait.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// Longest request/reply wait.
pub const MAX_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Prefix of request/reply inbox subjects.
pub const INBOX_PREFIX: &str = "_INBOX.";

/// One delivered message. `channel` is relative to the listener's namespace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    /// Channel or subject, without the listener's namespace prefix.
    pub channel: String,
    /// Message bytes.
    pub payload: Vec<u8>,
    /// Inbox to answer to (request/reply), relative to the namespace.
    pub reply_to: Option<String>,
}

/// Why a subscription ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Closed {
    /// Unsubscribed, or the broker removed the listener on request.
    Unsubscribed,
    /// The listener's queue was full when a message arrived.
    SlowConsumer,
}

/// Pub/sub errors for the subject API and request/reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PubSubError {
    /// The subject breaks the subject rules; the text says why.
    InvalidSubject(String),
    /// A request reached no listener.
    NoResponders,
    /// No reply came in time.
    Timeout,
}
impl std::fmt::Display for PubSubError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidSubject(why) => write!(f, "invalid subject: {why}"),
            Self::NoResponders => f.write_str("no responders"),
            Self::Timeout => f.write_str("request timed out"),
        }
    }
}
impl std::error::Error for PubSubError {}

/// What a listener matches. Names are relative to the listener's namespace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pattern {
    /// One channel, compared exactly.
    Exact(String),
    /// Redis glob rules (`PSUBSCRIBE`).
    Glob(String),
    /// NATS subject rules: `*` one token, `>` one or more trailing tokens.
    Subject(String),
}
impl Pattern {
    fn matches(&self, name: &str) -> bool {
        match self {
            Self::Exact(n) => n == name,
            Self::Glob(p) => glob_matches(p, name),
            Self::Subject(p) => subject_matches(p, name),
        }
    }
}

/// True when `subject` (no wildcards) matches the NATS-style `pattern`.
pub fn subject_matches(pattern: &str, subject: &str) -> bool {
    let mut names = subject.split('.');
    for token in pattern.split('.') {
        match token {
            ">" => return names.next().is_some(),
            "*" => {
                if names.next().is_none() {
                    return false;
                }
            }
            t => {
                if names.next() != Some(t) {
                    return false;
                }
            }
        }
    }
    names.next().is_none()
}

/// Checks a subject for the subject API. With `wildcards`, `*` and a final
/// `>` are allowed as whole tokens; without, they are refused (publishing).
pub fn validate_subject(subject: &str, wildcards: bool) -> Result<(), PubSubError> {
    let bad = |why: &str| Err(PubSubError::InvalidSubject(why.into()));
    if subject.is_empty() {
        return bad("empty");
    }
    if subject.len() > MAX_SUBJECT_BYTES {
        return bad("longer than 256 bytes");
    }
    if subject.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return bad("contains whitespace or control characters");
    }
    let tokens: Vec<&str> = subject.split('.').collect();
    if tokens.len() > MAX_SUBJECT_TOKENS {
        return bad("more than 16 tokens");
    }
    for (i, t) in tokens.iter().enumerate() {
        if t.is_empty() {
            return bad("empty token");
        }
        let wild = *t == "*" || *t == ">";
        if wild && !wildcards {
            return bad("wildcards cannot be published to");
        }
        if *t == ">" && i + 1 != tokens.len() {
            return bad("'>' must be the last token");
        }
        if !wild && (t.contains('*') || t.contains('>')) {
            return bad("'*' and '>' must be whole tokens");
        }
    }
    Ok(())
}

const OPEN: u8 = 0;
const UNSUBSCRIBED: u8 = 1;
const SLOW: u8 = 2;

struct Shared {
    bytes: AtomicUsize,
    state: AtomicU8,
}

struct Listener {
    id: u64,
    namespace: String,
    patterns: Vec<Pattern>,
    tx: Sender<Message>,
    shared: Arc<Shared>,
}
impl Listener {
    /// The name relative to this listener's namespace, when it matches.
    fn matches<'a>(&self, raw: &'a str) -> Option<&'a str> {
        let name = raw.strip_prefix(self.namespace.as_str())?;
        self.patterns
            .iter()
            .any(|p| p.matches(name))
            .then_some(name)
    }
    fn exact(&self) -> Option<&str> {
        match self.patterns.as_slice() {
            [Pattern::Exact(name)] => Some(name),
            _ => None,
        }
    }
}

#[derive(Default)]
struct Counters {
    published: AtomicU64,
    delivered: AtomicU64,
    slow_consumers: AtomicU64,
    requests: AtomicU64,
    request_timeouts: AtomicU64,
}

/// A snapshot of [`Counters`] plus the live subscription count.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PubSubStats {
    /// Messages published.
    pub published: u64,
    /// Deliveries queued (one message to three listeners counts three).
    pub delivered: u64,
    /// Listeners closed for falling behind.
    pub slow_consumers: u64,
    /// Requests sent (request/reply).
    pub requests: u64,
    /// Requests that got no reply in time.
    pub request_timeouts: u64,
    /// Live listeners.
    pub subscriptions: u64,
}

#[derive(Default)]
pub(crate) struct Registry {
    listeners: Vec<Listener>,
    next: u64,
    counters: Arc<Counters>,
}
pub(crate) type Broker = Arc<Mutex<Registry>>;

/// Async message stream. Dropping it unsubscribes just this listener.
pub struct Subscription {
    registry: Weak<Mutex<Registry>>,
    id: u64,
    rx: Receiver<Message>,
    shared: Arc<Shared>,
}
impl Subscription {
    /// Receive the next message, or None after the stream ends.
    pub async fn recv(&mut self) -> Option<Message> {
        let message = self.rx.recv().await?;
        self.shared
            .bytes
            .fetch_sub(message.payload.len(), Ordering::Relaxed);
        Some(message)
    }
    /// Why the stream ended; None while it is open.
    pub fn closed(&self) -> Option<Closed> {
        match self.shared.state.load(Ordering::Relaxed) {
            OPEN => None,
            SLOW => Some(Closed::SlowConsumer),
            _ => Some(Closed::Unsubscribed),
        }
    }
    /// Close this subscription.
    pub fn unsubscribe(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry
                .lock()
                .unwrap()
                .listeners
                .retain(|l| l.id != self.id);
        }
        let _ = self.shared.state.compare_exchange(
            OPEN,
            UNSUBSCRIBED,
            Ordering::Relaxed,
            Ordering::Relaxed,
        );
        self.rx.close();
        self.registry = Weak::new();
    }
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.unsubscribe();
    }
}

fn inbox() -> String {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    let mut bytes = [0u8; 22];
    getrandom::fill(&mut bytes).expect("random inbox");
    let id: String = bytes
        .iter()
        .map(|b| ALPHABET[*b as usize % ALPHABET.len()] as char)
        .collect();
    format!("{INBOX_PREFIX}{id}")
}

impl<S: Storage> Core<S> {
    /// Listen in `namespace` (empty: every channel, raw names) on `patterns`.
    /// A message matching several patterns is delivered once.
    pub fn listen(&self, namespace: &str, patterns: Vec<Pattern>) -> Subscription {
        let (tx, rx) = mpsc::channel(QUEUE_MESSAGES);
        let shared = Arc::new(Shared {
            bytes: AtomicUsize::new(0),
            state: AtomicU8::new(OPEN),
        });
        let mut r = self.broker.lock().unwrap();
        r.next += 1;
        let id = r.next;
        r.listeners.push(Listener {
            id,
            namespace: namespace.into(),
            patterns,
            tx,
            shared: shared.clone(),
        });
        Subscription {
            registry: Arc::downgrade(&self.broker),
            id,
            rx,
            shared,
        }
    }
    /// Listen on NATS subjects in a namespace; subjects without wildcards are exact.
    pub fn subscribe_subjects(
        &self,
        namespace: &str,
        subjects: &[String],
    ) -> Result<Subscription, PubSubError> {
        if subjects.is_empty() {
            return Err(PubSubError::InvalidSubject("no subjects".into()));
        }
        if subjects.len() > MAX_SUBJECTS {
            return Err(PubSubError::InvalidSubject(
                "more than 1024 subjects".into(),
            ));
        }
        let mut patterns = Vec::with_capacity(subjects.len());
        for s in subjects {
            validate_subject(s, true)?;
            let p = if s.split('.').any(|t| t == "*" || t == ">") {
                Pattern::Subject(s.clone())
            } else {
                Pattern::Exact(s.clone())
            };
            if !patterns.contains(&p) {
                patterns.push(p);
            }
        }
        Ok(self.listen(namespace, patterns))
    }
    /// Listen on a channel (raw name, every namespace visible).
    pub fn subscribe(&self, channel: &str) -> Subscription {
        self.listen("", vec![Pattern::Exact(channel.into())])
    }
    /// Listen on channels matching a Redis glob (raw names).
    pub fn psubscribe(&self, pattern: &str) -> Subscription {
        self.psubscribe_any(&[pattern.into()])
    }
    /// Listen once to raw channels matching any Redis glob; no patterns means all.
    pub fn psubscribe_any(&self, patterns: &[String]) -> Subscription {
        let mut patterns = if patterns.is_empty() {
            vec!["*".into()]
        } else {
            patterns.to_vec()
        };
        patterns.sort_unstable();
        patterns.dedup();
        self.listen("", patterns.into_iter().map(Pattern::Glob).collect())
    }
    fn unlisten(&self, name: Option<&str>, pattern: bool) -> usize {
        let mut r = self.broker.lock().unwrap();
        let before = r.listeners.len();
        r.listeners.retain(|l| {
            let full = |n: &str| name.is_none_or(|want| format!("{}{n}", l.namespace) == want);
            let hit = match l.patterns.as_slice() {
                [Pattern::Exact(n)] => !pattern && full(n),
                [Pattern::Glob(p)] | [Pattern::Subject(p)] => pattern && full(p),
                _ => pattern && name.is_none(),
            };
            if hit {
                l.shared.state.store(UNSUBSCRIBED, Ordering::Relaxed);
            }
            !hit
        });
        before - r.listeners.len()
    }
    /// Remove exact subscriptions for one or all raw channels.
    pub fn unsubscribe(&self, channel: Option<&str>) -> usize {
        self.unlisten(channel, false)
    }
    /// Remove pattern subscriptions for one or all raw patterns.
    pub fn punsubscribe(&self, pattern: Option<&str>) -> usize {
        self.unlisten(pattern, true)
    }
    /// Deliver a text message to a raw channel; returns listeners reached.
    pub fn publish(&self, channel: &str, message: &str) -> usize {
        self.publish_message(channel, message.as_bytes().to_vec(), None)
    }
    /// Deliver to a raw channel (namespace prefix included). Listeners whose
    /// queue is full are closed as slow consumers and not counted.
    pub fn publish_message(
        &self,
        raw_channel: &str,
        payload: Vec<u8>,
        reply_to: Option<String>,
    ) -> usize {
        let mut r = self.broker.lock().unwrap();
        let counters = r.counters.clone();
        counters.published.fetch_add(1, Ordering::Relaxed);
        let mut reached = 0;
        let mut slow = vec![];
        for l in &r.listeners {
            let Some(name) = l.matches(raw_channel) else {
                continue;
            };
            let queued = l.shared.bytes.load(Ordering::Relaxed);
            if queued > 0 && queued + payload.len() > QUEUE_BYTES {
                slow.push(l.id);
                continue;
            }
            let message = Message {
                channel: name.into(),
                payload: payload.clone(),
                reply_to: reply_to
                    .as_deref()
                    .and_then(|t| t.strip_prefix(l.namespace.as_str()))
                    .map(Into::into),
            };
            match l.tx.try_send(message) {
                Ok(()) => {
                    l.shared.bytes.fetch_add(payload.len(), Ordering::Relaxed);
                    reached += 1;
                }
                Err(TrySendError::Full(_)) => slow.push(l.id),
                Err(TrySendError::Closed(_)) => {}
            }
        }
        if !slow.is_empty() {
            r.listeners.retain(|l| {
                if slow.contains(&l.id) {
                    l.shared.state.store(SLOW, Ordering::Relaxed);
                    false
                } else {
                    true
                }
            });
            counters
                .slow_consumers
                .fetch_add(slow.len() as u64, Ordering::Relaxed);
        }
        counters
            .delivered
            .fetch_add(reached as u64, Ordering::Relaxed);
        reached
    }
    /// Publish on a subject of a namespace through the subject API.
    pub fn publish_subject(
        &self,
        namespace: &str,
        subject: &str,
        payload: Vec<u8>,
        reply_to: Option<&str>,
    ) -> Result<usize, PubSubError> {
        validate_subject(subject, false)?;
        if let Some(r) = reply_to {
            validate_subject(r, false)?;
        }
        Ok(self.publish_message(
            &format!("{namespace}{subject}"),
            payload,
            reply_to.map(|r| format!("{namespace}{r}")),
        ))
    }
    /// Publish with a fresh inbox and wait for the first reply.
    pub async fn request(
        &self,
        namespace: &str,
        subject: &str,
        payload: Vec<u8>,
        timeout: Option<Duration>,
    ) -> Result<Message, PubSubError> {
        validate_subject(subject, false)?;
        let timeout = timeout.unwrap_or(REQUEST_TIMEOUT).min(MAX_REQUEST_TIMEOUT);
        let counters = self.broker.lock().unwrap().counters.clone();
        counters.requests.fetch_add(1, Ordering::Relaxed);
        let inbox = inbox();
        let mut replies = self.listen(namespace, vec![Pattern::Exact(inbox.clone())]);
        if self.publish_subject(namespace, subject, payload, Some(&inbox))? == 0 {
            return Err(PubSubError::NoResponders);
        }
        match tokio::time::timeout(timeout, replies.recv()).await {
            Ok(Some(reply)) => Ok(reply),
            _ => {
                counters.request_timeouts.fetch_add(1, Ordering::Relaxed);
                Err(PubSubError::Timeout)
            }
        }
    }
    /// Counters and the live subscription count.
    pub fn pubsub_stats(&self) -> PubSubStats {
        let r = self.broker.lock().unwrap();
        let c = &r.counters;
        PubSubStats {
            published: c.published.load(Ordering::Relaxed),
            delivered: c.delivered.load(Ordering::Relaxed),
            slow_consumers: c.slow_consumers.load(Ordering::Relaxed),
            requests: c.requests.load(Ordering::Relaxed),
            request_timeouts: c.request_timeouts.load(Ordering::Relaxed),
            subscriptions: r.listeners.len() as u64,
        }
    }
    /// Active literal channels (raw names) in subscription order.
    pub fn pubsub_channels(&self, pattern: &str) -> Vec<String> {
        self.pubsub_channel_counts(pattern)
            .into_iter()
            .map(|(channel, _)| channel)
            .collect()
    }
    /// Snapshot raw literal channels and their exact subscriber counts together.
    pub fn pubsub_channel_counts(&self, pattern: &str) -> Vec<(String, usize)> {
        let r = self.broker.lock().unwrap();
        let mut out: Vec<(String, usize)> = vec![];
        for l in &r.listeners {
            let Some(name) = l.exact() else { continue };
            let raw = format!("{}{name}", l.namespace);
            if !glob_matches(pattern, &raw) {
                continue;
            }
            match out.iter_mut().find(|(c, _)| *c == raw) {
                Some((_, n)) => *n += 1,
                None => out.push((raw, 1)),
            }
        }
        out
    }
    /// Exact listeners of one raw channel.
    pub fn pubsub_numsub(&self, channel: &str) -> usize {
        self.broker
            .lock()
            .unwrap()
            .listeners
            .iter()
            .filter(|l| {
                l.exact()
                    .is_some_and(|n| format!("{}{n}", l.namespace) == channel)
            })
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn db() -> Core<ssdb_storage::MemStorage> {
        Core::open(ssdb_storage::MemStorage::new(), Default::default())
            .await
            .unwrap()
    }
    fn text(m: &Message) -> &str {
        std::str::from_utf8(&m.payload).unwrap()
    }

    #[tokio::test]
    async fn multiple_patterns_deliver_once_and_count_matching_listeners() {
        let db = db().await;
        let mut sub = db.psubscribe_any(&["orders.*".into(), "orders.new".into()]);
        let _a = db.subscribe("orders.new");
        let _b = db.subscribe("orders.new");
        assert_eq!(
            db.pubsub_channel_counts("*"),
            vec![("orders.new".into(), 2)]
        );
        assert_eq!(db.publish("other", "ignored"), 0);
        assert_eq!(db.publish("orders.new", "one"), 3);
        assert_eq!(text(&sub.recv().await.unwrap()), "one");
        assert_eq!(db.publish("orders.next", "two"), 1);
        assert_eq!(text(&sub.recv().await.unwrap()), "two");
        drop(sub);
        assert_eq!(db.publish("orders.next", "closed"), 0);
    }

    #[tokio::test]
    async fn pubsub_streams() {
        let db = db().await;
        let mut a = db.subscribe("a.1");
        let b = db.subscribe("a.1");
        let mut p = db.psubscribe("a.?");
        let _c = db.subscribe("abc");
        assert_eq!(db.pubsub_channels("a*"), ["a.1", "abc"]);
        assert_eq!(db.pubsub_numsub("a.1"), 2);
        assert_eq!(db.publish("a.1", "one"), 3);
        assert_eq!(db.publish("ax1", "two"), 0);
        assert_eq!(a.recv().await, p.recv().await);
        drop(b);
        assert_eq!(db.unsubscribe(Some("a.1")), 1);
        assert_eq!(a.closed(), Some(Closed::Unsubscribed));
        let _new = db.subscribe("a.1");
        a.unsubscribe();
        assert_eq!(a.recv().await, None);
        assert_eq!(db.pubsub_numsub("a.1"), 1);
        assert_eq!(db.punsubscribe(None), 1);
        assert_eq!(p.recv().await, None);
        assert_eq!(db.unsubscribe(None), 2);
    }

    #[test]
    fn subject_rules() {
        assert!(subject_matches("orders.*", "orders.new"));
        assert!(!subject_matches("orders.*", "orders.eu.new"));
        assert!(!subject_matches("orders.*", "orders"));
        assert!(subject_matches("orders.>", "orders.eu.new"));
        assert!(subject_matches("orders.>", "orders.new"));
        assert!(!subject_matches("orders.>", "orders"));
        assert!(subject_matches("*.new", "orders.new"));
        assert!(subject_matches(">", "a"));
        assert!(subject_matches("a.b", "a.b"));
        assert!(!subject_matches("a.b", "a.b.c"));
        assert!(!subject_matches("a.*.c", "a.b.d"));
        for ok in ["a", "a.b", "a.*", "a.>", "*", ">", "_INBOX.x"] {
            assert_eq!(validate_subject(ok, true), Ok(()), "{ok}");
        }
        for bad in [
            "", "a..b", ".a", "a.", "a.>.b", "ord*", "a.b>", "a b", "a\tb",
        ] {
            assert!(validate_subject(bad, true).is_err(), "{bad}");
        }
        assert!(validate_subject("a.*", false).is_err());
        assert!(validate_subject(&"a".repeat(257), true).is_err());
        assert!(validate_subject(&["a"; 17].join("."), true).is_err());
    }

    #[tokio::test]
    async fn subjects_wildcards_and_namespaces() {
        let db = db().await;
        let mut one = db
            .subscribe_subjects("c:s1:", &["orders.*".into(), "orders.>".into()])
            .unwrap();
        let mut other = db
            .subscribe_subjects("c:s2:", &["orders.>".into()])
            .unwrap();
        let mut admin = db.psubscribe("*");
        assert_eq!(
            db.publish_subject("c:s1:", "orders.new", b"\x00bin".to_vec(), None),
            Ok(2)
        );
        let m = one.recv().await.unwrap();
        assert_eq!(
            (m.channel.as_str(), m.payload.as_slice()),
            ("orders.new", &b"\x00bin"[..])
        );
        assert_eq!(admin.recv().await.unwrap().channel, "c:s1:orders.new");
        assert_eq!(
            db.publish_subject("c:s1:", "orders.eu.new", vec![], None),
            Ok(2)
        );
        assert_eq!(one.recv().await.unwrap().channel, "orders.eu.new");
        // The other server's listener saw nothing.
        assert!(other.rx.try_recv().is_err());
        assert!(
            db.publish_subject("c:s1:", "orders.*", vec![], None)
                .is_err()
        );
        assert!(db.subscribe_subjects("c:s1:", &["a..b".into()]).is_err());
        assert!(db.subscribe_subjects("c:s1:", &[]).is_err());
        // Exact subjects count as channels for PUBSUB NUMSUB.
        let _exact = db.subscribe_subjects("c:s1:", &["jobs".into()]).unwrap();
        assert_eq!(db.pubsub_numsub("c:s1:jobs"), 1);
    }

    #[tokio::test]
    async fn slow_consumer_is_closed_and_others_keep_receiving() {
        let db = db().await;
        let mut slow = db.subscribe("t");
        let mut fast = db.subscribe("t");
        for i in 0..QUEUE_MESSAGES {
            assert_eq!(db.publish("t", "x"), 2, "message {i}");
            fast.recv().await.unwrap();
        }
        assert_eq!(db.publish("t", "over"), 1);
        assert_eq!(text(&fast.recv().await.unwrap()), "over");
        assert_eq!(slow.closed(), Some(Closed::SlowConsumer));
        let mut drained = 0;
        while slow.recv().await.is_some() {
            drained += 1;
        }
        assert_eq!(drained, QUEUE_MESSAGES);
        assert_eq!(db.pubsub_stats().slow_consumers, 1);
        assert_eq!(db.pubsub_numsub("t"), 1);
    }

    #[tokio::test]
    async fn byte_limit_counts_as_slow() {
        let db = db().await;
        let sub = db.subscribe("big");
        let chunk = vec![0u8; 3 << 20];
        assert_eq!(db.publish_message("big", chunk.clone(), None), 1);
        assert_eq!(db.publish_message("big", chunk.clone(), None), 1);
        assert_eq!(db.publish_message("big", chunk.clone(), None), 0);
        assert_eq!(sub.closed(), Some(Closed::SlowConsumer));
        // Reading frees bytes: a fresh listener that keeps up is never slow.
        let mut ok = db.subscribe("big2");
        for _ in 0..8 {
            assert_eq!(db.publish_message("big2", chunk.clone(), None), 1);
            ok.recv().await.unwrap();
        }
        assert_eq!(ok.closed(), None);
        drop(sub);
    }

    #[tokio::test]
    async fn request_reply() {
        let db = Arc::new(db().await);
        assert_eq!(
            db.request("c:s1:", "svc.echo", b"hi".to_vec(), None).await,
            Err(PubSubError::NoResponders)
        );
        let mut svc = db.subscribe_subjects("c:s1:", &["svc.*".into()]).unwrap();
        let responder = {
            let db = db.clone();
            tokio::spawn(async move {
                let m = svc.recv().await.unwrap();
                let to = m.reply_to.clone().unwrap();
                assert!(to.starts_with(INBOX_PREFIX));
                let mut out = b"re:".to_vec();
                out.extend(&m.payload);
                db.publish_subject("c:s1:", &to, out, None).unwrap();
                svc
            })
        };
        let reply = db
            .request("c:s1:", "svc.echo", b"hi".to_vec(), None)
            .await
            .unwrap();
        assert_eq!(reply.payload, b"re:hi");
        let _svc = responder.await.unwrap();
        // Listener exists but never answers: timeout.
        assert_eq!(
            db.request("c:s1:", "svc.slow", vec![], Some(Duration::from_millis(50)))
                .await,
            Err(PubSubError::Timeout)
        );
        let stats = db.pubsub_stats();
        assert_eq!((stats.requests, stats.request_timeouts), (3, 1));
    }
}
