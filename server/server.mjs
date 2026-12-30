import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";

globalThis.__DRIVEFETCH_CHUNK_BYTES__ = 32 * 1024 * 1024;
globalThis.__DRIVEFETCH_MAX_BYTES__ = Number(process.env.DRIVEFETCH_MAX_FILE_BYTES || 10 * 1024 * 1024 * 1024);
globalThis.__DRIVEFETCH_RELAYS__ = (() => {
  try {
    const parsed = JSON.parse(process.env.DRIVEFETCH_RELAYS_JSON || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
})();

const dir = path.dirname(fileURLToPath(import.meta.url));
const dataFile = path.join(dir, "data.json");
const PORT = Number(process.env.PORT || 8080);
const MAX_ACTIVE_PER_USER = 3;
const MAX_ACTIVE_GLOBAL = 12;
const MAX_JOBS_PER_USER_DAY = Number(process.env.DRIVEFETCH_MAX_JOBS_PER_DAY || 50);
const PAIR_TTL_MS = 10 * 60 * 1000;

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

const db = loadData();
let saveTimer = null;

function saveData() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = dataFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, dataFile);
  }, 250);
}

function saveDataNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const tmp = dataFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, dataFile);
}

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

function json(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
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

function authUser(req) {
  const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization || "");
  if (!m) return null;
  const hash = sha256Hex(m[1].trim());
  return db.users.find((u) => u.api_key_hash === hash) || null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > 65536) { reject(new Error("body too large")); req.destroy(); return; }
      parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const a = parts[0], b = parts[1];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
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
  if (u.protocol !== "http:" && u.protocol !== "https:") return "فقط نشانی http و https مجاز است.";
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return "نشانی‌های داخلی مجاز نیستند.";
  if (net.isIP(host)) return isPrivateIp(host) ? "نشانی‌های داخلی مجاز نیستند." : null;
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { return "نام دامنه‌ی مبدأ پیدا نشد."; }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return "نشانی مبدأ به آی‌پی داخلی اشاره می‌کند و مجاز نیست.";
  return null;
}

globalThis.__DRIVEFETCH_URL_GUARD__ = checkPublicUrl;

const { aboutGet, createJob, getAccessToken, pumpOnce } = await import("../engine/engine.js");

function baseUrl(req) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

const pairs = new Map();

function prunePairs() {
  const now = Date.now();
  for (const [id, p] of pairs) if (p.expiresAt < now) pairs.delete(id);
}

