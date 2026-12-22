//! Stream consumer groups (Phase 12, step 12.3).
//!
//! Design: `docs/superpowers/specs/2026-12-22-stream-groups.md`. The stream
//! itself stays the 0.5 record at `x:<name>`; the groups of a stream live in
//! one new record, `xg:<escaped name>`, written under the stream's lock, so a
//! group operation and an `XADD` never interleave.
use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::stream::{Id, ZERO, array, parse_id, stored_id};
use crate::value::{Value, decode_payload, encode_payload};
use ssdb_storage::Storage;

/// The storage key of the consumer groups of stream `name`.
pub fn groups_key(name: &str) -> String {
    format!("xg:{}", keys::escape_key_name(name))
}

#[derive(Clone, Debug, PartialEq)]
struct Pending {
    id: Id,
    consumer: String,
    at: u64,
    count: u64,
}

#[derive(Clone, Debug, PartialEq)]
struct Group {
    name: String,
    last: Id,
    consumers: Vec<(String, u64)>,
    pending: Vec<Pending>,
}
impl Group {
    fn touch(&mut self, consumer: &str, now: u64) {
        match self.consumers.iter_mut().find(|(c, _)| c == consumer) {
            Some((_, seen)) => *seen = now,
            None => self.consumers.push((consumer.into(), now)),
        }
    }
    fn add_pending(&mut self, p: Pending) {
        match self
            .pending
            .binary_search_by(|x| x.id.partial_cmp(&p.id).unwrap())
        {
            Ok(i) => self.pending[i] = p,
            Err(i) => self.pending.insert(i, p),
        }
    }
}

fn s(v: impl Into<String>) -> Value {
    Value::String(v.into())
}
fn n(v: u64) -> Value {
    Value::Number(v as f64)
}
fn get<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(fields) => fields.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}
fn text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(t)) => t.clone(),
        _ => String::new(),
    }
}
fn num(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(x)) if *x >= 0. => *x as u64,
        _ => 0,
    }
}
fn corrupt() -> CoreError {
    CoreError::Type("ERR the consumer group record is damaged".into())
}

fn decode_groups(raw: &[u8]) -> Result<Vec<Group>> {
    let Value::Object(groups) = decode_payload(raw)? else {
        return Err(corrupt());
    };
    groups
        .into_iter()
        .map(|(name, g)| {
            let consumers = match get(&g, "consumers") {
                Some(Value::Object(c)) => {
                    c.iter().map(|(k, v)| (k.clone(), num(Some(v)))).collect()
                }
                _ => vec![],
            };
            let pending = match get(&g, "pending") {
                Some(Value::Array(rows)) => rows
                    .iter()
                    .map(|row| match row {
                        Value::Array(cols) if cols.len() == 4 => Ok(Pending {
                            id: parse_id(&text(cols.first()))?,
                            consumer: text(cols.get(1)),
                            at: num(cols.get(2)),
                            count: num(cols.get(3)),
                        }),
                        _ => Err(corrupt()),
                    })
                    .collect::<Result<Vec<_>>>()?,
                _ => vec![],
            };
            Ok(Group {
                last: parse_id(&text(get(&g, "last")))?,
                name,
                consumers,
                pending,
            })
        })
        .collect()
}

fn encode_groups(groups: &[Group]) -> Vec<u8> {
    encode_payload(&Value::Object(
        groups
            .iter()
            .map(|g| {
                (
                    g.name.clone(),
                    Value::Object(vec![
                        ("last".into(), s(g.last.to_string())),
                        (
                            "consumers".into(),
                            Value::Object(
                                g.consumers
                                    .iter()
                                    .map(|(c, t)| (c.clone(), n(*t)))
                                    .collect(),
                            ),
                        ),
                        (
                            "pending".into(),
                            Value::Array(
                                g.pending
                                    .iter()
                                    .map(|p| {
                                        Value::Array(vec![
                                            s(p.id.to_string()),
                                            s(p.consumer.clone()),
                                            n(p.at),
                                            n(p.count),
                                        ])
                                    })
                                    .collect(),
                            ),
                        ),
                    ]),
                )
            })
            .collect(),
    ))
}

