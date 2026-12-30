import { BACKEND_URL } from "./config.js";

const statusEl = document.getElementById("status");
const connectBox = document.getElementById("connectBox");
const connectedBox = document.getElementById("connectedBox");
const connectedText = document.getElementById("connectedText");
const connectBtn = document.getElementById("connectBtn");
const disconnectBtn = document.getElementById("disconnectBtn");
let polling = false;

function showStatus(text, ok) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.className = "status " + (ok ? "ok" : "err");
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "نامشخص";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " کیلوبایت";
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " مگابایت";
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " گیگابایت";
}

async function refresh() {
  const { apiKey } = await chrome.storage.local.get(["apiKey"]);
  if (!apiKey) {
    connectBox.hidden = false;
    connectedBox.hidden = true;
    return;
  }
  try {
    const res = await fetch(BACKEND_URL + "/me", { headers: { Authorization: "Bearer " + apiKey } });
    if (res.status === 401) {
      await chrome.storage.local.remove(["apiKey", "backendUrl"]);
      connectBox.hidden = false;
      connectedBox.hidden = true;
      showStatus("اتصال قبلی دیگر معتبر نیست؛ دوباره درایو را وصل کنید.", false);
      return;
    }
    if (!res.ok) throw new Error("me " + res.status);
    const data = await res.json();
    connectBox.hidden = true;
    connectedBox.hidden = false;
    const free = data.quota && data.quota.free !== null ? " — فضای خالی: " + formatBytes(data.quota.free) : "";
    connectedText.textContent = "درایو وصل است ✓ " + data.email + free;
  } catch {
    connectBox.hidden = true;
    connectedBox.hidden = false;
    connectedText.textContent = "درایو وصل است؛ سرور فعلاً جواب نمی‌دهد، کمی بعد دوباره امتحان کنید.";
  }
}

async function pollPair(pairId) {
  polling = true;
  const deadline = Date.now() + 10 * 60 * 1000;
  while (polling && Date.now() < deadline) {
    try {
      const res = await fetch(BACKEND_URL + "/auth/pair/" + pairId);
      if (res.ok) {
        const data = await res.json();
        if (data.status === "ready" && data.apiKey) {
          await chrome.storage.local.set({ apiKey: data.apiKey });
          await chrome.storage.local.remove(["backendUrl"]);
          polling = false;
          connectBtn.disabled = false;
          showStatus("درایو وصل شد ✓ حالا روی هر لینک دانلودی کلیک راست کنید.", true);
          await refresh();
          return;
        }
        if (data.status === "expired") break;
      }
    } catch { }
    await new Promise((r) => setTimeout(r, 2000));
  }
  polling = false;
  connectBtn.disabled = false;
  showStatus("اتصال کامل نشد؛ اگر صفحه‌ی گوگل را بستید، دوباره روی اتصال بزنید.", false);
}

connectBtn.addEventListener("click", async () => {
  const pairId = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  connectBtn.disabled = true;
  showStatus("صفحه‌ی ورود گوگل باز شد؛ بعد از اجازه دادن برگردید همین‌جا، اتصال خودش کامل می‌شود.", true);
  await chrome.tabs.create({ url: BACKEND_URL + "/auth/start?pair=" + pairId });
  pollPair(pairId);
});

disconnectBtn.addEventListener("click", async () => {
  const { apiKey } = await chrome.storage.local.get(["apiKey"]);
  disconnectBtn.disabled = true;
  try {
    if (apiKey) {
      await fetch(BACKEND_URL + "/me", { method: "DELETE", headers: { Authorization: "Bearer " + apiKey } });
    }
  } catch { }
  await chrome.storage.local.remove(["apiKey", "backendUrl", "dfStatus", "dfAction"]);
  disconnectBtn.disabled = false;
  showStatus("اتصال قطع شد و دسترسی سرور به درایو لغو شد.", true);
  await refresh();
});

refresh();
