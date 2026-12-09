import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
globalThis.__DRIVEFETCH_CHUNK_BYTES__ = 32 * 1024 * 1024;
// Relay providers (see ../relay/RELAY_SPEC.md): JSON array of
// {name, base, key, mode:"raw"|"gas"} in DRIVEFETCH_RELAYS_JSON; default [].
globalThis.__DRIVEFETCH_RELAYS__ = (() => {
  try {
    const parsed = JSON.parse(process.env.DRIVEFETCH_RELAYS_JSON || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
})();
const { aboutGet, createJob, getAccessToken, pumpOnce } = await import("../engine/engine.js");

const dir = path.dirname(fileURLToPath(import.meta.url));
const dataFile = path.join(dir, "data.json");
const PORT = Number(process.env.PORT || 8080);

const env = {
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || "",
};

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(dataFile, "utf8"));
  } catch {
    return { users: [], jobs: [] };
  }
}

function saveData() {
  fs.writeFileSync(dataFile, JSON.stringify(db, null, 1));
}

const db = loadData();

const store = {
  async putJob(job) {
    const i = db.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) db.jobs[i] = JSON.parse(JSON.stringify(job));
    else db.jobs.push(JSON.parse(JSON.stringify(job)));
    const mine = db.jobs.filter((j) => j.userId === job.userId);
    if (mine.length > 100) {
      const drop = new Set(mine.filter((j) => j.status !== "active").slice(0, mine.length - 100).map((j) => j.id));
      if (drop.size) db.jobs = db.jobs.filter((j) => !drop.has(j.id));
    }
    saveData();
  },
  async getJob(id) {
    const j = db.jobs.find((x) => x.id === id);
    return j ? JSON.parse(JSON.stringify(j)) : null;
  },
};

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function randomKey() {
  return crypto.randomBytes(32).toString("hex");
}

function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

function jobView(job) {
  return {
    id: job.id,
    filename: job.filename,
    size: job.size,
    sent: job.offset,
    percent: job.size ? Math.floor((job.offset / job.size) * 1000) / 10 : null,
    status: job.status,
    verified: !!job.verified,
    webLink: job.webLink || "",
    lastError: job.lastError || "",
    createdAt: job.createdAt,
  };
}

async function authUser(req) {
  const header = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/.exec(header);
  if (!m) return null;
  const hash = sha256Hex(m[1].trim());
  return db.users.find((u) => u.api_key_hash === hash) || null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const a = parts[0], b = parts[1];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && (b === 168 || b === 0)) return true;
    if (a === 198 && (b === 18 || b === 51)) return true;
    if (a === 203 && b === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  const low = ip.toLowerCase();
  if (low === "::1" || low === "::") return true;
  if (low.startsWith("fe8") || low.startsWith("fe9") || low.startsWith("fea") || low.startsWith("feb")) return true;
  if (low.startsWith("fc") || low.startsWith("fd")) return true;
  if (low.startsWith("ff")) return true;
  if (low.startsWith("::ffff:")) return isPrivateIp(low.slice(7));
  return false;
}

async function checkPublicUrl(target) {
  let u;
  try { u = new URL(target); } catch { return "نشانی معتبر نیست."; }
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return "نشانی‌های داخلی مجاز نیستند.";
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { return "نام دامنه‌ی مبدأ پیدا نشد."; }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return "نشانی مبدأ به آی‌پی داخلی اشاره می‌کند و مجاز نیست.";
  return null;
}

function baseUrl(req) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

