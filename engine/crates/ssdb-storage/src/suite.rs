//! One test suite for every [`Storage`] implementation. `run_all` gets a factory that makes a
//! fresh, empty store (plus a guard, such as a temp folder, dropped after the test).

use std::ops::Bound;
use std::sync::Arc;

use crate::{AsyncStorage, Batch, Direction, KeyRange, Storage, StorageSnapshot};

/// Keys whose bytewise order differs from UTF-16 order (`EF BF BF` = U+FFFF sorts before
/// `F0 9F 98 80` = U+1F600 in bytes). Listed in bytewise order.
const KEYS: [&[u8]; 8] = [
    b"\x00",
    b"a",
    b"b",
    b"b\x00",
    b"z",
    b"\xEF\xBF\xBF",
    b"\xF0\x9F\x98\x80",
    b"\xFF",
];

fn keys(list: &[&[u8]]) -> Vec<Vec<u8>> {
    list.iter().map(|k| k.to_vec()).collect()
}

fn fill<S: Storage>(s: &S) {
    let mut b = Batch::new();
    for k in KEYS.iter().rev() {
        b.put(*k, [b"v".as_slice(), k].concat());
    }
    s.write(&b, false).unwrap();
}

fn scan_keys<S: Storage>(
    s: &S,
    range: KeyRange,
    direction: Direction,
    limit: Option<usize>,
) -> Vec<Vec<u8>> {
    s.iter(&range, direction, limit, None)
        .unwrap()
        .into_iter()
        .map(|(k, _)| k)
        .collect()
}

