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
const fileC = makeData(1024 * 1024 + 55, 5);
const fileE = makeData(2 * 1024 * 1024 + 321, 21);
const fileF = makeData(1024 * 1024 + 99, 33);
const fileG = makeData(10 * 1024 * 1024 + 999, 47);
const md5C = crypto.createHash("md5").update(fileC).digest("hex");
const md5A = crypto.createHash("md5").update(fileA).digest("hex");
const md5B = crypto.createHash("md5").update(fileB).digest("hex");
const md5E = crypto.createHash("md5").update(fileE).digest("hex");
const md5F = crypto.createHash("md5").update(fileF).digest("hex");
const md5G = crypto.createHash("md5").update(fileG).digest("hex");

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

function serveBytes(req, res, data) {
  if (req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Length": data.length,
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
    });
    res.end();
    return;
  }
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), data.length - 1);
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${data.length}`,
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
    });
    res.end(data.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { "Content-Length": data.length, "Accept-Ranges": "bytes" });
  res.end(data);
}

const G_SWITCH_THRESHOLD = 4 * 1024 * 1024;

function multiSourceHandler(req, res) {
  const url = new URL(req.url, "http://x");
  // The mock relay marks its upstream fetches with x-mock-relay — that
  // header stands in for "the relay's IP range is not blocked" in the real
  // world, where the source cannot tell relay traffic from direct traffic
  // except by origin IP.
  const viaRelay = req.headers["x-mock-relay"] === "1";
  if (url.pathname === "/e.bin") {
    // Host that blocks the direct provider entirely; only the relay gets in.
    if (!viaRelay) { res.writeHead(403); res.end(); return; }
    serveBytes(req, res, fileE);
    return;
  }
  if (url.pathname === "/f.bin") {
    // Both providers work, but direct is slow (250ms) and the relay is not:
    // the probe race must pick the relay.
    if (!viaRelay) {
      setTimeout(() => serveBytes(req, res, fileF), 250);
      return;
    }
    serveBytes(req, res, fileF);
    return;
  }
  if (url.pathname === "/g.bin") {
    // Direct works at first, then starts 403ing range fetches whose start
    // is past the threshold — the job must switch to the relay mid-flight.
    if (!viaRelay && req.method !== "HEAD") {
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-/.exec(range);
        if (m && Number(m[1]) >= G_SWITCH_THRESHOLD) { res.writeHead(403); res.end(); return; }
      }
    }
    serveBytes(req, res, fileG);
    return;
  }
  sourceHandler(req, res);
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
  if (url.pathname === "/c.bin") {
    // Host that 403s HEAD (anti-bot) but serves GET ranges fine — the
    // real-world DriveFetch 403 case. Must NOT kill the job at headSource.
    if (req.method === "HEAD") {
      res.writeHead(403);
      res.end();
      return;
    }
    // No browser User-Agent on the GET either → 403, like a real anti-bot host.
    if (!/Chrome/.test(req.headers["user-agent"] || "")) {
      res.writeHead(403);
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]);
      const end = Math.min(Number(m[2]), fileC.length - 1);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileC.length}`,
        "Content-Length": end - start + 1,
        "Accept-Ranges": "bytes",
      });
      res.end(fileC.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { "Content-Length": fileC.length });
    res.end(fileC);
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

// Mock relay implementing RELAY_SPEC.md (raw mode at /fetch, Apps Script
// JSON/base64 mode at /gas). It fetches upstream with a browser UA plus the
// x-mock-relay marker, and adds a fixed 60ms latency to raw-mode requests so
// provider probe races in the scenarios below are deterministic.
async function relayHandler(req, res) {
  const url = new URL(req.url, "http://x");
  const target = url.searchParams.get("u") || "";
  const range = url.searchParams.get("range") || "";
  const fetchUpstream = async () => {
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      "x-mock-relay": "1",
    };
    if (range) headers.Range = `bytes=${range}`;
    const up = await fetch(target, { headers, redirect: "follow" });
    return { up, bytes: Buffer.from(await up.arrayBuffer()) };
  };
  if (url.pathname === "/gas") {
    if (url.searchParams.get("k") !== "test-key") { res.writeHead(401); res.end("bad key"); return; }
    try {
      const { up, bytes } = await fetchUpstream();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: up.status,
        contentRange: up.headers.get("content-range") || "",
        contentLength: bytes.length,
        contentType: up.headers.get("content-type") || "application/octet-stream",
        finalUrl: up.url,
        acceptRanges: up.headers.get("accept-ranges") || "",
        contentDisposition: up.headers.get("content-disposition") || "",
        bodyBase64: bytes.toString("base64"),
      }));
    } catch (e) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: 0, contentRange: "", contentLength: 0, contentType: "", finalUrl: target, acceptRanges: "", bodyBase64: "", error: String(e.message || e) }));
    }
    return;
  }
  if (url.pathname !== "/fetch") { res.writeHead(404); res.end(); return; }
  if (req.headers["x-relay-key"] !== "test-key") { res.writeHead(401); res.end("bad key"); return; }
  await new Promise((r) => setTimeout(r, 60));
  try {
    const { up, bytes } = await fetchUpstream();
    const h = {
      "X-Source-Status": String(up.status),
      "X-Content-Length": String(bytes.length),
      "X-Content-Type": up.headers.get("content-type") || "application/octet-stream",
      "X-Final-Url": up.url,
    };
    const cr = up.headers.get("content-range");
    if (cr) h["X-Content-Range"] = cr;
    const ar = up.headers.get("accept-ranges");
    if (ar) h["X-Source-Accept-Ranges"] = ar;
    const cd = up.headers.get("content-disposition");
    if (cd) h["X-Content-Disposition"] = cd;
    res.writeHead(200, h);
    res.end(bytes);
  } catch (e) {
    res.writeHead(502, { "X-Source-Status": "0" });
    res.end(String(e.message || e));
  }
}

