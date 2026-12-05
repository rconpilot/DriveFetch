const MENU_ID = "drivefetch-save";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: "ذخیره در گوگل درایو (بدون دانلود)",
    contexts: ["link", "image", "video", "audio"],
  });
});

async function getSettings() {
  const data = await chrome.storage.local.get(["backendUrl", "apiKey"]);
  return {
    backendUrl: (data.backendUrl || "").replace(/\/+$/, ""),
    apiKey: data.apiKey || "",
  };
}

async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
    setTimeout(() => chrome.action.setBadgeText({ text: "" }), 5000);
  } catch { }
}

async function recordAction(text, ok) {
  try { await chrome.storage.local.set({ dfAction: { text, ok, at: Date.now() } }); } catch { }
}

async function saveToDrive(targetUrl) {
  const { backendUrl, apiKey } = await getSettings();
  if (!backendUrl || !apiKey) {
    await recordAction("تنظیمات کامل نیست؛ اول از صفحه تنظیمات به بک‌اند وصل شوید.", false);
    await chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
    return;
  }
  try {
    const res = await fetch(backendUrl + "/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
      },
      body: JSON.stringify({ url: targetUrl }),
    });
    if (res.status === 409) {
      await recordAction("فضای درایو برای این فایل کافی نیست.", false);
      await flashBadge("فضا", "#b3402a");
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      await recordAction("شروع انتقال ناموفق بود" + (data.error ? " — خطای سرور: " + data.error : " (کد " + res.status + ")"), false);
      await flashBadge("خطا", "#b3402a");
      return;
    }
    const data = await res.json().catch(() => ({}));
    await recordAction("انتقال شروع شد ✓ " + (data.job && data.job.filename ? data.job.filename : targetUrl), true);
    await flashBadge("✓", "#2e7d4f");
  } catch {
    await recordAction("شروع انتقال ناموفق بود؛ اتصال به بک‌اند برقرار نشد.", false);
    await flashBadge("خطا", "#b3402a");
  }
}

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== MENU_ID) return;
  const target = info.linkUrl || info.srcUrl;
  if (target) saveToDrive(target);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === "SAVE_URL" && message.url) {
    saveToDrive(message.url);
  }
});