/// `XPENDING key group` summary.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingSummary {
    /// Entries delivered and not acknowledged.
    pub count: usize,
    /// Lowest and highest pending ID.
    pub range: Option<(String, String)>,
    /// Consumers with pending entries, by name, with their counts.
    pub consumers: Vec<(String, usize)>,
}

/// One row of `XPENDING key group start end count`.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingEntry {
    /// Entry ID.
    pub id: String,
    /// Consumer that holds it.
    pub consumer: String,
    /// Milliseconds since the last delivery.
    pub idle: u64,
    /// Times delivered.
    pub deliveries: u64,
}

/// Options of `XCLAIM`.
#[derive(Debug, Clone, Default)]
pub struct ClaimOptions {
    /// Set the idle time to this many milliseconds instead of 0.
    pub idle: Option<u64>,
    /// Set the delivery time to this Unix time in milliseconds.
    pub time: Option<u64>,
    /// Set the delivery count.
    pub retry_count: Option<u64>,
    /// Create the pending entry when it is missing but the entry exists.
    pub force: bool,
    /// Return IDs only and leave the delivery count alone.
    pub just_id: bool,
}

/// Group details for `XINFO GROUPS`.
#[derive(Debug, Clone, PartialEq)]
pub struct GroupInfo {
    /// Group name.
    pub name: String,
    /// Number of consumers.
    pub consumers: usize,
    /// Entries delivered and not acknowledged.
    pub pending: usize,
    /// Last ID delivered to the group.
    pub last_delivered: String,
    /// Entries after the last delivered ID.
    pub lag: usize,
}

fn no_group(key: &str, group: &str) -> CoreError {
    CoreError::Type(format!(
        "NOGROUP No such key '{key}' or consumer group '{group}'"
    ))
}

struct State {
    entries: Vec<Value>,
    groups: Vec<Group>,
    stream_exists: bool,
}
impl State {
    fn group(&mut self, key: &str, name: &str) -> Result<&mut Group> {
        self.groups
            .iter_mut()
            .find(|g| g.name == name)
            .ok_or_else(|| no_group(key, name))
    }
    fn top(&self) -> Id {
        self.entries.last().map_or(ZERO, stored_id)
    }
    fn entry(&self, id: Id) -> Option<&Value> {
        self.entries
            .binary_search_by(|e| stored_id(e).partial_cmp(&id).unwrap())
            .ok()
            .map(|i| &self.entries[i])
    }
}

fn start_id(text: &str, state: &State) -> Result<Id> {
    if text == "$" {
        Ok(state.top())
    } else {
        parse_id(text)
    }
}

impl<S: Storage> Core<S> {
    async fn with_groups<T>(
        &self,
        key: &str,
        edit: impl FnOnce(&mut State, u64) -> Result<T>,
    ) -> Result<T> {
        let stream = keys::storage_key("x", key, None);
        let gkey = groups_key(key);
        let _guard = self.locks.lock(stream.as_bytes()).await;
        let record = self.read_live_record(&stream).await?;
        let entries = match &record {
            Some(r) => array(decode_payload(&r.payload)?)?,
            None => vec![],
        };
        let groups = match self.read_live_record(&gkey).await? {
            Some(r) => decode_groups(&r.payload)?,
            None => vec![],
        };
        let mut state = State {
            stream_exists: record.is_some(),
            entries,
            groups: groups.clone(),
        };
        let result = edit(&mut state, self.now())?;
        if state.groups != groups {
            if state.groups.is_empty() {
                self.remove_live_record(&gkey).await?;
            } else {
                self.write_record(&gkey, &encode_groups(&state.groups), None, None)
                    .await?;
            }
        }
        Ok(result)
    }

    /// `XGROUP CREATE key group id|$ [MKSTREAM]`.
    pub async fn xgroup_create(
        &self,
        key: &str,
        group: &str,
        id: &str,
        mkstream: bool,
    ) -> Result<()> {
        self.with_groups(key, |st, _| {
            if !st.stream_exists && !mkstream && st.groups.is_empty() {
                return Err(CoreError::Type("ERR The XGROUP subcommand requires the key to exist. Note that for CREATE you may want to use the MKSTREAM option to create an empty stream automatically.".into()));
            }
            if st.groups.iter().any(|g| g.name == group) {
                return Err(CoreError::Type("BUSYGROUP Consumer Group name already exists".into()));
            }
            let last = start_id(id, st)?;
            st.groups.push(Group {
                name: group.into(),
                last,
                consumers: vec![],
                pending: vec![],
            });
            Ok(())
        })
        .await
    }

