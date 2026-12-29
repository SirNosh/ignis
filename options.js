const apiKeyEl = document.getElementById("apiKey");
const modelEl = document.getElementById("model");
const statusEl = document.getElementById("status");
const saveBtn = document.getElementById("save");

chrome.storage.local.get(["openrouter_api_key", "openrouter_model"]).then((s) => {
  apiKeyEl.value = s.openrouter_api_key || "";
  modelEl.value = s.openrouter_model || "";
});

function flashStatus(text, ms = 1800) {
  statusEl.textContent = text;
  statusEl.classList.add("show");
  setTimeout(() => {
    statusEl.classList.remove("show");
    setTimeout(() => { statusEl.textContent = ""; }, 220);
  }, ms);
}

saveBtn.addEventListener("click", async () => {
  const apiKey = apiKeyEl.value.trim();
  const model = modelEl.value.trim();
  await chrome.storage.local.set({
    openrouter_api_key: apiKey,
    openrouter_model: model
  });
  flashStatus("Committed");
});

// ⌘/Ctrl + Enter submits from any input
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    saveBtn.click();
  }
});
