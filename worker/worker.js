import {
  MD5,
  aboutGet,
  createJob,
  getAccessToken,
  pumpOnce,
} from "../engine/engine.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomKey() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const store = {
  async getUserByKeyHash(env, hash) {
    return env.DB.prepare("SELECT * FROM users WHERE api_key_hash = ?").bind(hash).first();
  },
  async getUserById(env, id) {
    return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  },
  async putUser(env, user) {
    await env.DB.prepare(
      "INSERT INTO users (id, email, refresh_token, api_key_hash, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET email = excluded.email, refresh_token = excluded.refresh_token, api_key_hash = excluded.api_key_hash"
    ).bind(user.id, user.email, user.refresh_token, user.api_key_hash, user.created_at).run();
  },
  async getJob(env, id) {
    const row = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first();
    return row ? rowToJob(row) : null;
  },
  async putJob(env, job) {
    const j = jobToRow(job);
    await env.DB.prepare(
      "INSERT INTO jobs (id, user_id, url, filename, size, type, supports_range, session_uri, offset, hashed_to, md5_state, status, attempts, last_error, drive_id, web_link, verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET url = excluded.url, filename = excluded.filename, size = excluded.size, type = excluded.type, supports_range = excluded.supports_range, session_uri = excluded.session_uri, offset = excluded.offset, hashed_to = excluded.hashed_to, md5_state = excluded.md5_state, status = excluded.status, attempts = excluded.attempts, last_error = excluded.last_error, drive_id = excluded.drive_id, web_link = excluded.web_link, verified = excluded.verified, updated_at = excluded.updated_at"
    ).bind(
      j.id, j.user_id, j.url, j.filename, j.size, j.type, j.supports_range, j.session_uri,
      j.offset, j.hashed_to, j.md5_state, j.status, j.attempts, j.last_error, j.drive_id,
      j.web_link, j.verified, j.created_at, j.updated_at
    ).run();
  },
  async listJobs(env, userId, limit = 20) {
    const res = await env.DB.prepare("SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").bind(userId, limit).all();
    return (res.results || []).map(rowToJob);
  },
  async listActiveJobs(env, limit = 5) {
    const res = await env.DB.prepare("SELECT * FROM jobs WHERE status = 'active' ORDER BY updated_at ASC LIMIT ?").bind(limit).all();
    return (res.results || []).map(rowToJob);
  },
};

function rowToJob(row) {
  return {
    id: row.id,
    userId: row.user_id,
    url: row.url,
    filename: row.filename,
    size: row.size === null ? null : Number(row.size),
    type: row.type,
    supportsRange: Number(row.supports_range) || 0,
    sessionUri: row.session_uri,
    offset: Number(row.offset) || 0,
    hashedTo: Number(row.hashed_to) || 0,
    md5State: JSON.parse(row.md5_state),
    status: row.status,
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error || "",
    driveId: row.drive_id || "",
    webLink: row.web_link || "",
    verified: Number(row.verified) || 0,
    createdAt: Number(row.created_at) || 0,
  };
}

function jobToRow(job) {
  return {
    id: job.id,
    user_id: job.userId,
    url: job.url,
    filename: job.filename,
    size: job.size === null || job.size === undefined ? null : job.size,
    type: job.type,
    supports_range: job.supportsRange ? 1 : 0,
    session_uri: job.sessionUri,
    offset: job.offset || 0,
    hashed_to: job.hashedTo || 0,
    md5_state: JSON.stringify(job.md5State),
    status: job.status,
    attempts: job.attempts || 0,
    last_error: job.lastError || "",
    drive_id: job.driveId || "",
    web_link: job.webLink || "",
    verified: job.verified ? 1 : 0,
    created_at: job.createdAt || Date.now(),
    updated_at: Date.now(),
  };
}

const engineStore = (env) => ({
  putJob: (job) => store.putJob(env, job),
  getJob: (id) => store.getJob(env, id),
});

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

