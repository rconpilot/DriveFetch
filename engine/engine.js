const CHUNK = (() => {
  const raw = Number(globalThis.__DRIVEFETCH_CHUNK_BYTES__ || 0);
  if (raw >= 256 * 1024 && raw <= 64 * 1024 * 1024) return Math.floor(raw / (256 * 1024)) * (256 * 1024);
  return 8 * 1024 * 1024;
})();
const API_BASE = globalThis.__DRIVEFETCH_API_BASE__ || "https://www.googleapis.com";
const TOKEN_URL = globalThis.__DRIVEFETCH_TOKEN_URL__ || "https://oauth2.googleapis.com/token";
const ALIGN = 256 * 1024;

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = [];
for (let i = 0; i < 64; i++) {
  MD5_K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
}

function md5Block(h, block, off) {
  const m = new Array(16);
  for (let i = 0; i < 16; i++) {
    const j = off + i * 4;
    m[i] = (block[j] | (block[j + 1] << 8) | (block[j + 2] << 16) | (block[j + 3] << 24)) >>> 0;
  }
  let a = h[0], b = h[1], c = h[2], d = h[3];
  for (let i = 0; i < 64; i++) {
    let f, g;
    if (i < 16) { f = (b & c) | (~b & d); g = i; }
    else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
    else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
    else { f = c ^ (b | ~d); g = (7 * i) % 16; }
    const sum = (a + (f >>> 0) + MD5_K[i] + m[g]) >>> 0;
    const rot = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
    const tmp = d;
    d = c;
    c = b;
    b = (b + rot) >>> 0;
    a = tmp;
  }
  h[0] = (h[0] + a) >>> 0;
  h[1] = (h[1] + b) >>> 0;
  h[2] = (h[2] + c) >>> 0;
  h[3] = (h[3] + d) >>> 0;
}