const driveServer = http.createServer(driveHandler);
const sourceServer = http.createServer(multiSourceHandler);
const relayServer = http.createServer(relayHandler);
await new Promise((r) => driveServer.listen(0, "127.0.0.1", r));
const PORT = driveServer.address().port;
await new Promise((r) => sourceServer.listen(0, "127.0.0.1", r));
const SPORT = sourceServer.address().port;
await new Promise((r) => relayServer.listen(0, "127.0.0.1", r));
const RPORT = relayServer.address().port;

globalThis.__DRIVEFETCH_API_BASE__ = `http://127.0.0.1:${PORT}`;
globalThis.__DRIVEFETCH_TOKEN_URL__ = `http://127.0.0.1:${PORT}/token`;
globalThis.__DRIVEFETCH_RELAYS__ = [
  { name: "mock", base: `http://127.0.0.1:${RPORT}`, key: "test-key", mode: "raw" },
];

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
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/c.bin`);
  assert.equal(job.status, "done", "job C failed: " + job.lastError);
  assert.equal(job.verified, 1, "job C not verified");
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5C);
  console.log(`Scenario D (1MB, HEAD 403 but GET range works): OK — verified md5 ${md5C.slice(0, 12)}…`);
}

{
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/e.bin`);
  assert.equal(job.status, "done", "job E failed: " + job.lastError);
  assert.equal(job.verified, 1, "job E not verified");
  assert.deepEqual(job.provider, { type: "relay", name: "mock" }, "job E should run on the relay provider");
  const stats = Object.fromEntries((job.providerStats || []).map((s) => [s.name, s]));
  assert.equal(stats.direct.ok, false, "job E: direct probe should fail");
  assert.equal(stats.direct.status, 403, "job E: direct probe should see 403");
  assert.equal(stats.mock.ok, true, "job E: relay probe should succeed");
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5E);
  console.log(`Scenario E (direct 403, relay-only source): OK — provider=relay, verified md5 ${md5E.slice(0, 12)}…`);
}

{
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/f.bin`);
  assert.equal(job.status, "done", "job F failed: " + job.lastError);
  assert.equal(job.verified, 1, "job F not verified");
  assert.deepEqual(job.provider, { type: "relay", name: "mock" }, "job F should pick the faster relay provider");
  const stats = Object.fromEntries((job.providerStats || []).map((s) => [s.name, s]));
  assert.equal(stats.direct.ok, true, "job F: direct probe should succeed");
  assert.equal(stats.mock.ok, true, "job F: relay probe should succeed");
  assert.ok(stats.mock.latencyMs < stats.direct.latencyMs, `job F: relay (${stats.mock.latencyMs}ms) should beat direct (${stats.direct.latencyMs}ms)`);
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5F);
  console.log(`Scenario F (both work, relay faster): OK — relay ${stats.mock.latencyMs}ms < direct ${stats.direct.latencyMs}ms, verified md5 ${md5F.slice(0, 12)}…`);
}

{
  const store = makeStore();
  const job = await runJob(store, `http://127.0.0.1:${SPORT}/g.bin`);
  assert.equal(job.status, "done", "job G failed: " + job.lastError);
  assert.equal(job.verified, 1, "job G not verified");
  assert.deepEqual(job.provider, { type: "relay", name: "mock" }, "job G should have switched to the relay mid-job");
  const meta = drive.files.get(job.driveId);
  assert.equal(meta.md5Checksum, md5G);
  assert.equal(Number(meta.size), fileG.length);
  console.log(`Scenario G (direct 403s mid-job, switch to relay): OK — verified md5 ${md5G.slice(0, 12)}…`);
}

{
  const gasProvider = { type: "relay", relay: { name: "gas", base: `http://127.0.0.1:${RPORT}/gas`, key: "test-key", mode: "gas" } };
  const probe = await engine.probeProvider(`http://127.0.0.1:${SPORT}/e.bin`, gasProvider);
  assert.equal(probe.ok, true, "GAS probe failed: " + (probe.error || probe.status));
  assert.equal(probe.size, fileE.length, "GAS probe size mismatch");
  const r = await engine.fetchRangeVia(`http://127.0.0.1:${SPORT}/e.bin`, 10, 109, gasProvider);
  assert.equal(r.ranged, true);
  assert.ok(Buffer.from(r.buf).equals(fileE.subarray(10, 110)), "GAS range bytes mismatch");
  console.log("Scenario H (Apps Script JSON/base64 relay mode): OK — probe + range bytes match");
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
relayServer.close();
console.log("ALL ENGINE TESTS PASSED");
