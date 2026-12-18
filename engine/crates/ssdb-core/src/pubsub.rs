//! Local pub/sub. Each receiver owns one subscription.
use crate::core::{Core, glob_matches};
use ssdb_storage::Storage;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};

/// Channel and message, including the actual channel for pattern listeners.
pub type Message = (String, String);
#[derive(Default)]
struct Group {
    name: String,
    pattern: bool,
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
    fn listen(&self, name: &str, pattern: bool) -> Subscription {
        let (tx, rx) = mpsc::unbounded_channel();
        let mut r = self.broker.lock().unwrap();
        r.next += 1;
        let id = r.next;
        if let Some(group) = r
            .groups
            .iter_mut()
            .find(|g| g.name == name && g.pattern == pattern)
        {
            group.listeners.push((id, tx));
        } else {
            r.groups.push(Group {
                name: name.into(),
                pattern,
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
        self.listen(channel, false)
    }
    /// Listen on channels matching a glob.
    pub fn psubscribe(&self, pattern: &str) -> Subscription {
        self.listen(pattern, true)
    }
    fn unlisten(&self, name: Option<&str>, pattern: bool) -> usize {
        let mut count = 0;
        self.broker.lock().unwrap().groups.retain(|g| {
            if g.pattern == pattern && name.is_none_or(|n| n == g.name) {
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
            .filter(|g| {
                if g.pattern {
                    glob_matches(&g.name, channel)
                } else {
                    g.name == channel
                }
            })
            .flat_map(|g| &g.listeners)
            .filter(|(_, tx)| tx.send((channel.into(), message.into())).is_ok())
            .count()
    }
    /// Active literal channels in subscription order.
    pub fn pubsub_channels(&self, pattern: &str) -> Vec<String> {
        self.broker
            .lock()
            .unwrap()
            .groups
            .iter()
            .filter(|g| !g.pattern && glob_matches(pattern, &g.name))
            .map(|g| g.name.clone())
            .collect()
    }
    /// Exact listeners only.
    pub fn pubsub_numsub(&self, channel: &str) -> usize {
        self.broker
            .lock()
            .unwrap()
            .groups
            .iter()
            .find(|g| !g.pattern && g.name == channel)
            .map_or(0, |g| g.listeners.len())
    }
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
