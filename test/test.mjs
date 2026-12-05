import http from "node:http";
import crypto from "node:crypto";
import assert from "node:assert";

function makeData(size, seed) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = (i * 31 + seed * 17 + ((i >> 8) & 0xff)) % 251;
  return buf;
}

const fileA = makeData(20 * 1024 * 1024 + 12345, 3);
const fileB = makeData(3 * 1024 * 1024 + 777, 9);
const md5A = crypto.createHash("md5").update(fileA).digest("hex");
const md5B = crypto.createHash("md5").update(fileB).digest("hex");

let quotaFree = null;

const drive = {
  sessions: new Map(),
  files: new Map(),
  nextId: 1,
  dataChunksSeen: 0,
  chaosArmed: true,
};

function driveHandler(req, res) {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/token") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ access_token: "test-token" }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/drive/v3/about") {
    const limit = quotaFree === null ? 10 * 1024 * 1024 * 1024 : quotaFree;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      storageQuota: { limit: String(limit + 1000), usage: "1000" },
      maxUploadSize: "5497558138880",
      user: { emailAddress: "test@example.com" },
    }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/upload/drive/v3/files") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const meta = JSON.parse(body || "{}");
      const id = "sess" + drive.nextId++;
      const declared = req.headers["x-upload-content-length"];
      drive.sessions.set(id, {
        id,
        name: meta.name || "file",
        declaredSize: declared ? Number(declared) : null,
        chunks: [],
        committed: 0,
        complete: false,
        fileId: null,
      });
      res.writeHead(200, { Location: `http://127.0.0.1:${PORT}/session/${id}` });
      res.end();
    });
    return;
  }
  const sessMatch = /^\/session\/(\w+)$/.exec(url.pathname);
  if (req.method === "PUT" && sessMatch) {
    const sess = drive.sessions.get(sessMatch[1]);
    if (!sess) { res.writeHead(404); res.end(); return; }
    const range = req.headers["content-range"] || "";
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      if (range.startsWith("bytes */")) {
        if (sess.complete) {
          const f = drive.files.get(sess.fileId);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(f));
        } else {
          const headers = {};
          if (sess.committed > 0) headers.Range = `bytes=0-${sess.committed - 1}`;
          res.writeHead(308, headers);
          res.end();
        }
        return;
      }
      const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(range);
      if (!m) { res.writeHead(400); res.end("bad range"); return; }
      const start = Number(m[1]);
      const total = m[3] === "*" ? null : Number(m[3]);
      if (start !== sess.committed) {
        const headers = {};
        if (sess.committed > 0) headers.Range = `bytes=0-${sess.committed - 1}`;
        res.writeHead(308, headers);
        res.end();
        return;
      }
      sess.chunks.push(body);
      sess.committed += body.length;
      drive.dataChunksSeen += 1;
      const finish = () => {
        if (total !== null && sess.committed >= total) {
          const assembled = Buffer.concat(sess.chunks);
          const fileId = "file" + drive.nextId++;
          const meta = {
            id: fileId,
            name: sess.name,
            size: String(assembled.length),
            md5Checksum: crypto.createHash("md5").update(assembled).digest("hex"),
            webViewLink: "https://drive.example/" + fileId,
          };
          drive.files.set(fileId, meta);
          sess.complete = true;
          sess.fileId = fileId;
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(meta));
        } else {
          res.writeHead(308, { Range: `bytes=0-${sess.committed - 1}` });
          res.end();
        }
      };
      if (drive.chaosArmed && drive.dataChunksSeen === 2) {
        drive.chaosArmed = false;
        req.socket.destroy();
        return;
      }
      finish();
    });
    return;
  }
  const fileMatch = /^\/drive\/v3\/files\/(\w+)$/.exec(url.pathname);
  if (req.method === "GET" && fileMatch) {
    const f = drive.files.get(fileMatch[1]);
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(f));
    return;
  }
  res.writeHead(404);
  res.end();
}

