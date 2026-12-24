# Changelog

## 1.0.0-rc.1

First release: every data operation the server offers to remote clients, over gRPC (the default) or HTTP.

- Job queues, event topics, locks and leader election: `Client::queue` (`add`, `process`, ...), `Client::topic`
  (`publish`, `replay`, `group(name).consume`), `Client::lock`, `Client::with_lock` and `Client::elect_leader`.
  `Client::publish` and `Client::request`. The `tokio` dependency now uses its `rt` and `sync` features.
