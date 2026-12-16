# Corpus

Database folders written by Node 0.5, and their raw dumps. The Rust engine
must read every folder here and produce the same dump **byte for byte**;
then Node 0.5 must reopen a folder the Rust engine has written (the
rollback guarantee). See section G.5 ("Compatibility gate") of the plan.

| File | What |
|---|---|
| `make-corpus.cjs` | Writes a corpus folder with the working-copy engine (`sdk/dist`). |
| `dump-corpus.cjs` | Prints every LevelDB record as `key-hex<TAB>value-hex`, sorted. Copies the folder first, so it never changes the corpus. |
| `v0.5-basic/`, `v0.5-basic.dump` | Strings (every JSON type), hashes, sorted sets, TTL keys (expiring 2100-01-01), and two server namespaces (`app-a`, `::1`). Compacted into a snappy `.ldb` table. |

```sh
cd sdk && npm run build && cd ..
node conformance/corpus/make-corpus.cjs basic --force
node conformance/corpus/dump-corpus.cjs conformance/corpus/v0.5-basic > conformance/corpus/v0.5-basic.dump
```

The committed folders and dumps are the reference. A rebuild is not
byte-identical (format markers hold the time they were written), so rebuild
only on purpose and commit each folder together with its new dump.

Never open a corpus folder in place with the engine: the TTL sweep and the
format upgrades write to it. Copy it first, as `dump-corpus.cjs` does.
