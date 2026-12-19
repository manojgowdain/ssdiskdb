# Phase 16: Backups 2.0 (1.2+, 8 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).
> Design: [all-in-one, cluster, backups](../../docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md)
> section 4. Builds on the backups already in 1.0 (steps 5.34–5.39: schedule,
> retention by count, encryption, S3/R2).

16.1–16.5 need nothing from Phase 15. 16.6–16.8 need the operation log (15.1).

- [ ] **16.1 Destinations.** Presets for S3, Cloudflare R2, Backblaze B2,
  Wasabi, MinIO, GCS (S3 interop); several destinations; test connection.
  **Check:** one scheduled backup lands in MinIO and a second bucket.
- [ ] **16.2 Retention by age.** Hourly, daily, weekly, monthly counts.
  **Check:** a simulated year of backups keeps exactly the expected files.
- [ ] **16.3 Encrypted by default.** Remote uploads encrypted with a key
  file (with 13.3); the key never goes to the bucket.
  **Check:** a bucket file cannot be restored without the key file.
- [ ] **16.4 Verify, drill, alert.** Read back after upload, scheduled
  restore drill into a temporary folder, webhook alerts, last-success
  metric.
  **Check:** a corrupted upload and a wrong secret both raise an alert.
- [ ] **16.5 Large data.** Streaming multipart upload without a temporary
  file, resume, bandwidth limit.
  **Check:** a 20 GB backup uploads with flat memory and survives a
  dropped connection.
- [ ] **16.6 Log shipping.** Operation-log segments uploaded every few
  seconds.
  **Check:** after killing the server, the bucket holds every write
  acknowledged more than one interval ago.
- [ ] **16.7 Point-in-time restore.** `restore --from <bucket> --at <time>`.
  **Check:** restoring to a time gives the same dump as a snapshot taken
  at that time.
- [ ] **16.8 Cluster-aware backups.** One uploader, preferably a follower;
  a restore bootstraps a new cluster.
  **Check:** backups continue across a leader failover; a 3-node cluster
  starts from a bucket.