function sourceHandler(req, res) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/a.bin") {
    if (req.method === "HEAD") {
      res.writeHead(200, {
        "Content-Length": fileA.length,
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        "Content-Disposition": 'attachment; filename="big-a.bin"',
      });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]);
      const end = Math.min(Number(m[2]), fileA.length - 1);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileA.length}`,
        "Content-Length": end - start + 1,
        "Accept-Ranges": "bytes",
      });
      res.end(fileA.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { "Content-Length": fileA.length });
    res.end(fileA);
    return;
  }
  if (url.pathname === "/b.bin") {
    if (req.method === "HEAD") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.write(fileB.subarray(0, 1000000));
    setTimeout(() => {
      res.write(fileB.subarray(1000000, 2000000));
      setTimeout(() => res.end(fileB.subarray(2000000)), 10);
    }, 10);
    return;
  }
  res.writeHead(404);
  res.end();
}

const driveServer = http.createServer(driveHandler);
const sourceServer = http.createServer(sourceHandler);
await new Promise((r) => driveServer.listen(0, "127.0.0.1", r));
const PORT = driveServer.address().port;
await new Promise((r) => sourceServer.listen(0, "127.0.0.1", r));
const SPORT = sourceServer.address().port;

globalThis.__DRIVEFETCH_API_BASE__ = `http://127.0.0.1:${PORT}`;
globalThis.__DRIVEFETCH_TOKEN_URL__ = `http://127.0.0.1:${PORT}/token`;

const engine = await import("../engine/engine.js");

{
  const { MD5 } = engine;
  for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 100000]) {
    const data = makeData(size, size % 7 + 1);
    const expected = crypto.createHash("md5").update(data).digest("hex");
    const h = new MD5();
    let i = 0;
    while (i < data.length) {
      const n = Math.min(data.length - i, (i % 97) + 1);
      h.update(data.subarray(i, i + n));
      i += n;
      if (i % 3 === 0) {
        const restored = new MD5(h.serialize());
        assert.equal(restored.digest(), crypto.createHash("md5").update(data.subarray(0, i)).digest("hex"));
      }
    }
    assert.equal(h.digest(), expected, "md5 mismatch at size " + size);
  }
  console.log("MD5 serializable: OK");
}

function makeStore() {
  const jobs = new Map();
  return {
    jobs,
    async putJob(job) { jobs.set(job.id, JSON.parse(JSON.stringify(job))); },
    async getJob(id) { const j = jobs.get(id); return j ? JSON.parse(JSON.stringify(j)) : null; },
  };
}

const env = { GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" };
const user = { id: "u1", email: "test@example.com", refresh_token: "r1" };

async function runJob(store, url) {
  const job = await engine.createJob(env, store, user, url);
  let current = job;
  for (let i = 0; i < 40 && current.status === "active"; i++) {
    current = await engine.pumpOnce(env, store, user, await store.getJob(job.id));
  }
  return current;
}

{
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/a.bin`);
  assert.equal(job.status, "done", "job A failed: " + job.lastError);
  assert.equal(job.verified, 1, "job A not verified");
  assert.equal(job.size, fileA.length);
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5A);
  console.log(`Scenario A (20MB, range, lost-response chaos): OK — verified md5 ${md5A.slice(0, 12)}…`);
}

{
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/b.bin`);
  assert.equal(job.status, "done", "job B failed: " + job.lastError);
  assert.equal(job.verified, 1, "job B not verified");
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5B);
  assert.equal(Number(meta.size), fileB.length);
  console.log(`Scenario B (3MB, unknown size, no range, chunked): OK — verified md5 ${md5B.slice(0, 12)}…`);
}

{
  quotaFree = 1024;
  const store = makeStore();
  let threw = null;
  try {
    await engine.createJob(env, store, user, `http://127.0.0.1:${SPORT}/a.bin`);
  } catch (e) {
    threw = e;
  }
  assert.ok(threw && threw.code === "NO_SPACE", "expected NO_SPACE, got " + (threw && threw.code));
  quotaFree = null;
  console.log("Scenario C (quota pre-check): OK — NO_SPACE raised before any download");
}

driveServer.close();
sourceServer.close();
console.log("ALL ENGINE TESTS PASSED");