function page(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{margin:0;font-family:Tahoma,sans-serif;background:#fff;color:#111;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{background:#fff;border:2px solid #111;border-radius:20px;box-shadow:8px 8px 0 #ffd21f;max-width:560px;padding:32px;margin:16px}
h1{margin:0 0 8px;font-size:22px}
p{line-height:1.9;color:#444}
.key{font-family:monospace;direction:ltr;text-align:left;background:#fff8d6;border:2px dashed #111;border-radius:10px;padding:12px;word-break:break-all;font-size:13px}
.warn{color:#b3402a;font-size:13px}
a.btn{display:inline-block;background:#ffd21f;color:#111;border:2px solid #111;border-radius:10px;padding:10px 18px;font-weight:800;text-decoration:none;box-shadow:4px 4px 0 #111}
</style>
</head>
<body>
<div class="card">${bodyHtml}</div>
</body>
</html>`;
}

function landingPage() {
  return page("DriveFetch — ذخیره مستقیم در گوگل درایو", `
<h1>DriveFetch ☁️</h1>
<p>سرور عمومی DriveFetch برای همه باز است: اکستنشن را نصب کنید، فقط گوگل درایو خودتان را وصل کنید، و هر فایلی را بدون دانلود با اینترنت خودتان مستقیم در درایوتان ذخیره کنید.</p>
<p>روی هر لینک دانلودی کلیک راست کنید و «ذخیره در گوگل درایو» را بزنید، یا نشانی فایل را در اکستنشن بچسبانید. سرور فایل را می‌گیرد، در درایو شما می‌گذارد و درستی‌اش را با MD5 بررسی می‌کند.</p>
<p><a class="btn" href="https://github.com/rconpilot/DriveFetch">دریافت اکستنشن از گیت‌هاب</a></p>
<p class="warn">مجوز درایو فقط drive.file است: سرور فقط به فایل‌هایی دسترسی دارد که خودش ساخته است. هر کاربر فقط فایل‌ها و انتقال‌های خودش را می‌بیند.</p>`);
}

function handleAuthStart(req, res, url) {
  prunePairs();
  const pair = url.searchParams.get("pair") || "";
  const state = /^[0-9a-f]{32,64}$/.test(pair) ? pair : "";
  if (state) pairs.set(state, { status: "pending", expiresAt: Date.now() + PAIR_TTL_MS });
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: baseUrl(req) + "/auth/callback",
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file openid email",
    access_type: "offline",
    prompt: "consent",
  });
  if (state) params.set("state", state);
  res.writeHead(302, { Location: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() });
  res.end();
}

async function handleAuthCallback(req, res, url) {
  const code = url.searchParams.get("code");
  if (!code) { res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }); res.end(page("خطا", "<h1>اتصال کامل نشد</h1><p>گوگل کدی برنگرداند؛ دوباره از اکستنشن تلاش کنید.</p>")); return; }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: baseUrl(req) + "/auth/callback",
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) { res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" }); res.end(page("خطا", "<h1>اتصال کامل نشد</h1><p>تبادل توکن با گوگل ناموفق بود؛ دوباره تلاش کنید.</p>")); return; }
  const tokens = await tokenRes.json();
  if (!tokens.refresh_token) { res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" }); res.end(page("خطا", "<h1>اتصال کامل نشد</h1><p>گوگل توکن ماندگار نداد؛ دسترسی قبلی DriveFetch را در حساب گوگل لغو کنید و دوباره وصل شوید.</p>")); return; }
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + tokens.access_token },
  });
  const info = infoRes.ok ? await infoRes.json() : {};
  const apiKey = crypto.randomBytes(32).toString("hex");
  const user = {
    id: info.sub || crypto.randomUUID(),
    email: info.email || "",
    refresh_token: tokens.refresh_token,
    api_key_hash: sha256Hex(apiKey),
    created_at: Date.now(),
  };
  const i = db.users.findIndex((u) => u.id === user.id);
  if (i >= 0) db.users[i] = user; else db.users.push(user);
  saveDataNow();
  const state = url.searchParams.get("state") || "";
  prunePairs();
  if (state && pairs.has(state)) {
    pairs.set(state, { status: "ready", apiKey, email: user.email, expiresAt: Date.now() + PAIR_TTL_MS });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(page("DriveFetch متصل شد", "<h1>درایو شما وصل شد ☁️</h1><p>برگردید به صفحه‌ی تنظیمات اکستنشن؛ اتصال خودش کامل شده است. این صفحه را می‌توانید ببندید.</p>"));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(page("DriveFetch متصل شد", `<h1>درایو شما وصل شد ☁️</h1><p>اگر از اکستنشن نیامده‌اید، این کلید شخصی را نگه دارید:</p><div class="key">${apiKey}</div><p class="warn">این کلید را مثل رمز عبور نگه دارید و با کسی به اشتراک نگذارید.</p>`));
}

async function handleMe(req, res) {
  const user = authUser(req);
  if (!user) return json(res, { error: "unauthorized" }, 401);
  if (req.method === "DELETE") {
    try {
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        body: new URLSearchParams({ token: user.refresh_token }),
      });
    } catch { }
    db.users = db.users.filter((u) => u.id !== user.id);
    db.jobs = db.jobs.filter((j) => j.userId !== user.id);
    saveDataNow();
    return json(res, { ok: true });
  }
  const token = await getAccessToken(env, user);
  const about = await aboutGet(token);
  const quota = about.storageQuota || {};
  const limit = quota.limit ? Number(quota.limit) : null;
  const usage = quota.usage ? Number(quota.usage) : 0;
  return json(res, {
    email: user.email,
    quota: { limit, usage, free: limit === null ? null : limit - usage },
    maxUploadSize: about.maxUploadSize ? Number(about.maxUploadSize) : null,
    limits: { maxFileBytes: globalThis.__DRIVEFETCH_MAX_BYTES__, maxActivePerUser: MAX_ACTIVE_PER_USER, maxJobsPerDay: MAX_JOBS_PER_USER_DAY },
  });
}

async function handleCreateJob(req, res) {
  const user = authUser(req);
  if (!user) return json(res, { error: "unauthorized" }, 401);
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return json(res, { error: "invalid json" }, 400); }
  const target = String(body.url || "").trim();
  if (!/^https?:\/\//i.test(target)) return json(res, { error: "invalid url" }, 400);
  const guardError = await checkPublicUrl(target);
  if (guardError) return json(res, { error: guardError }, 400);
  const userActive = db.jobs.filter((j) => j.userId === user.id && j.status === "active").length;
  if (userActive >= MAX_ACTIVE_PER_USER) return json(res, { error: "هم‌زمان سه انتقال فعال دارید؛ صبر کنید یکی تمام شود." }, 429);
  const globalActive = db.jobs.filter((j) => j.status === "active").length;
  if (globalActive >= MAX_ACTIVE_GLOBAL) return json(res, { error: "سرور شلوغ است؛ چند دقیقه‌ی دیگر امتحان کنید." }, 429);
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const todayCount = db.jobs.filter((j) => j.userId === user.id && j.createdAt > dayAgo).length;
  if (todayCount >= MAX_JOBS_PER_USER_DAY) return json(res, { error: "به سقف انتقال روزانه رسیده‌اید؛ فردا دوباره امتحان کنید." }, 429);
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

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(landingPage());
      return;
    }
    if (p === "/healthz") return json(res, { ok: true, service: "drivefetch", version: "2.0.0", users: db.users.length, activeJobs: db.jobs.filter((j) => j.status === "active").length });
    if (p === "/auth/start") return handleAuthStart(req, res, url);
    if (p === "/auth/callback") return handleAuthCallback(req, res, url);
    const pairMatch = /^\/auth\/pair\/([0-9a-f]{32,64})$/.exec(p);
    if (pairMatch && req.method === "GET") {
      prunePairs();
      const entry = pairs.get(pairMatch[1]);
      if (!entry) return json(res, { status: "expired" });
      if (entry.status !== "ready") return json(res, { status: "pending" });
      pairs.delete(pairMatch[1]);
      return json(res, { status: "ready", apiKey: entry.apiKey, email: entry.email });
    }
    if (p === "/me" && (req.method === "GET" || req.method === "DELETE")) return handleMe(req, res);
    if (p === "/jobs" && req.method === "POST") return handleCreateJob(req, res);
    if (p === "/jobs" && req.method === "GET") {
      const user = authUser(req);
      if (!user) return json(res, { error: "unauthorized" }, 401);
      const jobs = db.jobs.filter((j) => j.userId === user.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
      return json(res, { jobs: jobs.map(jobView) });
    }
    const pumpMatch = /^\/jobs\/([0-9a-f-]+)\/pump$/.exec(p);
    if (pumpMatch && req.method === "POST") {
      const user = authUser(req);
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
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  route(req, res);
});
server.listen(PORT, () => {
  console.log("DriveFetch server listening on port " + PORT);
});

setInterval(async () => {
  prunePairs();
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
