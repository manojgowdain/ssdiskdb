// Backup management: the folder, the schedule, and a bucket on a small S3 stand-in that checks signatures.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { Readable } = require("node:stream");
const { setTimeout: sleep } = require("node:timers/promises");
const { openDb } = require("./helpers.cjs");
const { signRequest, validateObjectStorage } = require("../dist/cjs/core/object-storage.js");

const KEYS = { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" };

/** Just enough S3: PUT, GET, DELETE and ListObjectsV2 in pages of two, refusing requests it cannot verify. */
async function fakeS3(t, { deny } = {}) {
  const objects = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://s3");
      const fail = (status, code) => { res.writeHead(status); res.end(`<Error><Code>${code}</Code></Error>`); };
      requests.push(`${req.method} ${url.pathname}`);
      const headers = { host: req.headers.host, "x-amz-content-sha256": req.headers["x-amz-content-sha256"], "x-amz-date": req.headers["x-amz-date"] };
      const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
      const expected = signRequest({ method: req.method, path: url.pathname, query: url.search.slice(1), headers, payloadHash, region: "eu-west-1", ...KEYS });
      if (req.headers.authorization !== expected) return fail(403, "SignatureDoesNotMatch");
      if (deny?.(req)) return fail(403, "AccessDenied");
      const [, bucket, ...rest] = decodeURIComponent(url.pathname).split("/");
      if (bucket !== "backups") return fail(404, "NoSuchBucket");
      const key = rest.join("/");
      if (req.method === "PUT") { objects.set(key, body); return res.end(); }
      if (req.method === "DELETE") { objects.delete(key); res.writeHead(204); return res.end(); }
      if (key) return objects.has(key) ? res.end(objects.get(key)) : fail(404, "NoSuchKey");
      const prefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort();
      const from = Number(url.searchParams.get("continuation-token") ?? 0);
      const page = all.slice(from, from + 2);
      const more = from + 2 < all.length;
      res.end(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}${
        page.map((name) => `<Contents><Key>${name}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><Size>${objects.get(name).length}</Size></Contents>`).join("")}</ListBucketResult>`);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const storage = { endpoint: `http://127.0.0.1:${server.address().port}`, region: "eu-west-1", bucket: "backups", prefix: "nightly/db", ...KEYS };
  return { objects, requests, storage };
}

test("requests are signed as AWS documents (Signature Version 4 example)", () => {
  const authorization = signRequest({
    method: "GET", path: "/test.txt", query: "", region: "us-east-1",
    headers: {
      host: "examplebucket.s3.amazonaws.com", range: "bytes=0-9",
      "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "x-amz-date": "20130524T000000Z"
    },
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
  });
  assert.match(authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test("storage settings say what is wrong with them", () => {
  const good = { endpoint: "https://s3.eu-west-1.amazonaws.com/", region: "eu-west-1", bucket: "my-bucket", prefix: "/a/b/", ...KEYS };
  assert.deepEqual(validateObjectStorage(good), { ...good, endpoint: "https://s3.eu-west-1.amazonaws.com", prefix: "a/b" });
  assert.throws(() => validateObjectStorage({ ...good, endpoint: "s3.amazonaws.com" }), /must be a URL/);
  assert.throws(() => validateObjectStorage({ ...good, endpoint: "https://s3.amazonaws.com/my-bucket" }), /must not include the bucket/);
  assert.throws(() => validateObjectStorage({ ...good, prefix: "../x" }), /must not contain/);
  assert.throws(() => validateObjectStorage({ ...good, secretAccessKey: "" }), /Secret access key is required/);
});

test("create, delete and restore; a restore first saves what was there", async (t) => {
  const { db, storagePath } = await openDb(t);
  const backups = db.backups();
  assert.equal(backups.directory, path.join(storagePath, "backups"));
  await db.set("a", 1);
  const { name, records } = await backups.create();
  assert.equal(records, 1);
  await db.set("a", 2);
  await db.set("b", 2);
  const restored = await backups.restore(name);
  assert.deepEqual(await db.mget(["a", "b"]), [1, undefined]);
  assert.match(restored.safetyBackup, /^before-restore-/);
  await backups.restore(restored.safetyBackup);
  assert.deepEqual(await db.mget(["a", "b"]), [2, 2], "the safety copy undoes the restore");
  await backups.remove(name, "local");
  assert.ok(!(await backups.overview()).backups.some((backup) => backup.name === name));
  for (const bad of ["../config.ssdbak", "a/b.ssdbak", "x.txt", ".hidden.ssdbak", undefined]) {
    await assert.rejects(backups.remove(bad, "local"), /backup name/);
  }
});

test("an encrypted backup needs its passphrase before anything is touched", async (t) => {
  const { db } = await openDb(t);
  const backups = db.backups();
  await db.set("a", 1);
  await assert.rejects(backups.create({ passphrase: "short" }), /8 characters/);
  const { name } = await backups.create({ passphrase: "correct horse" });
  await db.set("a", 2);
  await assert.rejects(backups.restore(name), /Enter its passphrase/);
  await assert.rejects(backups.restore(name, { passphrase: "wrong horse" }), /cannot be restored/);
  assert.equal(await db.get("a"), 2);
  assert.equal((await backups.overview()).backups.length, 1, "no safety copy for a refused restore");
  const { safetyBackup } = await backups.restore(name, { passphrase: "correct horse" });
  assert.equal(await db.get("a"), 1);
  await assert.rejects(backups.restore(safetyBackup), /Enter its passphrase/, "the safety copy is encrypted too");
});

test("object storage: connect, upload, list both places, fetch, restore from the bucket, disconnect", async (t) => {
  const { db } = await openDb(t);
  const s3 = await fakeS3(t);
  const backups = db.backups();
  await assert.rejects(backups.connectStorage({ ...s3.storage, secretAccessKey: "nope" }), /secret access key is wrong/);
  await assert.rejects(backups.connectStorage({ ...s3.storage, bucket: "other" }), /does not exist/);
  assert.equal((await backups.overview()).storage, undefined, "settings that do not work are not kept");
  await backups.connectStorage(s3.storage);
  assert.equal(s3.objects.size, 0, "the connection test cleans up");

  const overview = await backups.overview();
  assert.equal(JSON.stringify(overview).includes(KEYS.secretAccessKey), false, "the secret never comes back");
  assert.equal(overview.storage.accessKeyId, KEYS.accessKeyId);
  // Editing without retyping the secret keeps it, but only for the same endpoint and key.
  await backups.connectStorage({ ...s3.storage, secretAccessKey: "" });
  await assert.rejects(backups.connectStorage({ ...s3.storage, endpoint: "http://127.0.0.1:1", secretAccessKey: "" }), /Secret access key is required/);

  await db.set("a", "in the bucket");
  const { name } = await backups.create({ upload: true });
  assert.deepEqual([...s3.objects.keys()], [`nightly/db/${name}`]);
  for (let i = 0; i < 4; i++) s3.objects.set(`nightly/db/auto-${i}.ssdbak`, Buffer.from("x"));
  s3.objects.set("nightly/db/notes.txt", Buffer.from("x"));
  const listed = (await backups.overview()).backups;
  assert.equal(listed.length, 5, "every page is read and other files are ignored");
  assert.deepEqual(listed.find((backup) => backup.name === name).places, ["local", "remote"]);

  await backups.remove(name, "local");
  await db.set("a", "changed");
  await backups.restore(name);
  assert.equal(await db.get("a"), "in the bucket");
  await backups.remove(name, "remote");
  assert.equal(s3.objects.has(`nightly/db/${name}`), false);
  await assert.rejects(backups.fetch(name), /no longer in the bucket/);
  backups.disconnectStorage();
  await assert.rejects(backups.upload(name), /No object storage is connected/);
});

test("keys that cannot delete are refused when connecting", async (t) => {
  const { db } = await openDb(t);
  const s3 = await fakeS3(t, { deny: (req) => req.method === "DELETE" });
  await assert.rejects(db.backups().connectStorage(s3.storage), /not allowed/);
});

test("the schedule backs up, uploads, keeps the newest, and never deletes backups made by hand", async (t) => {
  const { db } = await openDb(t);
  const s3 = await fakeS3(t);
  const backups = db.backups();
  await backups.connectStorage(s3.storage);
  const manual = await backups.create({ upload: true });
  for (const old of ["auto-20200101T000000000Z.ssdbak", "auto-20200102T000000000Z.ssdbak"]) {
    fs.copyFileSync(path.join(backups.directory, manual.name), path.join(backups.directory, old));
    s3.objects.set(`nightly/db/${old}`, Buffer.from("x"));
  }
  assert.throws(() => backups.setSchedule({ enabled: true, intervalMinutes: 1, keep: 2 }), /from 5 to/);
  backups.setSchedule({ enabled: true, intervalMinutes: 60, keep: 2, upload: true });
  backups.start(); // Never ran before, so it is due at once.
  for (let i = 0; i < 100 && !(await backups.overview()).schedule.lastRunAt; i++) await sleep(50);
  await backups.stop();
  const { backups: list, schedule } = await backups.overview();
  assert.equal(schedule.lastError, undefined);
  const scheduled = list.filter((backup) => backup.name.startsWith("auto-"));
  assert.equal(scheduled.length, 2);
  assert.ok(!scheduled.some((backup) => backup.name.startsWith("auto-20200101")));
  assert.ok(scheduled.every((backup) => backup.places.length === 2));
  assert.ok(list.some((backup) => backup.name === manual.name && backup.places.length === 2));
});

test("one task at a time, and an uploaded file must be a whole backup", async (t) => {
  const { db } = await openDb(t);
  const backups = db.backups();
  await db.set("a", 1);
  const first = backups.create();
  await assert.rejects(backups.create(), { name: "BackupBusyError" });
  const { name } = await first;
  const bytes = fs.readFileSync(path.join(backups.directory, name));
  await assert.rejects(backups.receive("damaged.ssdbak", Readable.from([bytes.subarray(0, bytes.length - 10)])), /not a complete/);
  await assert.rejects(backups.receive("noise.ssdbak", Readable.from([Buffer.from("hello")])), /not a complete/);
  await assert.rejects(backups.receive(name, Readable.from([bytes])), /already a backup/);
  await backups.receive("from-laptop.ssdbak", Readable.from([bytes]));
  assert.deepEqual(fs.readdirSync(backups.directory).sort(), ["from-laptop.ssdbak", name].sort(), "no leftovers");
});
