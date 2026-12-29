// Content script for firesim.cs.gsu.edu.
// Detects whether a project is open from the page's DOM, and loads a plan by
// placing it in the page's own hidden file input with DataTransfer.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  try {
    if (msg?.type === "detect_project_state") {
      sendResponse(detectProjectState());
      return false;
    }
    if (msg?.type === "upload_plan") {
      sendResponse(uploadPlan(msg.plan));
      return false;
    }
    if (msg?.type === "ping") {
      sendResponse({ ok: true, url: location.href });
      return false;
    }
  } catch (e) {
    sendResponse({ ok: false, error: String(e?.message || e) });
  }
  return false;
});

function detectProjectState() {
  const gPL = document.querySelector("#gPL");
  const sPL = document.querySelector("#sPL");
  const cellRes = document.querySelector("#cellResolution");
  const cellDim = document.querySelector("#cellSpaceDimension");

  const hasGoTo = !!gPL;
  const hasSet = !!sPL;
  const gridLocked =
    (cellRes?.hasAttribute("disabled") ?? false) ||
    (cellDim?.hasAttribute("disabled") ?? false);

  const loaded = hasGoTo || gridLocked;

  return {
    ok: true,
    loaded,
    indicators: {
      gPL_present: hasGoTo,
      sPL_present: hasSet,
      grid_locked: gridLocked,
      cellResolution_value: cellRes?.value ?? null,
      cellSpaceDimension_value: cellDim?.value ?? null
    },
    mode: loaded ? "modification" : "cold_start"
  };
}

function uploadPlan(plan) {
  if (!plan || typeof plan !== "object") {
    return { ok: false, error: "no plan provided" };
  }
  const input = document.querySelector('input[type="file"][accept=".json"]');
  if (!input) {
    return { ok: false, error: "FireMapSim file input not found in DOM" };
  }
  const file = new File([JSON.stringify(plan)], "ignitionPlan.json", {
    type: "application/json"
  });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
}