function authPage(apiKey) {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DriveFetch متصل شد</title>
<style>
body{margin:0;font-family:Tahoma,sans-serif;background:#f7f3ec;color:#2b2118;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{background:#fffdf9;border:1px solid #e5dcc9;border-radius:16px;box-shadow:0 10px 30px rgba(90,60,20,.12);max-width:520px;padding:32px;margin:16px}
h1{margin:0 0 8px;font-size:22px}
p{line-height:1.9;color:#6b5b45}
.key{font-family:monospace;direction:ltr;text-align:left;background:#f3ecdd;border:1px dashed #c9b98f;border-radius:10px;padding:12px;word-break:break-all;font-size:13px}
.warn{color:#b3402a;font-size:13px}
</style>
</head>
<body>
<div class="card">
<h1>درایو شما وصل شد ☁️</h1>
<p>این کلید شخصی را کپی کنید و در تنظیمات اکستنشن DriveFetch وارد کنید. با همین کلید، اکستنشن فایل‌ها را مستقیم در درایو خودتان ذخیره می‌کند.</p>
<div class="key">${apiKey}</div>
<p class="warn">این کلید را مثل رمز عبور نگه دارید و با کسی به اشتراک نگذارید.</p>
</div>
</body>
</html>`;
}

async function handleAuthStart(req, res) {
  const redirectUri = baseUrl(req) + "/auth/callback";
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file openid email",
    access_type: "offline",
    prompt: "consent",
  });
  res.writeHead(302, { Location: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() });
  res.end();
}

async function handleAuthCallback(req, res, url) {
  const code = url.searchParams.get("code");
  if (!code) { res.writeHead(400); res.end("missing code"); return; }
  const redirectUri = baseUrl(req) + "/auth/callback";
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) { res.writeHead(502); res.end("token exchange failed"); return; }
  const tokens = await tokenRes.json();
  if (!tokens.refresh_token) { res.writeHead(502); res.end("no refresh token returned; revoke previous access and retry"); return; }
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + tokens.access_token },
  });
  const info = infoRes.ok ? await infoRes.json() : {};
  const apiKey = randomKey();
  const user = {
    id: info.sub || crypto.randomUUID(),
    email: info.email || "",
    refresh_token: tokens.refresh_token,
    api_key_hash: sha256Hex(apiKey),
    created_at: Date.now(),
  };
  const i = db.users.findIndex((u) => u.id === user.id);
  if (i >= 0) db.users[i] = user; else db.users.push(user);
  saveData();
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(authPage(apiKey));
}

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("DriveFetch backend is running.");
      return;
    }
    if (p === "/auth/start") return handleAuthStart(req, res);
    if (p === "/auth/callback") return handleAuthCallback(req, res, url);
    if (p === "/me" && req.method === "GET") {
      const user = await authUser(req);
      if (!user) return json(res, { error: "unauthorized" }, 401);
      const token = await getAccessToken(env, user);
      const about = await aboutGet(token);
      const quota = about.storageQuota || {};
      const limit = quota.limit ? Number(quota.limit) : null;
      const usage = quota.usage ? Number(quota.usage) : 0;
      return json(res, {
        email: user.email,
        quota: { limit, usage, free: limit === null ? null : limit - usage },
        maxUploadSize: about.maxUploadSize ? Number(about.maxUploadSize) : null,
      });
    }
    if (p === "/jobs" && req.method === "POST") {
      const user = await authUser(req);
      if (!user) return json(res, { error: "unauthorized" }, 401);
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return json(res, { error: "invalid json" }, 400); }
      const target = String(body.url || "").trim();
      if (!/^https?:\/\//i.test(target)) return json(res, { error: "invalid url" }, 400);
      const guardError = await checkPublicUrl(target);
      if (guardError) return json(res, { error: guardError }, 400);
      const userActive = db.jobs.filter((j) => j.userId === user.id && j.status === "active").length;
      if (userActive >= 3) return json(res, { error: "هم‌زمان سه انتقال فعال دارید؛ صبر کنید یکی تمام شود." }, 429);
      const globalActive = db.jobs.filter((j) => j.status === "active").length;
      if (globalActive >= 12) return json(res, { error: "سرور شلوغ است؛ چند دقیقه‌ی دیگر امتحان کنید." }, 429);
      try {
        const job = await createJob(env, store, user, target);
        await pumpOnce(env, store, user, job);
        const fresh = await store.getJob(job.id);
        return json(res, { job: jobView(fresh || job) }, 201);
      } catch (e) {
        if (e.code === "NO_SPACE") return json(res, { error: "no_space", details: e.details }, 409);
        if (e.code === "TOO_BIG") return json(res, { error: "too_big", details: e.details }, 409);
        const msg = String(e.message || e);
        if (msg.includes("fetch failed")) return json(res, { error: "سایت مبدأ به سرور جواب نداد؛ احتمالاً آی‌پی دیتاسنتر سرور را بلاک کرده است. از یک منبع دیگر امتحان کنید." }, 502);
        return json(res, { error: msg }, 502);
      }
    }
    if (p === "/jobs" && req.method === "GET") {
      const user = await authUser(req);
      if (!user) return json(res, { error: "unauthorized" }, 401);
      const jobs = db.jobs.filter((j) => j.userId === user.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
      return json(res, { jobs: jobs.map(jobView) });
    }
    const pumpMatch = /^\/jobs\/([0-9a-f-]+)\/pump$/.exec(p);
    if (pumpMatch && req.method === "POST") {
      const user = await authUser(req);
      if (!user) return json(res, { error: "unauthorized" }, 401);
      const job = await store.getJob(pumpMatch[1]);
      if (!job || job.userId !== user.id) return json(res, { error: "not found" }, 404);
      const updated = await pumpOnce(env, store, user, job);
      return json(res, { job: jobView(updated) });
    }
    return json(res, { error: "not found" }, 404);
  } catch (e) {
    return json(res, { error: String(e && e.message ? e.message : e) }, 500);
  }
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  route(req, res);
});
server.listen(PORT, () => {
  console.log("DriveFetch server listening on port " + PORT);
});

setInterval(async () => {
  const active = db.jobs.filter((j) => j.status === "active").slice(0, 5);
  for (const job of active) {
    const user = db.users.find((u) => u.id === job.userId);
    if (!user) continue;
    let fresh = await store.getJob(job.id);
    for (let i = 0; i < 40 && fresh && fresh.status === "active"; i++) {
      fresh = await pumpOnce(env, store, user, fresh);
    }
  }
}, 30000);
