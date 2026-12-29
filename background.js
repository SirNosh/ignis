chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error("sidePanel.setPanelBehavior failed:", err));
  injectContentScriptIntoOpenTabs();
});

chrome.runtime.onStartup.addListener(injectContentScriptIntoOpenTabs);

// Chrome does NOT auto-inject content scripts into tabs that were already open
// when the extension was installed, updated, or reloaded. Without this, users
// have to manually refresh firesim after every reload — the side panel sees
// "Receiving end does not exist" on every tab message. This loop walks every
// matching tab and injects content.js explicitly.
async function injectContentScriptIntoOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://firesim.cs.gsu.edu/*" });
    for (const t of tabs) {
      if (!t.id) continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: t.id },
          files: ["content.js"]
        });
      } catch (e) {
        // Tab may be discarded or non-injectable — log and continue.
        console.warn(`content.js injection into tab ${t.id} failed:`, e?.message || e);
      }
    }
  } catch (e) {
    console.error("injectContentScriptIntoOpenTabs failed:", e?.message || e);
  }
}