    /// `XGROUP DESTROY`: true when the group existed.
    pub async fn xgroup_destroy(&self, key: &str, group: &str) -> Result<bool> {
        self.with_groups(key, |st, _| {
            let before = st.groups.len();
            st.groups.retain(|g| g.name != group);
            Ok(st.groups.len() != before)
        })
        .await
    }

    /// `XGROUP SETID key group id|$`.
    pub async fn xgroup_setid(&self, key: &str, group: &str, id: &str) -> Result<()> {
        self.with_groups(key, |st, _| {
            let last = start_id(id, st)?;
            st.group(key, group)?.last = last;
            Ok(())
        })
        .await
    }

    /// `XGROUP CREATECONSUMER`: true when it was created.
    pub async fn xgroup_createconsumer(
        &self,
        key: &str,
        group: &str,
        consumer: &str,
    ) -> Result<bool> {
        self.with_groups(key, |st, now| {
            let g = st.group(key, group)?;
            if g.consumers.iter().any(|(c, _)| c == consumer) {
                return Ok(false);
            }
            g.touch(consumer, now);
            Ok(true)
        })
        .await
    }

    /// `XGROUP DELCONSUMER`: the number of pending entries it held.
    pub async fn xgroup_delconsumer(
        &self,
        key: &str,
        group: &str,
        consumer: &str,
    ) -> Result<usize> {
        self.with_groups(key, |st, _| {
            let g = st.group(key, group)?;
            let before = g.pending.len();
            g.pending.retain(|p| p.consumer != consumer);
            g.consumers.retain(|(c, _)| c != consumer);
            Ok(before - g.pending.len())
        })
        .await
    }

    /// `XREADGROUP` for one stream. `start` is `>` for new entries (they
    /// become pending unless `noack`) or an ID to re-read this consumer's
    /// pending entries after it (a deleted entry comes back with null fields).
    pub async fn xreadgroup(
        &self,
        key: &str,
        group: &str,
        consumer: &str,
        start: &str,
        count: Option<usize>,
        noack: bool,
    ) -> Result<Vec<Value>> {
        let limit = count.filter(|c| *c > 0).unwrap_or(usize::MAX);
        self.with_groups(key, |st, now| {
            let top = st.top();
            let fresh: Vec<Value>;
            {
                let entries = &st.entries;
                let g = st
                    .groups
                    .iter_mut()
                    .find(|g| g.name == group)
                    .ok_or_else(|| no_group(key, group))?;
                g.touch(consumer, now);
                if start == ">" {
                    fresh = entries
                        .iter()
                        .filter(|e| stored_id(e) > g.last)
                        .take(limit)
                        .cloned()
                        .collect();
                    for e in &fresh {
                        let id = stored_id(e);
                        g.last = id;
                        if !noack {
                            g.add_pending(Pending {
                                id,
                                consumer: consumer.into(),
                                at: now,
                                count: 1,
                            });
                        }
                    }
                    let _ = top;
                    return Ok(fresh);
                }
            }
            let after = parse_id(start)?;
            let mine: Vec<Id> = st
                .group(key, group)?
                .pending
                .iter()
                .filter(|p| p.consumer == consumer && p.id > after)
                .take(limit)
                .map(|p| p.id)
                .collect();
            Ok(mine
                .into_iter()
                .map(|id| {
                    st.entry(id).cloned().unwrap_or_else(|| {
                        Value::Object(vec![
                            ("id".into(), s(id.to_string())),
                            ("fields".into(), Value::Null),
                        ])
                    })
                })
                .collect())
        })
        .await
    }

    /// `XACK`: the number of entries removed from the pending list.
    pub async fn xack(&self, key: &str, group: &str, ids: &[String]) -> Result<usize> {
        let ids = ids
            .iter()
            .map(|i| parse_id(i))
            .collect::<Result<Vec<_>>>()?;
        self.with_groups(key, |st, _| {
            let Some(g) = st.groups.iter_mut().find(|g| g.name == group) else {
                return Ok(0);
            };
            let before = g.pending.len();
            g.pending.retain(|p| !ids.contains(&p.id));
            Ok(before - g.pending.len())
        })
        .await
    }

