//! Local pub/sub. Each receiver owns one subscription.
use crate::core::{Core, glob_matches};
use ssdb_storage::Storage;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};

/// Channel and message, including the actual channel for pattern listeners.
pub type Message = (String, String);
#[derive(PartialEq, Eq)]
enum Filter {
    Exact(String),
    Patterns(Vec<String>),
}

impl Filter {
    fn matches(&self, channel: &str) -> bool {
        match self {
            Self::Exact(name) => name == channel,
            Self::Patterns(patterns) => patterns.iter().any(|p| glob_matches(p, channel)),
        }
    }
}

struct Group {
    filter: Filter,
    listeners: Vec<(u64, UnboundedSender<Message>)>,
}
#[derive(Default)]
pub(crate) struct Registry {
    groups: Vec<Group>,
    next: u64,
}
pub(crate) type Broker = Arc<Mutex<Registry>>;
/// Async message stream. Dropping it unsubscribes just this listener.
pub struct Subscription {
    registry: Weak<Mutex<Registry>>,
    id: u64,
    rx: UnboundedReceiver<Message>,
}
impl Subscription {
    /// Receive the next message, or None after the stream ends.
    pub async fn recv(&mut self) -> Option<Message> {
        self.rx.recv().await
    }
    /// Close this subscription.
    pub fn unsubscribe(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry.lock().unwrap().groups.retain_mut(|g| {
                g.listeners.retain(|(id, _)| *id != self.id);
                !g.listeners.is_empty()
            });
        }
        self.registry = Weak::new();
    }
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.unsubscribe();
    }
}
impl<S: Storage> Core<S> {
    fn listen(&self, filter: Filter) -> Subscription {
        let (tx, rx) = mpsc::unbounded_channel();
        let mut r = self.broker.lock().unwrap();
        r.next += 1;
        let id = r.next;
        if let Some(group) = r.groups.iter_mut().find(|g| g.filter == filter) {
            group.listeners.push((id, tx));
        } else {
            r.groups.push(Group {
                filter,
                listeners: vec![(id, tx)],
            });
        }
        Subscription {
            registry: Arc::downgrade(&self.broker),
            id,
            rx,
        }
    }
    /// Listen on a channel.
    pub fn subscribe(&self, channel: &str) -> Subscription {
        self.listen(Filter::Exact(channel.into()))
    }
    /// Listen on channels matching a glob.
    pub fn psubscribe(&self, pattern: &str) -> Subscription {
        self.psubscribe_any(&[pattern.into()])
    }
    /// Listen once to channels matching any requested glob; no patterns means all.
    pub fn psubscribe_any(&self, patterns: &[String]) -> Subscription {
        let mut patterns = if patterns.is_empty() {
            vec!["*".into()]
        } else {
            patterns.to_vec()
        };
        patterns.sort_unstable();
        patterns.dedup();
        self.listen(Filter::Patterns(patterns))
    }
    fn unlisten(&self, name: Option<&str>, pattern: bool) -> usize {
        let mut count = 0;
        self.broker.lock().unwrap().groups.retain(|g| {
            let matches = match &g.filter {
                Filter::Exact(channel) => !pattern && name.is_none_or(|n| n == channel),
                Filter::Patterns(patterns) => {
                    pattern && name.is_none_or(|n| patterns.len() == 1 && patterns[0] == n)
                }
            };
            if matches {
                count += g.listeners.len();
                false
            } else {
                true
            }
        });
        count
    }
    /// Remove exact subscriptions for one or all channels.
    pub fn unsubscribe(&self, channel: Option<&str>) -> usize {
        self.unlisten(channel, false)
    }
    /// Remove subscriptions for one or all patterns.
    pub fn punsubscribe(&self, pattern: Option<&str>) -> usize {
        self.unlisten(pattern, true)
    }
    /// Deliver to all matching subscriptions and return the number reached.
    pub fn publish(&self, channel: &str, message: &str) -> usize {
        let r = self.broker.lock().unwrap();
        r.groups
            .iter()
            .filter(|g| g.filter.matches(channel))
            .flat_map(|g| &g.listeners)
            .filter(|(_, tx)| tx.send((channel.into(), message.into())).is_ok())
            .count()
    }
    /// Active literal channels in subscription order.
    pub fn pubsub_channels(&self, pattern: &str) -> Vec<String> {
        self.pubsub_channel_counts(pattern)
            .into_iter()
            .map(|(channel, _)| channel)
            .collect()
    }
    /// Snapshot literal channels and their exact subscriber counts together.
    pub fn pubsub_channel_counts(&self, pattern: &str) -> Vec<(String, usize)> {
        self.broker
            .lock()
            .unwrap()
            .groups
            .iter()
            .filter_map(|g| match &g.filter {
                Filter::Exact(name) if glob_matches(pattern, name) => {
                    Some((name.clone(), g.listeners.len()))
                }
                _ => None,
            })
            .collect()
    }
    /// Exact listeners only.
    pub fn pubsub_numsub(&self, channel: &str) -> usize {
        self.broker
            .lock()
            .unwrap()
            .groups
            .iter()
            .find(|g| matches!(&g.filter, Filter::Exact(name) if name == channel))
            .map_or(0, |g| g.listeners.len())
    }
}
#[tokio::test]
async fn multiple_patterns_deliver_once_and_count_matching_listeners() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    let mut sub = db.psubscribe_any(&["orders.*".into(), "orders.new".into()]);
    let _a = db.subscribe("orders.new");
    let _b = db.subscribe("orders.new");
    assert_eq!(
        db.pubsub_channel_counts("*"),
        vec![("orders.new".into(), 2)]
    );
    assert_eq!(db.publish("other", "ignored"), 0);
    assert_eq!(db.publish("orders.new", "one"), 3);
    assert_eq!(sub.recv().await.unwrap().1, "one");
    assert_eq!(db.publish("orders.next", "two"), 1);
    assert_eq!(sub.recv().await.unwrap().1, "two");
    drop(sub);
    assert_eq!(db.publish("orders.next", "closed"), 0);
}
#[tokio::test]
async fn pubsub_streams() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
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
    let _new = db.subscribe("a.1");
    a.unsubscribe();
    assert_eq!(a.recv().await, None);
    assert_eq!(db.pubsub_numsub("a.1"), 1);
    assert_eq!(db.punsubscribe(None), 1);
    assert_eq!(p.recv().await, None);
    assert_eq!(db.unsubscribe(None), 2);
}