/// Runs every test of the suite, each on a fresh store from `make`.
pub(crate) fn run_all<S: Storage, G>(make: impl Fn() -> (S, G)) {
    /// A named test of the suite.
    type Test<S> = (&'static str, fn(&S));
    let tests: [Test<S>; 9] = [
        ("get_and_write", get_and_write),
        ("batch_order", batch_order),
        ("multi_get", multi_get),
        ("snapshot_isolation", snapshot_isolation),
        ("scan_order", scan_order),
        ("scan_ranges", scan_ranges),
        ("scan_paging", scan_paging),
        ("compact_keeps_data", compact_keeps_data),
        ("property_unknown", property_unknown),
    ];
    for (name, test) in tests {
        let (store, guard) = make();
        eprintln!("storage suite: {name}");
        test(&store);
        drop(store);
        drop(guard);
    }
    let (store, guard) = make();
    concurrent_writers(store);
    drop(guard);
}

fn get_and_write<S: Storage>(s: &S) {
    assert_eq!(s.get(b"k").unwrap(), None);
    s.write(Batch::new().put("k", "v1"), false).unwrap();
    assert_eq!(s.get(b"k").unwrap().as_deref(), Some(&b"v1"[..]));
    s.write(Batch::new().put("k", "v2"), true).unwrap();
    assert_eq!(s.get(b"k").unwrap().as_deref(), Some(&b"v2"[..]));
    s.write(Batch::new().put(b"\x00\xFF".to_vec(), Vec::new()), false)
        .unwrap();
    assert_eq!(
        s.get(b"\x00\xFF").unwrap().as_deref(),
        Some(&b""[..]),
        "empty value kept"
    );
    s.write(Batch::new().delete("k").delete("never"), false)
        .unwrap();
    assert_eq!(s.get(b"k").unwrap(), None);
    // An empty batch is fine.
    s.write(&Batch::new(), true).unwrap();
}

fn batch_order<S: Storage>(s: &S) {
    s.write(Batch::new().put("old", "x"), false).unwrap();
    let mut b = Batch::new();
    b.put("c", "first")
        .put("c", "second")
        .delete("old")
        .put("gone", "y")
        .delete("gone");
    assert_eq!(b.len(), 5);
    s.write(&b, false).unwrap();
    assert_eq!(s.get(b"c").unwrap().as_deref(), Some(&b"second"[..]));
    assert_eq!(s.get(b"old").unwrap(), None);
    assert_eq!(s.get(b"gone").unwrap(), None);
}

fn multi_get<S: Storage>(s: &S) {
    fill(s);
    let got = s.multi_get(&[b"z", b"missing", b"a", b"a"]).unwrap();
    assert_eq!(
        got,
        vec![
            Some(b"vz".to_vec()),
            None,
            Some(b"va".to_vec()),
            Some(b"va".to_vec())
        ]
    );
    assert_eq!(s.multi_get(&[]).unwrap(), Vec::<Option<Vec<u8>>>::new());
}

fn snapshot_isolation<S: Storage>(s: &S) {
    fill(s);
    let snap = s.snapshot();
    let copy = snap.clone();
    s.write(
        Batch::new().put("a", "changed").put("new", "1").delete("z"),
        false,
    )
    .unwrap();
    for view in [&snap, &copy] {
        assert_eq!(view.get(b"a").unwrap().as_deref(), Some(&b"va"[..]));
        assert_eq!(view.get(b"new").unwrap(), None);
        assert_eq!(view.get(b"z").unwrap().as_deref(), Some(&b"vz"[..]));
        assert_eq!(
            view.multi_get(&[b"a", b"new"]).unwrap(),
            vec![Some(b"va".to_vec()), None]
        );
    }
    let old: Vec<_> = s
        .iter(&KeyRange::all(), Direction::Forward, None, Some(&snap))
        .unwrap();
    assert_eq!(
        old.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>(),
        keys(&KEYS)
    );
    assert_eq!(s.get(b"a").unwrap().as_deref(), Some(&b"changed"[..]));
    assert!(scan_keys(s, KeyRange::all(), Direction::Forward, None).contains(&b"new".to_vec()));
}

fn scan_order<S: Storage>(s: &S) {
    fill(s);
    assert_eq!(
        scan_keys(s, KeyRange::all(), Direction::Forward, None),
        keys(&KEYS)
    );
    let mut rev = keys(&KEYS);
    rev.reverse();
    assert_eq!(
        scan_keys(s, KeyRange::all(), Direction::Backward, None),
        rev
    );
    let entries = s
        .iter(&KeyRange::all(), Direction::Forward, Some(2), None)
        .unwrap();
    assert_eq!(
        entries,
        vec![
            (b"\x00".to_vec(), b"v\x00".to_vec()),
            (b"a".to_vec(), b"va".to_vec())
        ]
    );
}

fn scan_ranges<S: Storage>(s: &S) {
    fill(s);
    let inc = |k: &[u8]| Bound::Included(k.to_vec());
    let exc = |k: &[u8]| Bound::Excluded(k.to_vec());
    let cases: Vec<(KeyRange, Vec<&[u8]>)> = vec![
        (KeyRange::between(b"a", b"z"), vec![b"a", b"b", b"b\x00"]),
        (KeyRange::prefix(b"b"), vec![b"b", b"b\x00"]),
        (KeyRange::prefix(b"\xEF"), vec![b"\xEF\xBF\xBF"]),
        (KeyRange::prefix(b"\xFF"), vec![b"\xFF"]),
        (
            KeyRange {
                start: exc(b"b"),
                end: inc(b"z"),
            },
            vec![b"b\x00", b"z"],
        ),
        (
            KeyRange {
                start: exc(b"\xEF\xBF\xBF"),
                end: Bound::Unbounded,
            },
            vec![b"\xF0\x9F\x98\x80", b"\xFF"],
        ),
        (
            KeyRange {
                start: Bound::Unbounded,
                end: exc(b"a"),
            },
            vec![b"\x00"],
        ),
        (
            KeyRange {
                start: Bound::Unbounded,
                end: inc(b"a"),
            },
            vec![b"\x00", b"a"],
        ),
        (KeyRange::between(b"c", b"d"), vec![]),
        (
            KeyRange {
                start: inc(b"z"),
                end: exc(b"z"),
            },
            vec![],
        ),
    ];
    for (range, want) in cases {
        let want = keys(&want);
        assert_eq!(
            scan_keys(s, range.clone(), Direction::Forward, None),
            want,
            "forward {range:?}"
        );
        let mut rev = want.clone();
        rev.reverse();
        assert_eq!(
            scan_keys(s, range.clone(), Direction::Backward, None),
            rev,
            "backward {range:?}"
        );
        assert!(want.iter().all(|k| range.contains(k)));
    }
}

fn scan_paging<S: Storage>(s: &S) {
    let mut b = Batch::new();
    for i in 0..25u32 {
        b.put(format!("p:{i:02}"), i.to_string());
    }
    s.write(&b, false).unwrap();
    let snap = s.snapshot();
    // A write after the snapshot must not show up in later pages.
    s.write(Batch::new().put("p:10x", "late"), false).unwrap();
    let mut seen = Vec::new();
    let mut range = KeyRange::prefix(b"p:");
    loop {
        let page = snap.scan(&range, Direction::Forward, Some(10)).unwrap();
        if page.is_empty() {
            break;
        }
        range.start = Bound::Excluded(page.last().unwrap().0.clone());
        seen.extend(page.into_iter().map(|(k, _)| k));
    }
    let want: Vec<Vec<u8>> = (0..25u32)
        .map(|i| format!("p:{i:02}").into_bytes())
        .collect();
    assert_eq!(seen, want);
    // Backward paging with an excluded end.
    let mut seen = Vec::new();
    let mut range = KeyRange::prefix(b"p:");
    loop {
        let page = snap.scan(&range, Direction::Backward, Some(7)).unwrap();
        if page.is_empty() {
            break;
        }
        range.end = Bound::Excluded(page.last().unwrap().0.clone());
        seen.extend(page.into_iter().map(|(k, _)| k));
    }
    let mut rev = want;
    rev.reverse();
    assert_eq!(seen, rev);
}

fn compact_keeps_data<S: Storage>(s: &S) {
    let mut b = Batch::new();
    for i in 0..500u32 {
        b.put(format!("c{i:04}"), vec![b'x'; 200]);
    }
    s.write(&b, false).unwrap();
    let mut d = Batch::new();
    for i in 0..250u32 {
        d.delete(format!("c{i:04}"));
    }
    s.write(&d, false).unwrap();
    s.compact(&KeyRange::all()).unwrap();
    s.compact(&KeyRange::prefix(b"c03")).unwrap();
    assert_eq!(s.get(b"c0100").unwrap(), None);
    assert_eq!(s.get(b"c0300").unwrap().map(|v| v.len()), Some(200));
    assert_eq!(
        scan_keys(s, KeyRange::prefix(b"c"), Direction::Forward, None).len(),
        250
    );
}

fn property_unknown<S: Storage>(s: &S) {
    assert_eq!(s.property("no.such.property"), None);
}

fn concurrent_writers<S: Storage>(s: S) {
    let s = Arc::new(s);
    let threads: Vec<_> = (0..4)
        .map(|t| {
            let s = Arc::clone(&s);
            std::thread::spawn(move || {
                for i in 0..100u32 {
                    let k = format!("t{t}:{i:03}");
                    s.write(Batch::new().put(k.clone(), k.clone()), false)
                        .unwrap();
                    assert_eq!(s.get(k.as_bytes()).unwrap(), Some(k.into_bytes()));
                }
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    assert_eq!(
        scan_keys(&*s, KeyRange::all(), Direction::Forward, None).len(),
        400
    );
}

/// The same operations through [`AsyncStorage`], from concurrent tasks.
pub(crate) async fn run_async<S: Storage>(store: S) {
    let s = AsyncStorage::new(store);
    s.write(Batch::new().put("a", "1").put("b", "2").clone(), true)
        .await
        .unwrap();
    assert_eq!(
        s.get(b"a".to_vec()).await.unwrap().as_deref(),
        Some(&b"1"[..])
    );
    assert_eq!(
        s.multi_get(vec![b"b".to_vec(), b"x".to_vec()])
            .await
            .unwrap(),
        vec![Some(b"2".to_vec()), None]
    );
    let snap = s.snapshot().await.unwrap();
    s.write(Batch::new().put("c", "3").clone(), false)
        .await
        .unwrap();
    let old = s
        .iter(KeyRange::all(), Direction::Forward, None, Some(snap))
        .await
        .unwrap();
    assert_eq!(old.len(), 2, "the snapshot does not see c");
    let now = s
        .iter(KeyRange::all(), Direction::Backward, Some(1), None)
        .await
        .unwrap();
    assert_eq!(now, vec![(b"c".to_vec(), b"3".to_vec())]);
    s.compact(KeyRange::all()).await.unwrap();
    assert_eq!(s.property("no.such.property".into()).await, None);

    let tasks: Vec<_> = (0..8)
        .map(|t| {
            let s = s.clone();
            tokio::spawn(async move {
                for i in 0..50u32 {
                    let k = format!("task{t}:{i}");
                    s.write(Batch::new().put(k.clone(), "v").clone(), false)
                        .await
                        .unwrap();
                    assert!(s.get(k.into_bytes()).await.unwrap().is_some());
                }
            })
        })
        .collect();
    for t in tasks {
        t.await.unwrap();
    }
    let all = s
        .iter(KeyRange::prefix(b"task"), Direction::Forward, None, None)
        .await
        .unwrap();
    assert_eq!(all.len(), 400);
}
