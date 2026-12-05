const DEFAULT_BACKEND = "https://8080-df4dc9c6-ef41-49ed-8dcb-b9645d208f31.daytonaproxy01.eu";
const backendInput = document.getElementById("backendUrl");
const apiKeyInput = document.getElementById("apiKey");
const statusEl = document.getElementById("status");

function showStatus(text, ok) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.className = "status " + (ok ? "ok" : "err");
}

function cleanBackend(value) {
  return value.trim().replace(/\/+$/, "");
}

async function ensurePermission(backendUrl) {
  try {
    const origin = new URL(backendUrl).origin + "/*";
    const has = await chrome.permissions.contains({ origins: [origin] });
    if (!has) {
      await chrome.permissions.request({ origins: [origin] });
    }
  } catch { }
}

document.getElementById("connectBtn").addEventListener("click", async () => {
  const backendUrl = cleanBackend(backendInput.value);
  if (!/^https:\/\//i.test(backendUrl)) {
    showStatus("اول آدرس بک‌اند را وارد کنید (باید با https شروع شود).", false);
    return;
  }
  await ensurePermission(backendUrl);
  await chrome.storage.local.set({ backendUrl });
  await chrome.tabs.create({ url: backendUrl + "/auth/start" });
  showStatus("صفحه اتصال گوگل باز شد. بعد از ورود، کلید شخصی را کپی کنید و این‌جا بچسبانید.", true);
});

document.getElementById("saveBtn").addEventListener("click", async () => {
  const backendUrl = cleanBackend(backendInput.value);
  const apiKey = apiKeyInput.value.trim();
  if (!/^https:\/\//i.test(backendUrl)) {
    showStatus("آدرس بک‌اند معتبر نیست.", false);
    return;
  }
  if (!apiKey) {
    showStatus("کلید شخصی را وارد کنید.", false);
    return;
  }
  await ensurePermission(backendUrl);
  await chrome.storage.local.set({ backendUrl, apiKey });
  try {
    const res = await fetch(backendUrl + "/me", {
      headers: { Authorization: "Bearer " + apiKey },
    });
    if (!res.ok) throw new Error("me " + res.status);
    const data = await res.json();
    showStatus(`متصل شد ✓ درایو: ${data.email}`, true);
  } catch {
    showStatus("تنظیمات ذخیره شد ولی اتصال به بک‌اند برقرار نشد. آدرس و کلید را بررسی کنید.", false);
  }
});

(async () => {
  const data = await chrome.storage.local.get(["backendUrl", "apiKey"]);
  backendInput.value = data.backendUrl || DEFAULT_BACKEND;
  if (data.apiKey) apiKeyInput.value = data.apiKey;
})();
