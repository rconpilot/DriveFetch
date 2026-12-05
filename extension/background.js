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

async function saveToDrive(targetUrl) {
  const { backendUrl, apiKey } = await getSettings();
  if (!backendUrl || !apiKey) {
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
      await flashBadge("فضا", "#b3402a");
      return;
    }
    if (!res.ok) throw new Error("backend " + res.status);
    await flashBadge("✓", "#2e7d4f");
  } catch {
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