async function authUser(env, request) {
  const header = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/.exec(header);
  if (!m) return null;
  const hash = await sha256Hex(m[1].trim());
  return store.getUserByKeyHash(env, hash);
}

function authPage(apiKey) {
  const html = `<!DOCTYPE html>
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
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function handleAuthStart(env, request) {
  const url = new URL(request.url);
  const redirectUri = `${url.origin}/auth/callback`;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file openid email",
    access_type: "offline",
    prompt: "consent",
  });
  return Response.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(), 302);
}

async function handleAuthCallback(env, request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  if (!code) return new Response("missing code", { status: 400 });
  const redirectUri = `${url.origin}/auth/callback`;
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
  if (!tokenRes.ok) return new Response("token exchange failed", { status: 502 });
  const tokens = await tokenRes.json();
  if (!tokens.refresh_token) return new Response("no refresh token returned; revoke previous access and retry", { status: 502 });
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + tokens.access_token },
  });
  const info = infoRes.ok ? await infoRes.json() : {};
  const apiKey = randomKey();
  const user = {
    id: info.sub || crypto.randomUUID(),
    email: info.email || "",
    refresh_token: tokens.refresh_token,
    api_key_hash: await sha256Hex(apiKey),
    created_at: Date.now(),
  };
  await store.putUser(env, user);
  return authPage(apiKey);
}

async function handleMe(env, request) {
  const user = await authUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  const token = await getAccessToken(env, user);
  const about = await aboutGet(token);
  const quota = about.storageQuota || {};
  const limit = quota.limit ? Number(quota.limit) : null;
  const usage = quota.usage ? Number(quota.usage) : 0;
  return json({
    email: user.email,
    quota: { limit, usage, free: limit === null ? null : limit - usage },
    maxUploadSize: about.maxUploadSize ? Number(about.maxUploadSize) : null,
  });
}

async function handleCreateJob(env, request) {
  const user = await authUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid json" }, 400); }
  const target = String(body.url || "").trim();
  if (!/^https?:\/\//i.test(target)) return json({ error: "invalid url" }, 400);
  try {
    const job = await createJob(env, engineStore(env), user, target);
    await pumpOnce(env, engineStore(env), user, job);
    const fresh = await store.getJob(env, job.id);
    return json({ job: jobView(fresh || job) }, 201);
  } catch (e) {
    if (e.code === "NO_SPACE") return json({ error: "no_space", details: e.details }, 409);
    if (e.code === "TOO_BIG") return json({ error: "too_big", details: e.details }, 409);
    return json({ error: String(e.message || e) }, 502);
  }
}

async function handleListJobs(env, request) {
  const user = await authUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  const jobs = await store.listJobs(env, user.id, 20);
  return json({ jobs: jobs.map(jobView) });
}

async function handlePump(env, request, jobId) {
  const user = await authUser(env, request);
  if (!user) return json({ error: "unauthorized" }, 401);
  const job = await store.getJob(env, jobId);
  if (!job || job.userId !== user.id) return json({ error: "not found" }, 404);
  const updated = await pumpOnce(env, engineStore(env), user, job);
  return json({ job: jobView(updated) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/auth/start") return handleAuthStart(env, request);
      if (path === "/auth/callback") return handleAuthCallback(env, request);
      if (path === "/me" && request.method === "GET") return handleMe(env, request);
      if (path === "/jobs" && request.method === "POST") return handleCreateJob(env, request);
      if (path === "/jobs" && request.method === "GET") return handleListJobs(env, request);
      const pumpMatch = /^\/jobs\/([0-9a-f-]+)\/pump$/.exec(path);
      if (pumpMatch && request.method === "POST") return handlePump(env, request, pumpMatch[1]);
      if (path === "/") return new Response("DriveFetch backend is running.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message ? e.message : e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    const jobs = await store.listActiveJobs(env, 5);
    for (const job of jobs) {
      const user = await store.getUserById(env, job.userId);
      if (!user) continue;
      ctx.waitUntil(pumpOnce(env, engineStore(env), user, job));
    }
  },
};