    /// `XPENDING key group`.
    pub async fn xpending_summary(&self, key: &str, group: &str) -> Result<PendingSummary> {
        self.with_groups(key, |st, _| {
            let g = st.group(key, group)?;
            let mut consumers: Vec<(String, usize)> = vec![];
            for p in &g.pending {
                match consumers.iter_mut().find(|(c, _)| *c == p.consumer) {
                    Some((_, n)) => *n += 1,
                    None => consumers.push((p.consumer.clone(), 1)),
                }
            }
            consumers.sort();
            Ok(PendingSummary {
                count: g.pending.len(),
                range: g
                    .pending
                    .first()
                    .zip(g.pending.last())
                    .map(|(a, b)| (a.id.to_string(), b.id.to_string())),
                consumers,
            })
        })
        .await
    }

    /// `XPENDING key group [IDLE ms] start end count [consumer]`; `start` and
    /// `end` accept `-`, `+` and `(` exclusive bounds.
    #[allow(clippy::too_many_arguments)]
    pub async fn xpending(
        &self,
        key: &str,
        group: &str,
        min_idle: Option<u64>,
        start: &str,
        end: &str,
        count: usize,
        consumer: Option<&str>,
    ) -> Result<Vec<PendingEntry>> {
        let (from, ex_from) = crate::stream::bound(&s(start), false)?;
        let (to, ex_to) = crate::stream::bound(&s(end), true)?;
        self.with_groups(key, |st, now| {
            let g = st.group(key, group)?;
            Ok(g.pending
                .iter()
                .filter(|p| {
                    (p.id > from || (!ex_from && p.id == from))
                        && (p.id < to || (!ex_to && p.id == to))
                })
                .filter(|p| consumer.is_none_or(|c| c == p.consumer))
                .filter(|p| min_idle.is_none_or(|m| now.saturating_sub(p.at) >= m))
                .take(count)
                .map(|p| PendingEntry {
                    id: p.id.to_string(),
                    consumer: p.consumer.clone(),
                    idle: now.saturating_sub(p.at),
                    deliveries: p.count,
                })
                .collect())
        })
        .await
    }

    /// `XCLAIM`: entries (or IDs with `just_id`) now held by `consumer`.
    /// Pending entries whose stream entry was deleted are dropped.
    pub async fn xclaim(
        &self,
        key: &str,
        group: &str,
        consumer: &str,
        min_idle: u64,
        ids: &[String],
        options: &ClaimOptions,
    ) -> Result<Vec<Value>> {
        let ids = ids
            .iter()
            .map(|i| parse_id(i))
            .collect::<Result<Vec<_>>>()?;
        self.with_groups(key, |st, now| {
            let mut out = vec![];
            let found: Vec<(Id, Option<Value>)> =
                ids.iter().map(|id| (*id, st.entry(*id).cloned())).collect();
            let g = st.group(key, group)?;
            g.touch(consumer, now);
            for (id, entry) in found {
                let position = g.pending.iter().position(|p| p.id == id);
                let Some(entry) = entry else {
                    if let Some(i) = position {
                        g.pending.remove(i);
                    }
                    continue;
                };
                let i = match position {
                    Some(i) => i,
                    None if options.force => {
                        g.add_pending(Pending {
                            id,
                            consumer: consumer.into(),
                            at: 0,
                            count: 0,
                        });
                        g.pending.iter().position(|p| p.id == id).unwrap()
                    }
                    None => continue,
                };
                let p = &mut g.pending[i];
                if now.saturating_sub(p.at) < min_idle {
                    continue;
                }
                p.consumer = consumer.into();
                p.at = options
                    .time
                    .or(options.idle.map(|idle| now.saturating_sub(idle)))
                    .unwrap_or(now);
                if let Some(c) = options.retry_count {
                    p.count = c;
                } else if !options.just_id {
                    p.count += 1;
                }
                out.push(if options.just_id {
                    s(id.to_string())
                } else {
                    entry
                });
            }
            Ok(out)
        })
        .await
    }