export class MD5 {
  constructor(state) {
    this.h = state ? state.h.slice() : [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    this.buf = state ? state.buf.slice() : [];
    this.len = state ? state.len : 0;
  }
  update(bytes) {
    this.len += bytes.length;
    let i = 0;
    if (this.buf.length) {
      while (this.buf.length < 64 && i < bytes.length) this.buf.push(bytes[i++]);
      if (this.buf.length === 64) {
        md5Block(this.h, this.buf, 0);
        this.buf = [];
      }
    }
    while (i + 64 <= bytes.length) {
      md5Block(this.h, bytes, i);
      i += 64;
    }
    while (i < bytes.length) this.buf.push(bytes[i++]);
    return this;
  }
  digest() {
    const clone = new MD5(this.serialize());
    const pad = [0x80];
    while ((this.len + pad.length) % 64 !== 56) pad.push(0);
    const bitLen = this.len * 8;
    const lo = bitLen >>> 0;
    const hi = Math.floor(bitLen / 4294967296) >>> 0;
    for (let i = 0; i < 4; i++) pad.push((lo >>> (8 * i)) & 0xff);
    for (let i = 0; i < 4; i++) pad.push((hi >>> (8 * i)) & 0xff);
    clone.update(new Uint8Array(pad));
    let out = "";
    for (const w of clone.h) {
      for (let i = 0; i < 4; i++) {
        out += ((w >>> (8 * i)) & 0xff).toString(16).padStart(2, "0");
      }
    }
    return out;
  }
  serialize() {
    return { h: this.h.slice(), buf: this.buf.slice(), len: this.len };
  }
}

export function parseRangeHeader(value) {
  if (!value) return 0;
  const m = /bytes=0-(\d+)/.exec(value);
  return m ? Number(m[1]) + 1 : 0;
}

export function filenameFrom(url, headers) {
  const disp = headers.get("content-disposition") || "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disp);
  if (star) {
    try { return decodeURIComponent(star[1].replace(/"/g, "")).trim(); } catch { }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disp);
  if (plain) return plain[1].trim();
  try {
    const path = new URL(url).pathname;
    const last = path.split("/").filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
  } catch { }
  return "download";
}

// Source fetches used to go out with no User-Agent at all (Node's undici
// default), which many hosts / Cloudflare treat as a bot and answer 403.
// Send real browser headers, and never let a failed HEAD kill the job:
// plenty of hosts 403/405 HEAD while GET with Range works fine.
export function sourceHeaders(url, extra = {}) {
  let referer = undefined;
  try { const u = new URL(url); referer = u.origin + "/"; } catch { }
  return {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    ...(referer ? { "Referer": referer } : {}),
    ...extra,
  };
}

export async function headSource(url) {
  let res = null;
  let method = "HEAD";
  try {
    res = await fetch(url, { method: "HEAD", headers: sourceHeaders(url), redirect: "follow" });
    if (!res.ok) throw new Error("head responded " + res.status);
  } catch (e) {
    // HEAD failed (403/405/501/network) — fall back to a 1-byte GET range
    // probe instead of aborting the job; only fail if that fails too.
    method = "GET";
    res = await fetch(url, { method: "GET", headers: sourceHeaders(url, { Range: "bytes=0-0" }), redirect: "follow" });
    if (!res.ok && res.status !== 206) throw new Error("source responded " + res.status);
  }
  const finalUrl = res.url || url;
  let size = null;
  let supportsRange = false;
  if (method === "GET" && res.status === 206) {
    supportsRange = true;
    const cr = res.headers.get("content-range") || "";
    const total = /\/(\d+)$/.exec(cr);
    if (total) size = Number(total[1]);
    if (res.body) { try { await res.body.cancel(); } catch { } }
  } else {
    const len = res.headers.get("content-length");
    if (len !== null && len !== "") size = Number(len);
    supportsRange = (res.headers.get("accept-ranges") || "").toLowerCase().includes("bytes");
  }
  return {
    finalUrl,
    size: Number.isFinite(size) ? size : null,
    type: res.headers.get("content-type") || "application/octet-stream",
    filename: filenameFrom(finalUrl, res.headers),
    supportsRange,
  };
}

export async function fetchRange(url, start, end) {
  const res = await fetch(url, { headers: sourceHeaders(url, { Range: `bytes=${start}-${end}` }), redirect: "follow" });
  if (res.status === 200) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return { buf: buf.slice(start, end + 1), ranged: false, total: buf.length };
  }
  if (res.status !== 206) throw sourceError("range fetch responded " + res.status, res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  const cr = res.headers.get("content-range") || "";
  const totalM = /\/(\d+)$/.exec(cr);
  return { buf, ranged: true, total: totalM ? Number(totalM[1]) : null };
}

export async function streamSlice(url, skip, length) {
  const res = await fetch(url, { headers: sourceHeaders(url), redirect: "follow" });
  if (!res.ok) throw sourceError("source responded " + res.status, res.status);
  const reader = res.body.getReader();
  const out = new Uint8Array(length);
  let filled = 0;
  let skipped = 0;
  let eof = false;
  while (filled < length) {
    const { done, value } = await reader.read();
    if (done) { eof = true; break; }
    let v = value;
    if (skipped < skip) {
      const take = Math.min(skip - skipped, v.length);
      skipped += take;
      v = v.slice(take);
    }
    if (v.length) {
      const take = Math.min(length - filled, v.length);
      out.set(v.slice(0, take), filled);
      filled += take;
      if (take < v.length) break;
    }
  }
  try { await reader.cancel(); } catch { }
  return { buf: out.slice(0, filled), eof };
}

// ---------- Multi-provider source fetching (direct + relays) ----------
// Protocol: relay/RELAY_SPEC.md. Relay config comes from
// globalThis.__DRIVEFETCH_RELAYS__ (array, or JSON string) — the Node server
// sets it from the DRIVEFETCH_RELAYS_JSON env var. Read dynamically on every
// call so hosts/tests can (re)configure without re-importing the engine.

export function getRelays() {
  let raw = globalThis.__DRIVEFETCH_RELAYS__;
  if (!raw) return [];
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => r && r.name && r.base);
}

export function allProviders() {
  return [{ type: "direct" }, ...getRelays().map((relay) => ({ type: "relay", relay }))];
}

export function serializeProvider(p) {
  if (!p || p.type === "direct") return { type: "direct" };
  return { type: "relay", name: p.relay ? p.relay.name : p.name };
}

// Resolve a job's stored provider ({type:"direct"} | {type:"relay", name})
// back to a live provider object. A relay whose config has vanished falls
// back to direct; the pump's failover re-probe will pick a working provider.
export function resolveProvider(saved) {
  if (!saved || saved.type !== "relay") return { type: "direct" };
  const relay = getRelays().find((r) => r.name === saved.name);
  return relay ? { type: "relay", relay } : { type: "direct" };
}

function providerName(p) {
  return !p || p.type === "direct" ? "direct" : (p.relay ? p.relay.name : p.name);
}

function sourceError(message, status) {
  const e = new Error(message);
  if (status !== undefined) e.sourceStatus = status;
  return e;
}

// Failures that justify trying another provider mid-job: the source (or the
// relay itself) refused us, or the network path broke. Other errors (bad
// URL, Drive-side failures) are not provider problems.
export function isSwitchableError(e) {
  if (!e) return false;
  if (e.sourceStatus === 403 || e.sourceStatus === 429 || e.sourceStatus === 0) return true;
  const m = String((e && e.message) || e);
  if (/relay/i.test(m)) return true;
  return /\b(403|429)\b/.test(m) || /fetch failed|network|socket|ECONN|ETIMEDOUT|terminated/i.test(m);
}

function headerGetter(map) {
  return {
    get: (n) => {
      const v = map[String(n).toLowerCase()];
      return v === undefined ? null : v;
    },
  };
}

function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// One request through a relay. Returns {status, headers, finalUrl, bytes}
// where status/headers describe the SOURCE response (see RELAY_SPEC.md).
async function relayRequest(url, relay, rangeStr) {
  const params = new URLSearchParams();
  params.set("u", url);
  if (rangeStr) params.set("range", rangeStr);
  let endpoint;
  const fetchOpts = { redirect: "follow" };
  if (relay.mode === "gas") {
    params.set("format", "json");
    if (relay.key) params.set("k", relay.key); // Apps Script cannot read headers
    endpoint = relay.base + (relay.base.includes("?") ? "&" : "?") + params.toString();
  } else {
    const base = String(relay.base).replace(/\/+$/, "");
    endpoint = (base.endsWith("/fetch") ? base : base + "/fetch") + "?" + params.toString();
    fetchOpts.headers = { "X-Relay-Key": relay.key || "" };
  }
  let res;
  try {
    res = await fetch(endpoint, fetchOpts);
  } catch (e) {
    throw sourceError("relay " + relay.name + " network error: " + String((e && e.message) || e), 0);
  }
  if (relay.mode === "gas") {
    if (!res.ok) throw sourceError("relay responded " + res.status, res.status);
    const data = await res.json();
    if (data && data.error && !data.bodyBase64) throw sourceError("relay error: " + data.error, Number(data.status) || 0);
    const bytes = base64ToBytes(data.bodyBase64 || "");
    const map = { "content-length": String(data.contentLength != null ? data.contentLength : bytes.length) };
    if (data.contentRange) map["content-range"] = data.contentRange;
    if (data.contentType) map["content-type"] = data.contentType;
    if (data.acceptRanges) map["accept-ranges"] = data.acceptRanges;
    if (data.contentDisposition) map["content-disposition"] = data.contentDisposition;
    return { status: Number(data.status) || 0, headers: headerGetter(map), finalUrl: data.finalUrl || url, bytes };
  }
  const srcStatus = res.headers.get("x-source-status");
  if (srcStatus === null) {
    // Relay-level failure (auth, bad request, crash): no source verdict.
    throw sourceError("relay responded " + res.status, res.status);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const map = { "content-length": String(bytes.length) };
  const pick = (wire, name) => {
    const v = res.headers.get(wire);
    if (v !== null) map[name] = v;
  };
  pick("x-content-range", "content-range");
  pick("x-content-length", "content-length");
  pick("x-content-type", "content-type");
  pick("x-source-accept-ranges", "accept-ranges");
  pick("x-content-disposition", "content-disposition");
  return { status: Number(srcStatus), headers: headerGetter(map), finalUrl: res.headers.get("x-final-url") || url, bytes };
}

export async function probeProvider(url, provider) {
  const p = provider || { type: "direct" };
  const t0 = Date.now();
  const done = (extra) => Object.assign({ provider: serializeProvider(p) }, extra, { latencyMs: Date.now() - t0 });
  try {
    let status, headers, finalUrl;
    if (p.type === "relay") {
      const r = await relayRequest(url, p.relay || getRelays().find((x) => x.name === p.name), "0-0");
      status = r.status;
      headers = r.headers;
      finalUrl = r.finalUrl;
    } else {
      const res = await fetch(url, { method: "GET", headers: sourceHeaders(url, { Range: "bytes=0-0" }), redirect: "follow" });
      status = res.status;
      headers = res.headers;
      finalUrl = res.url || url;
      if (res.body) { try { await res.body.cancel(); } catch { } }
    }
    if (status !== 200 && status !== 206) return done({ ok: false, status });
    let size = null;
    let supportsRange = false;
    if (status === 206) {
      supportsRange = true;
      const cr = headers.get("content-range") || "";
      const total = /\/(\d+)$/.exec(cr);
      if (total) size = Number(total[1]);
    } else {
      const len = headers.get("content-length");
      if (len !== null && len !== "") size = Number(len);
      supportsRange = (headers.get("accept-ranges") || "").toLowerCase().includes("bytes");
    }
    let filename = filenameFrom(finalUrl, headers);
    let type = headers.get("content-type") || "application/octet-stream";
    if (p.type === "direct" && !headers.get("content-disposition")) {
      // Enrich from HEAD when the host allows it: some hosts only put the
      // real filename / length on HEAD or full responses. Failure is fine
      // (anti-bot hosts 403 HEAD — the GET probe already succeeded).
      try {
        const h = await fetch(url, { method: "HEAD", headers: sourceHeaders(url), redirect: "follow" });
        if (h.ok) {
          filename = filenameFrom(h.url || finalUrl, h.headers);
          type = h.headers.get("content-type") || type;
          if (size === null) {
            const l = h.headers.get("content-length");
            if (l) size = Number(l);
          }
        }
        if (h.body) { try { await h.body.cancel(); } catch { } }
      } catch { }
    }
    return done({
      ok: true,
      status,
      size: Number.isFinite(size) ? size : null,
      supportsRange,
      type,
      filename,
      finalUrl,
    });
  } catch (e) {
    return done({ ok: false, status: e.sourceStatus || 0, error: String((e && e.message) || e) });
  }
}

// Probe every provider in parallel; pick the fastest success. Returns the
// headSource-shaped info plus {provider, stats} for the job record.
export async function headSourceMulti(url, providers) {
  const list = providers && providers.length ? providers : allProviders();
  const results = await Promise.all(list.map((p) => probeProvider(url, p)));
  const stats = results.map((r, i) => ({
    name: providerName(list[i]),
    type: list[i].type,
    ok: !!r.ok,
    status: r.status || 0,
    latencyMs: r.latencyMs,
  }));
  const successes = results
    .map((r, i) => ({ r, p: list[i] }))
    .filter((x) => x.r.ok)
    .sort((a, b) => a.r.latencyMs - b.r.latencyMs);
  if (!successes.length) {
    const detail = results.map((r, i) => providerName(list[i]) + ":" + (r.status || r.error || "error")).join(", ");
    throw sourceError("all providers failed for source (" + detail + ")", results[0] ? results[0].status : 0);
  }
  const { r, p } = successes[0];
  return {
    finalUrl: r.finalUrl,
    size: r.size,
    type: r.type,
    filename: r.filename,
    supportsRange: r.supportsRange,
    provider: serializeProvider(p),
    providerObject: p,
    stats,
  };
}

export async function fetchRangeVia(url, start, end, provider) {
  const p = provider || { type: "direct" };
  if (p.type !== "relay") return fetchRange(url, start, end);
  const relay = p.relay || getRelays().find((x) => x.name === p.name);
  if (!relay) throw sourceError("relay not configured: " + p.name, 0);
  const r = await relayRequest(url, relay, `${start}-${end}`);
  if (r.status === 200) {
    return { buf: r.bytes.slice(start, end + 1), ranged: false, total: r.bytes.length };
  }
  if (r.status !== 206) throw sourceError("range fetch responded " + r.status, r.status);
  const cr = r.headers.get("content-range") || "";
  const totalM = /\/(\d+)$/.exec(cr);
  return { buf: r.bytes, ranged: true, total: totalM ? Number(totalM[1]) : null };
}

export async function streamSliceVia(url, skip, length, provider) {
  const p = provider || { type: "direct" };
  if (p.type !== "relay") return streamSlice(url, skip, length);
  const relay = p.relay || getRelays().find((x) => x.name === p.name);
  if (!relay) throw sourceError("relay not configured: " + p.name, 0);
  // A relay can seek directly: ask it for exactly the slice we need.
  const r = await relayRequest(url, relay, `${skip}-${skip + length - 1}`);
  if (r.status === 206) {
    const buf = r.bytes.slice(0, length);
    return { buf, eof: r.bytes.length < length };
  }
  if (r.status === 200) {
    const buf = r.bytes.slice(skip, skip + length);
    return { buf, eof: skip + buf.length >= r.bytes.length };
  }
  throw sourceError("source responded " + r.status, r.status);
}

export async function getAccessToken(env, user) {
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: user.refresh_token,
    grant_type: "refresh_token",
  });
  const res = await fetch(TOKEN_URL, { method: "POST", body });
  if (!res.ok) throw new Error("token refresh failed " + res.status);
  const data = await res.json();
  return data.access_token;
}

export async function aboutGet(token) {
  const res = await fetch(API_BASE + "/drive/v3/about?fields=storageQuota,maxUploadSize,user", {
    headers: { Authorization: "Bearer " + token },
  });
  if (!res.ok) throw new Error("about failed " + res.status);
  return res.json();
}

export async function createSession(token, name, type, size) {
  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json; charset=UTF-8",
    "X-Upload-Content-Type": type || "application/octet-stream",
  };
  if (size !== null && size !== undefined) headers["X-Upload-Content-Length"] = String(size);
  const res = await fetch(API_BASE + "/upload/drive/v3/files?uploadType=resumable", {
    method: "POST",
    headers,
    body: JSON.stringify({ name, mimeType: type || "application/octet-stream" }),
  });
  if (!res.ok) throw new Error("session create failed " + res.status);
  const loc = res.headers.get("location");
  if (!loc) throw new Error("session create returned no location");
  return loc;
}

export async function querySession(sessionUri, size) {
  const total = size === null || size === undefined ? "*" : String(size);
  const res = await fetch(sessionUri, {
    method: "PUT",
    headers: { "Content-Range": `bytes */${total}`, "Content-Length": "0" },
  });
  if (res.status === 200 || res.status === 201) {
    return { complete: true, file: await res.json(), committed: size };
  }
  if (res.status === 404) return { expired: true, committed: 0 };
  if (res.status === 308) {
    return { complete: false, committed: parseRangeHeader(res.headers.get("range")) };
  }
  throw new Error("session query failed " + res.status);
}

export async function putChunk(sessionUri, buf, start, total) {
  const end = start + buf.length - 1;
  const totalPart = total === null || total === undefined ? "*" : String(total);
  const res = await fetch(sessionUri, {
    method: "PUT",
    headers: {
      "Content-Range": `bytes ${start}-${end}/${totalPart}`,
      "Content-Length": String(buf.length),
      "Content-Type": "application/octet-stream",
    },
    body: buf,
  });
  if (res.status === 200 || res.status === 201) {
    return { complete: true, file: await res.json(), committed: end + 1 };
  }
  if (res.status === 308) {
    return { complete: false, committed: parseRangeHeader(res.headers.get("range")) };
  }
  if (res.status === 404) return { expired: true, committed: 0 };
  throw new Error("chunk put failed " + res.status);
}

export async function getFileMeta(token, id) {
  const res = await fetch(API_BASE + `/drive/v3/files/${id}?fields=id,name,size,md5Checksum,webViewLink`, {
    headers: { Authorization: "Bearer " + token },
  });
  if (!res.ok) throw new Error("file meta failed " + res.status);
  return res.json();
}

export function freshJob(fields) {
  return Object.assign({
    offset: 0,
    hashedTo: 0,
    md5State: new MD5().serialize(),
    status: "active",
    attempts: 0,
    lastError: "",
    driveId: "",
    webLink: "",
    verified: 0,
  }, fields);
}

export async function createJob(env, store, user, url) {
  const info = await headSourceMulti(url);
  const token = await getAccessToken(env, user);
  const about = await aboutGet(token);
  const quota = about.storageQuota || {};
  const limit = quota.limit ? Number(quota.limit) : null;
  const usage = quota.usage ? Number(quota.usage) : 0;
  const free = limit === null ? null : limit - usage;
  if (info.size !== null && free !== null && info.size > free) {
    const err = new Error("not enough free space in Drive");
    err.code = "NO_SPACE";
    err.details = { size: info.size, free };
    throw err;
  }
  if (info.size !== null && about.maxUploadSize && info.size > Number(about.maxUploadSize)) {
    const err = new Error("file exceeds Drive max upload size");
    err.code = "TOO_BIG";
    err.details = { size: info.size, max: Number(about.maxUploadSize) };
    throw err;
  }
  const sessionUri = await createSession(token, info.filename, info.type, info.size);
  const job = freshJob({
    id: crypto.randomUUID(),
    userId: user.id,
    url: info.finalUrl,
    filename: info.filename,
    size: info.size,
    type: info.type,
    supportsRange: info.supportsRange ? 1 : 0,
    provider: info.provider || { type: "direct" },
    providerStats: info.stats || [],
    sessionUri,
    createdAt: Date.now(),
  });
  await store.putJob(job);
  return job;
}

async function finalize(store, job, fileMeta) {
  job.driveId = fileMeta.id || job.driveId;
  job.webLink = fileMeta.webViewLink || "";
  const driveSize = fileMeta.size !== undefined ? Number(fileMeta.size) : null;
  const ourMd5 = new MD5(job.md5State).digest();
  job.verified = 0;
  if (driveSize !== null && job.size !== null && driveSize !== job.size) {
    job.status = "error";
    job.lastError = "size mismatch after upload";
  } else if (fileMeta.md5Checksum && fileMeta.md5Checksum.toLowerCase() === ourMd5) {
    job.status = "done";
    job.verified = 1;
  } else if (fileMeta.md5Checksum) {
    job.status = "error";
    job.lastError = "md5 mismatch after upload";
  } else {
    job.status = "done";
  }
  await store.putJob(job);
  return job;
}

export async function pumpOnce(env, store, user, job) {
  if (job.status === "done" || job.status === "error") return job;
  const token = await getAccessToken(env, user);
  // Mid-job provider failover: if the job's provider starts refusing the
  // source (403/429/network), re-probe the OTHER providers once, switch the
  // job to a working one (persisted), and retry the fetch. Ranges make this
  // safe — committed bytes are never re-fetched for upload. Max 2 switches
  // per pumpOnce call so a flapping source cannot loop forever.
  let switches = 0;
  const MAX_SWITCHES = 2;
  const reprobeAndSwitch = async () => {
    const cur = serializeProvider(resolveProvider(job.provider));
    const others = allProviders().filter((p) => {
      const s = serializeProvider(p);
      return s.type !== cur.type || s.name !== cur.name;
    });
    if (!others.length) return false;
    const results = await Promise.all(others.map((p) => probeProvider(job.url, p)));
    job.providerStats = results.map((r, i) => ({
      name: providerName(others[i]),
      type: others[i].type,
      ok: !!r.ok,
      status: r.status || 0,
      latencyMs: r.latencyMs,
    }));
    const best = results
      .map((r, i) => ({ r, p: others[i] }))
      .filter((x) => x.r.ok)
      .sort((a, b) => a.r.latencyMs - b.r.latencyMs)[0];
    if (!best) return false;
    job.provider = serializeProvider(best.p);
    job.supportsRange = best.r.supportsRange ? 1 : 0;
    await store.putJob(job);
    return true;
  };
  const viaProvider = async (fn) => {
    for (;;) {
      try {
        return await fn(resolveProvider(job.provider));
      } catch (e) {
        if (!isSwitchableError(e) || switches >= MAX_SWITCHES) throw e;
        if (!(await reprobeAndSwitch())) throw e;
        switches++;
      }
    }
  };
  const getPart = async (cursor, end) => {
    const r = await viaProvider((p) =>
      job.supportsRange
        ? fetchRangeVia(job.url, cursor, end, p)
        : streamSliceVia(job.url, cursor, end - cursor + 1, p)
    );
    return r.buf;
  };
  try {
    let q = await querySession(job.sessionUri, job.size);
    if (q.expired) {
      job.sessionUri = await createSession(token, job.filename, job.type, job.size);
      job.offset = 0;
      job.hashedTo = 0;
      job.md5State = new MD5().serialize();
      await store.putJob(job);
      q = { complete: false, committed: 0 };
    }
    if (q.complete) {
      const meta = q.file && q.file.id ? await getFileMeta(token, q.file.id) : q.file;
      return finalize(store, job, meta || {});
    }
    const committed = q.committed;
    if (committed !== job.offset) job.offset = committed;
    if (committed < job.hashedTo) {
      job.hashedTo = committed;
      job.md5State = new MD5().serialize();
      const rebuilt = await hashPrefix(job, committed, getPart);
      job.md5State = rebuilt;
      job.hashedTo = committed;
    }
    if (committed > job.hashedTo) {
      const st = new MD5(job.md5State);
      let cursor = job.hashedTo;
      while (cursor < committed) {
        const end = Math.min(cursor + CHUNK, committed) - 1;
        const part = await getPart(cursor, end);
        if (!part.length) break;
        st.update(part);
        cursor += part.length;
      }
      job.md5State = st.serialize();
      job.hashedTo = cursor;
    }
    if (job.size !== null && committed >= job.size) {
      const again = await querySession(job.sessionUri, job.size);
      if (again.complete) {
        const meta = again.file && again.file.id ? await getFileMeta(token, again.file.id) : again.file;
        return finalize(store, job, meta || {});
      }
      throw new Error("session not complete at full size");
    }
    const start = committed;
    let want = CHUNK;
    if (job.size !== null) want = Math.min(CHUNK, job.size - start);
    let buf;
    let eof = false;
    let knownTotal = job.size;
    if (job.supportsRange) {
      const r = await viaProvider((p) => fetchRangeVia(job.url, start, start + want - 1, p));
      buf = r.buf;
      if (r.total !== null) knownTotal = r.total;
      if (job.size === null && r.total === null && buf.length < want) eof = true;
      if (job.size === null && r.total !== null && start + buf.length >= r.total) eof = true;
    } else {
      const s = await viaProvider((p) => streamSliceVia(job.url, start, want, p));
      buf = s.buf;
      eof = s.eof;
      if (job.size !== null && start + buf.length >= job.size) eof = true;
    }
    if (!buf.length) throw new Error("source returned empty chunk");
    const isFinal = job.size !== null ? start + buf.length >= job.size : eof;
    const putTotal = isFinal ? (job.size !== null ? job.size : start + buf.length) : null;
    const res = await putChunk(job.sessionUri, buf, start, putTotal);
    if (res.expired) {
      job.sessionUri = await createSession(token, job.filename, job.type, job.size);
      job.offset = 0;
      job.hashedTo = 0;
      job.md5State = new MD5().serialize();
      await store.putJob(job);
      return job;
    }
    const newCommitted = res.complete ? start + buf.length : res.committed;
    if (newCommitted > job.hashedTo) {
      const st = new MD5(job.md5State);
      st.update(buf.slice(job.hashedTo - start, newCommitted - start));
      job.md5State = st.serialize();
      job.hashedTo = newCommitted;
    }
    job.offset = newCommitted;
    if (isFinal && job.size === null) job.size = start + buf.length;
    job.attempts = 0;
    job.lastError = "";
    await store.putJob(job);
    if (res.complete) {
      const meta = res.file && res.file.id ? await getFileMeta(token, res.file.id) : res.file;
      return finalize(store, job, meta || {});
    }
    return job;
  } catch (e) {
    job.attempts = (job.attempts || 0) + 1;
    job.lastError = String(e && e.message ? e.message : e);
    if (job.attempts >= 12) job.status = "error";
    await store.putJob(job);
    return job;
  }
}

async function hashPrefix(job, upto, getPart) {
  const st = new MD5();
  let cursor = 0;
  while (cursor < upto) {
    const end = Math.min(cursor + CHUNK, upto) - 1;
    const part = await getPart(cursor, end);
    if (!part.length) break;
    st.update(part);
    cursor += part.length;
  }
  return st.serialize();
}
