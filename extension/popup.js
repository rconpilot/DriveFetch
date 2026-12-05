const quotaBar = document.getElementById("quotaBar");
const quotaText = document.getElementById("quotaText");
const quotaFill = document.getElementById("quotaFill");
const notConnected = document.getElementById("notConnected");
const urlInput = document.getElementById("urlInput");
const saveBtn = document.getElementById("saveBtn");
const useTabBtn = document.getElementById("useTabBtn");
const statusLine = document.getElementById("statusLine");
const jobsList = document.getElementById("jobsList");
const emptyJobs = document.getElementById("emptyJobs");
const refreshBtn = document.getElementById("refreshBtn");

let settings = { backendUrl: "", apiKey: "" };
let pollTimer = null;

function toFaDigits(v) {
  return String(v).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "نامشخص";
  if (bytes < 1024) return `${toFaDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) return `${toFaDigits((bytes / 1024).toFixed(1))} کیلوبایت`;
  if (bytes < 1024 * 1024 * 1024) return `${toFaDigits((bytes / (1024 * 1024)).toFixed(1))} مگابایت`;
  return `${toFaDigits((bytes / (1024 * 1024 * 1024)).toFixed(2))} گیگابایت`;
}

function showStatus(text, ok, persist = true) {
  statusLine.hidden = false;
  statusLine.textContent = text;
  statusLine.className = "status " + (ok ? "ok" : "err");
  if (persist) chrome.storage.local.set({ dfStatus: { text, ok, at: Date.now() } });
}

async function api(path, options = {}) {
  const res = await fetch(settings.backendUrl + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + settings.apiKey,
      ...(options.headers || {}),
    },
  });
  return res;
}

async function loadQuota() {
  try {
    const res = await api("/me");
    if (!res.ok) throw new Error("me " + res.status);
    const data = await res.json();
    const { limit, usage, free } = data.quota;
    quotaBar.hidden = false;
    if (limit) {
      const usedPct = Math.min(100, Math.round((usage / limit) * 1000) / 10);
      quotaText.textContent = `فضای خالی درایو: ${formatBytes(free)} از ${formatBytes(limit)}`;
      quotaFill.style.width = usedPct + "%";
    } else {
      quotaText.textContent = "فضای درایو: نامحدود";
      quotaFill.style.width = "0%";
    }
  } catch {
    quotaBar.hidden = true;
  }
}

function jobStatusText(job) {
  if (job.status === "done") return job.verified ? "کامل شد ✓ راستی‌آزمایی شد" : "کامل شد ✓";
  if (job.status === "error") return "خطا: " + (job.lastError || "نامشخص");
  if (job.percent !== null && job.percent !== undefined) return `در حال انتقال — ${toFaDigits(job.percent)}٪`;
  return "در حال انتقال...";
}

function renderJobs(jobs) {
  jobsList.textContent = "";
  emptyJobs.style.display = jobs.length ? "none" : "block";
  for (const job of jobs) {
    const li = document.createElement("li");
    li.className = "job" + (job.status === "done" ? " done" : job.status === "error" ? " error" : "");
    const name = document.createElement("div");
    name.className = "job-name";
    name.textContent = job.filename;
    name.title = job.filename;
    const meta = document.createElement("div");
    meta.className = "job-meta";
    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = job.size ? `${formatBytes(job.sent)} از ${formatBytes(job.size)}` : formatBytes(job.sent);
    const stSpan = document.createElement("span");
    if (job.status === "done" && job.webLink) {
      const a = document.createElement("a");
      a.href = job.webLink;
      a.target = "_blank";
      a.textContent = "باز کردن در درایو";
      stSpan.appendChild(a);
    } else {
      stSpan.textContent = jobStatusText(job);
    }
    meta.appendChild(sizeSpan);
    meta.appendChild(stSpan);
    const track = document.createElement("div");
    track.className = "job-track";
    const fill = document.createElement("div");
    fill.className = "job-fill";
    fill.style.width = (job.status === "done" ? 100 : job.percent || 0) + "%";
    track.appendChild(fill);
    li.appendChild(name);
    li.appendChild(meta);
    li.appendChild(track);
    jobsList.appendChild(li);
  }
}

async function pumpActive(jobs) {
  for (const job of jobs) {
    if (job.status === "active") {
      try { await api(`/jobs/${job.id}/pump`, { method: "POST" }); } catch { }
    }
  }
}

async function loadJobs(pump = false) {
  try {
    const res = await api("/jobs");
    if (!res.ok) throw new Error("jobs " + res.status);
    const data = await res.json();
    if (pump) await pumpActive(data.jobs);
    const res2 = pump ? await api("/jobs") : res;
    const data2 = pump ? await res2.json() : data;
    renderJobs(data2.jobs);
    return data2.jobs;
  } catch {
    return [];
  }
}

async function startPolling() {
  const jobs = await loadJobs(true);
  const hasActive = jobs.some((j) => j.status === "active");
  if (hasActive && !pollTimer) {
    pollTimer = setInterval(async () => {
      const current = await loadJobs(true);
      if (!current.some((j) => j.status === "active")) {
        clearInterval(pollTimer);
        pollTimer = null;
        loadQuota();
      }
    }, 2500);
  }
}

async function doSave() {
  const target = urlInput.value.trim();
  if (!/^https?:\/\//i.test(target)) {
    showStatus("یک نشانی معتبر فایل وارد کنید.", false);
    return;
  }
  saveBtn.disabled = true;
  try {
    const res = await api("/jobs", { method: "POST", body: JSON.stringify({ url: target }) });
    if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      if (data.error === "no_space") {
        showStatus(`فضای درایو کافی نیست: فایل ${formatBytes(data.details.size)} است و فقط ${formatBytes(data.details.free)} خالی دارید.`, false);
      } else {
        showStatus("فایل از سقف مجاز درایو بزرگ‌تر است.", false);
      }
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showStatus("شروع انتقال ناموفق بود" + (data.error ? " — خطای سرور: " + data.error : " (کد " + res.status + ")"), false);
      return;
    }
    showStatus("انتقال شروع شد؛ سرور فایل را می‌گیرد و در درایو می‌گذارد. اینترنت شما مصرف نمی‌شود.", true);
    urlInput.value = "";
    startPolling();
  } catch {
    showStatus("شروع انتقال ناموفق بود. اتصال و تنظیمات را بررسی کنید.", false);
  } finally {
    saveBtn.disabled = false;
  }
}

saveBtn.addEventListener("click", doSave);
urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doSave(); });
useTabBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url) urlInput.value = tab.url;
});
refreshBtn.addEventListener("click", () => { loadJobs(false); loadQuota(); });
document.getElementById("openOptionsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());
document.getElementById("goOptionsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());

(async () => {
  const data = await chrome.storage.local.get(["backendUrl", "apiKey"]);
  settings = {
    backendUrl: (data.backendUrl || "").replace(/\/+$/, ""),
    apiKey: data.apiKey || "",
  };
  if (!settings.backendUrl || !settings.apiKey) {
    notConnected.hidden = false;
    return;
  }
  const saved = await chrome.storage.local.get(["dfStatus", "dfAction"]);
  const notes = [saved.dfStatus, saved.dfAction].filter((n) => n && n.text).sort((a, b) => (b.at || 0) - (a.at || 0));
  if (notes.length) showStatus(notes[0].text, notes[0].ok, false);
  loadQuota();
  startPolling();
})();