    /// `XAUTOCLAIM`: (next cursor, claimed entries or IDs, IDs of deleted
    /// entries removed from the pending list). The cursor is `0-0` at the end.
    #[allow(clippy::too_many_arguments)]
    pub async fn xautoclaim(
        &self,
        key: &str,
        group: &str,
        consumer: &str,
        min_idle: u64,
        start: &str,
        count: usize,
        just_id: bool,
    ) -> Result<(String, Vec<Value>, Vec<String>)> {
        let from = if start == "-" { ZERO } else { parse_id(start)? };
        self.with_groups(key, |st, now| {
            let snapshot: Vec<(Id, Option<Value>)> = {
                let g = st.group(key, group)?;
                g.pending
                    .iter()
                    .filter(|p| p.id >= from)
                    .map(|p| p.id)
                    .collect::<Vec<_>>()
            }
            .into_iter()
            .map(|id| (id, st.entry(id).cloned()))
            .collect();
            let g = st.group(key, group)?;
            g.touch(consumer, now);
            let (mut claimed, mut deleted) = (vec![], vec![]);
            let mut next = ZERO;
            for (scanned, (id, entry)) in snapshot.into_iter().enumerate() {
                if claimed.len() >= count || scanned >= count.saturating_mul(10) {
                    next = id;
                    break;
                }
                let i = g.pending.iter().position(|p| p.id == id).unwrap();
                if now.saturating_sub(g.pending[i].at) < min_idle {
                    continue;
                }
                let Some(entry) = entry else {
                    g.pending.remove(i);
                    deleted.push(id.to_string());
                    continue;
                };
                let p = &mut g.pending[i];
                p.consumer = consumer.into();
                p.at = now;
                if !just_id {
                    p.count += 1;
                }
                claimed.push(if just_id { s(id.to_string()) } else { entry });
            }
            Ok((next.to_string(), claimed, deleted))
        })
        .await
    }

    /// `XINFO GROUPS`.
    pub async fn xinfo_groups(&self, key: &str) -> Result<Vec<GroupInfo>> {
        self.with_groups(key, |st, _| {
            if !st.stream_exists && st.groups.is_empty() {
                return Err(CoreError::Type("ERR no such key".into()));
            }
            Ok(st
                .groups
                .iter()
                .map(|g| GroupInfo {
                    name: g.name.clone(),
                    consumers: g.consumers.len(),
                    pending: g.pending.len(),
                    last_delivered: g.last.to_string(),
                    lag: st.entries.iter().filter(|e| stored_id(e) > g.last).count(),
                })
                .collect())
        })
        .await
    }

