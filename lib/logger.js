// In-memory session logger. Nothing is persisted — when the side panel closes,
// the Logger instance is garbage-collected and every event is gone with it.
// Export writes to the user's Downloads folder only on explicit request.

function newSessionId() {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${ts}-${rnd}`;
}

export class Logger {
  constructor() {
    this.sessionId = newSessionId();
    this.startedAt = null;
    this.meta = null;
    this.events = [];
  }

  start(meta = {}) {
    this.startedAt = new Date().toISOString();
    this.meta = meta;
  }

  append(event) {
    this.events.push({ t: new Date().toISOString(), ...event });
  }

  snapshot() {
    return {
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      meta: this.meta,
      events: this.events.slice()
    };
  }

  async export() {
    if (this.events.length === 0) {
      throw new Error("nothing to export yet");
    }
    const payload = {
      exported_at: new Date().toISOString(),
      session: this.snapshot()
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const filename = `ignis-log-${this.sessionId}.json`;
    await chrome.downloads.download({ url, filename, saveAs: true });
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { events: this.events.length };
  }
}