    /// Drop the groups of a deleted stream; the caller holds the stream lock.
    pub(crate) async fn drop_stream_groups(&self, key: &str) -> Result<()> {
        self.remove_live_record(&groups_key(key)).await.map(|_| ())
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
    async fn add(db: &Core<ssdb_storage::MemStorage>, id: &str) {
        db.xadd("orders", &Value::Object(vec![("n".into(), s(id))]), &s(id))
            .await
            .unwrap();
    }
    fn ids(v: &[Value]) -> Vec<String> {
        v.iter().map(|e| text(get(e, "id"))).collect()
    }

    #[tokio::test]
    async fn group_lifecycle_read_ack_pending() {
        let db = db().await;
        assert!(db.xgroup_create("orders", "g", "$", false).await.is_err());
        db.xgroup_create("orders", "g", "$", true).await.unwrap();
        assert!(
            db.xgroup_create("orders", "g", "0", false)
                .await
                .unwrap_err()
                .message()
                .starts_with("BUSYGROUP")
        );
        add(&db, "1-0").await;
        add(&db, "2-0").await;
        add(&db, "3-0").await;
        let a = db
            .xreadgroup("orders", "g", "alice", ">", Some(2), false)
            .await
            .unwrap();
        assert_eq!(ids(&a), ["1-0", "2-0"]);
        let b = db
            .xreadgroup("orders", "g", "bob", ">", None, false)
            .await
            .unwrap();
        assert_eq!(ids(&b), ["3-0"]);
        assert!(
            db.xreadgroup("orders", "g", "bob", ">", None, false)
                .await
                .unwrap()
                .is_empty()
        );
        let sum = db.xpending_summary("orders", "g").await.unwrap();
        assert_eq!(sum.count, 3);
        assert_eq!(sum.range, Some(("1-0".into(), "3-0".into())));
        assert_eq!(sum.consumers, vec![("alice".into(), 2), ("bob".into(), 1)]);
        // History: alice re-reads her own pending entries.
        let again = db
            .xreadgroup("orders", "g", "alice", "0", None, false)
            .await
            .unwrap();
        assert_eq!(ids(&again), ["1-0", "2-0"]);
        assert_eq!(
            db.xack("orders", "g", &["1-0".into(), "9-0".into()])
                .await
                .unwrap(),
            1
        );
        let rows = db
            .xpending("orders", "g", None, "-", "+", 10, Some("alice"))
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].id.as_str(), rows[0].deliveries), ("2-0", 1));
        assert!(
            db.xreadgroup("orders", "nope", "x", ">", None, false)
                .await
                .unwrap_err()
                .message()
                .starts_with("NOGROUP")
        );
        // NOACK delivers without pending.
        db.xgroup_create("orders", "audit", "0", false)
            .await
            .unwrap();
        let all = db
            .xreadgroup("orders", "audit", "x", ">", None, true)
            .await
            .unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(
            db.xpending_summary("orders", "audit").await.unwrap().count,
            0
        );
        let info = db.xinfo_groups("orders").await.unwrap();
        assert_eq!(info.len(), 2);
        assert_eq!((info[0].pending, info[0].consumers, info[0].lag), (2, 2, 0));
        assert_eq!(
            db.xgroup_delconsumer("orders", "g", "bob").await.unwrap(),
            1
        );
        assert!(db.xgroup_destroy("orders", "audit").await.unwrap());
        assert!(!db.xgroup_destroy("orders", "audit").await.unwrap());
        // Groups survive trimming the stream to nothing; DEL removes them.
        db.edit_stream("orders", |e| {
            e.clear();
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(db.xinfo_groups("orders").await.unwrap().len(), 1);
        db.del("orders", &Default::default()).await.unwrap();
        assert!(db.xinfo_groups("orders").await.is_err());
    }

    #[tokio::test]
    async fn claim_and_autoclaim_move_idle_entries() {
        let db = db().await;
        db.xgroup_create("orders", "g", "0", true).await.unwrap();
        for id in ["1-0", "2-0", "3-0"] {
            add(&db, id).await;
        }
        db.xreadgroup("orders", "g", "dead", ">", None, false)
            .await
            .unwrap();
        // Not idle long enough.
        assert!(
            db.xclaim(
                "orders",
                "g",
                "live",
                60_000,
                &["1-0".into()],
                &Default::default()
            )
            .await
            .unwrap()
            .is_empty()
        );
        let got = db
            .xclaim(
                "orders",
                "g",
                "live",
                0,
                &["1-0".into()],
                &Default::default(),
            )
            .await
            .unwrap();
        assert_eq!(ids(&got), ["1-0"]);
        let row = &db
            .xpending("orders", "g", None, "1-0", "1-0", 1, None)
            .await
            .unwrap()[0];
        assert_eq!((row.consumer.as_str(), row.deliveries), ("live", 2));
        // A deleted entry is dropped by autoclaim and reported.
        db.edit_stream("orders", |e| {
            e.retain(|x| stored_id(x).ms != 2.);
            Ok(())
        })
        .await
        .unwrap();
        let (next, claimed, deleted) = db
            .xautoclaim("orders", "g", "live", 0, "0-0", 10, true)
            .await
            .unwrap();
        assert_eq!(next, "0-0");
        assert_eq!(claimed, vec![s("1-0"), s("3-0")]);
        assert_eq!(deleted, vec!["2-0".to_string()]);
        // JUSTID leaves the delivery count alone.
        let row = &db
            .xpending("orders", "g", None, "3-0", "3-0", 1, None)
            .await
            .unwrap()[0];
        assert_eq!((row.consumer.as_str(), row.deliveries), ("live", 1));
        // Paging: count 1 returns a cursor at the next pending entry.
        let (next, claimed, _) = db
            .xautoclaim("orders", "g", "other", 0, "-", 1, true)
            .await
            .unwrap();
        assert_eq!((next.as_str(), claimed.len()), ("3-0", 1));
    }
}
