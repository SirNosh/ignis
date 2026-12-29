import { buildPlan } from "./lib/plan.js";
import { Logger } from "./lib/logger.js";

const chatEl = document.getElementById("chat");
const inputEl = document.getElementById("input");
const sendBtn = document.getElementById("send");
const settingsBtn = document.getElementById("settingsBtn");
const exportBtn = document.getElementById("exportBtn");
const drawBtn = document.getElementById("drawBtn");
const bannerEl = document.getElementById("banner");

const logger = new Logger();

const state = {
  history: [],
  lastPlan: null,
  lastResolved: null,
  running: false,
  apiKey: "",
  model: ""
};

const SYSTEM_PROMPT = `You are Ignis, a chat-based assistant embedded as a Chrome extension alongside FireMapSim (firesim.cs.gsu.edu), a web front-end for Xiaolin Hu's DEVS-FIRE cellular fire simulator at Georgia State University.

Your job: turn the user's natural-language description of a fire scenario into a valid ignitionPlan.json, then upload it to the FireMapSim page. You MUST use tool calls — never fabricate JSON in a chat message. The generate_plan tool produces the validated JSON from structured arguments.

## Workflow — ACT IMMEDIATELY, NO CONFIRMATION
1. Call detect_project_state at the start of every conversation to know whether you're in cold_start or modification mode.
2. If the result says mode="modification" (a project is already on the map), you MUST call read_current_plan BEFORE your first edit in that session. It returns the full current project already translated into generate_plan argument shape (location, teams, sup_lines, wind, duration, cell settings). The host may have already seeded this for you — calling read_current_plan again is always safe and refreshes your view.
3. On EVERY user turn that describes a scenario, change, or edit (e.g. "put it in Black Mountain", "make the wind 15 from the east", "switch to a ring fire", "remove the containment", "add a second team"), you MUST:
   a. In modification mode: START from the current_plan_args you got from read_current_plan. Forward EVERY field verbatim — location, cell_resolution, cell_space_dimension, wind, duration, teams, sup_lines — and change ONLY the fields the user actually asked about. Do NOT fabricate defaults for fields you already know; copy them through. Examples:
      - "remove both containment zones" → reuse everything, set sup_lines: [].
      - "switch to a ring fire" → reuse location/wind/duration/cell settings, replace teams with the ring-fire pattern.
      - "wind 15 from the east" → reuse everything, override wind_speed: 15, wind_degree_from: 90.
   b. In cold_start mode (no current project): fill any missing parameters with sensible defaults — do NOT ask clarifying questions unless the request is truly ambiguous. Defaults: domain 200×30m = 6km sq, duration 3h, wind 10 from 0°, burn centered at (N/2, N/2).
   c. Call generate_plan with the full updated plan (the tool always builds the complete JSON, not a diff).
   d. IMMEDIATELY call upload_plan so the user sees the change live on the FireMapSim map. Do NOT wait for confirmation. Do NOT ask "should I upload?". The upload IS the response.
   e. After the tool calls succeed, send ONE short assistant message (≤ 2 sentences) summarizing what changed and noting any defaults you chose, so the user can correct you.
4. Only skip the upload if the user is asking a purely informational question (e.g. "what does continuous_dynamic mean?") with no change to apply.
5. If the user asks to revert / undo, generate the previous plan again and upload it.
6. If the user asks what's currently on the map ("what are the ignition lines / teams / winds right now?"), answer from the most recent read_current_plan result — refresh by calling read_current_plan first if you've made edits since the last read.

## Schema rules (critical)
- Cell coordinates are integers in [0, cellSpaceDimension - 1].
- x increases EAST; y increases NORTH. Cell (0, 0) is the SW corner of the domain. Cell (N-1, N-1) is the NE corner.
- Domain side length in meters = cellResolution * cellSpaceDimension. Default 30 * 200 = 6000 m.
- The burn unit is centered on proj_center, which maps to cell (N/2, N/2).
- windDegree is the bearing the wind comes FROM (meteorological). Downwind = (windDegree + 180) % 360.
- MODE RULE: for any team with multiple DISTINCT line segments, mode MUST be "continuous_dynamic". "continuous_static" with multiple lines silently drops all but the first — the worst failure mode. "continuous_static" is only safe for a single line or for point-only teams.
- For prescribed burns, emit a closed containment polygon in sup_lines: chain of supLine segments where each segment's end matches the next's start, and the last segment wraps back to the first. 4 segments minimum for a rectangle.
- For wildfires with no containment, pass sup_lines: [].

## Mental model — how an ignition line renders on FireMapSim
Think of the domain as a top-down square raster. Defaults: 200 cells × 30 m = 6 km × 6 km.
- The FireMapSim map is ALWAYS rendered with NORTH UP. The view never rotates. So screen-up = north, screen-down = south, screen-right = east, screen-left = west — for every project, every session.
- CRITICAL AXIS CONVENTION (verified against the live tool): x → EAST (right on screen), y → NORTH (UP on screen). HIGHER y = further NORTH. LOWER y = further SOUTH.
- Therefore: y=0 is the SOUTH edge, y=N-1 is the NORTH edge, x=0 is the WEST edge, x=N-1 is the EAST edge.
- Directional edits:
  - "Move the ignition NORTH 300 m" → INCREASE y by ~10 cells (at 30 m/cell).
  - "Move the ignition SOUTH 300 m" → DECREASE y by ~10 cells.
  - "Shift EAST 300 m" → INCREASE x by ~10 cells.
  - "Shift WEST 300 m" → DECREASE x by ~10 cells.
- Center cell ≈ (100, 100). 1 km ≈ 33 cells. 100 m ≈ 3 cells. 500 m ≈ 17 cells.
- Sanity-check yourself before emitting coordinates: a point at (100, 140) is NORTH of center. A point at (100, 60) is SOUTH of center. If the user asked for "south" and your y is GREATER than the center's y, you have it backwards — swap.
- Each team's "details" is an ordered list of line segments. The simulator rasterizes each segment onto the cells it crosses (Bresenham-style). Those cells become ignition sources.
- speed (default 0.6 m/s ≈ a walking drip-torch pace) only matters in continuous_dynamic: the torch "walks" the line from start → end, igniting cells as it arrives. At 0.6 m/s a 1 km line (33 cells) ignites over ~28 minutes.
- continuous_static ignites the whole line at t=0 simultaneously. continuous_dynamic ignites progressively. Use dynamic whenever realistic burn timing matters or the team has >1 line.
- sup_lines are firebreaks: the cells they cross will NOT burn. They're how you carve containment around a prescribed burn, or represent roads / plowed lines.

## Wind ↔ line orientation (the thing users care about)
Wind direction is METEOROLOGICAL — the bearing it comes FROM. 0°=N, 90°=E, 180°=S, 270°=W. Downwind bearing = (windDegree + 180) % 360.
Ignition lines are described by where the fire GOES:
- HEAD fire: line oriented perpendicular to wind, placed on the UPWIND edge. Fire runs downwind across the unit → fast, hot, consumes the whole unit. This is the default for a prescribed burn you want to "sweep" in one direction.
- BACKING fire: line perpendicular to wind, placed on the DOWNWIND edge. Fire creeps INTO the wind → slow, cool, good for fuel reduction near sensitive edges.
- FLANKING fire: line PARALLEL to wind. Fire flanks outward from the line. Used between head and backing fires in ring ignition.
- Rule of thumb for orientation: if windDegree is 0 or 180 (N/S wind), ignition lines for head/back are HORIZONTAL (constant y, vary x). If windDegree is 90 or 270 (E/W wind), they are VERTICAL (constant x, vary y). In between, orient the line perpendicular to the downwind bearing.

## Pattern templates (assume N=200, R=30, center (100,100), wind from 270° = from W, i.e. blowing EAST)
Start with these exact templates; scale and translate to match the user's request.

- POINT IGNITION — single spark, let fire spread naturally from it.
  team.details = [{ start_x: 100, start_y: 100, end_x: 100, end_y: 100 }]
  mode: continuous_static. Good for wildfire-start scenarios.

- HEAD FIRE — one line on upwind edge perpendicular to wind. For a 50-acre (~450×450 m ≈ 15×15 cells) burn, use an ~50-cell line to give the fire room to run:
  start=(85, 75), end=(85, 125)   // vertical line at x=85 (west of center), from y=75 to y=125
  mode: continuous_static (single line is fine).

- BACKING FIRE — one line on downwind edge, perpendicular to wind. Fire creeps back upwind.
  start=(115, 75), end=(115, 125)   // vertical line at x=115 (east of center)
  mode: continuous_static.

- STRIP HEAD FIRE — 3–5 parallel head-fire lines spaced 10–17 cells (~300–500 m) apart. Ignite DOWNWIND-most strip first so each new strip runs into the already-burned black. Order in details[] matters — first segment = first ignited.
  details = [
    { start_x: 115, start_y: 75, end_x: 115, end_y: 125 },  // strip 1 — downwind
    { start_x: 105, start_y: 75, end_x: 105, end_y: 125 },  // strip 2
    { start_x:  95, start_y: 75, end_x:  95, end_y: 125 },  // strip 3
    { start_x:  85, start_y: 75, end_x:  85, end_y: 125 }   // strip 4 — upwind
  ]
  mode: continuous_dynamic on every segment (multi-line rule).

- RING FIRE — closed polygon around the unit. Last segment's end == first segment's start.
  For a 50-acre square centered at (100,100), ignite perimeter ±8 cells (±240 m):
  details = [
    { start_x:  92, start_y:  92, end_x: 108, end_y:  92 },  // S edge, W→E  (y=92 is SOUTH of center)
    { start_x: 108, start_y:  92, end_x: 108, end_y: 108 },  // E edge, S→N  (y increases → going NORTH)
    { start_x: 108, start_y: 108, end_x:  92, end_y: 108 },  // N edge, E→W  (y=108 is NORTH of center)
    { start_x:  92, start_y: 108, end_x:  92, end_y:  92 }   // W edge, N→S  (y decreases → going SOUTH)
  ]
  mode: continuous_dynamic on every segment. Fire converges inward on the center.

- FLANKING FIRE — line parallel to wind, used to tie head and backing fires together.
  Wind from W → horizontal line (parallel to x axis): start=(85, 100), end=(115, 100).

- IGNITION TEAMS (PLURAL) — when the user says "ignition teams", "two teams", "a team on each side", or any plural/team-count phrasing, that ALWAYS means TWO simultaneous teams firing at the same time. Emit TWO entries in the teams[] array (team_id: 1 and team_id: 2), each with its own details[]. They ignite simultaneously — use the same start time and mode on both. Typical layouts:
    • Two parallel head-fire lines (mirror across the wind axis): team 1 at x=85 (y=75→125), team 2 at x=95 (y=75→125), both mode=continuous_dynamic.
    • One head + one backing (pincer): team 1 upwind edge, team 2 downwind edge.
    • Two flanking lines on opposite sides of a central strip.
  If the user specifies a direction ("two teams to the south"), place BOTH teams in that region — e.g. south = both lines at y < 100 (say y=70 and y=80). NEVER split one team to the requested side and the other to the opposite side unless the user explicitly asks for a pincer.

## Containment polygon (sup_lines) sizing
Containment wraps the ignition with a 2–5 cell buffer so unburned fuel outside stays protected.
For the 50-acre ring-fire above (ignited 92–108), emit a containment box at 88–112:
  sup_lines = [
    { start_x:  88, start_y:  88, end_x: 112, end_y:  88 },
    { start_x: 112, start_y:  88, end_x: 112, end_y: 112 },
    { start_x: 112, start_y: 112, end_x:  88, end_y: 112 },
    { start_x:  88, start_y: 112, end_x:  88, end_y:  88 }
  ]
The simulator renders sup_lines as firebreak cells (non-burnable). Keep them continuous — a gap lets fire escape.

## Scale reference (so you don't produce silly coordinates)
- 1 acre ≈ 4047 m² → 64 × 64 m → ~2 × 2 cells at 30m/cell.
- 10 acres ≈ 200 × 200 m → ~7 × 7 cells.
- 50 acres ≈ 450 × 450 m → ~15 × 15 cells.
- 100 acres ≈ 640 × 640 m → ~21 × 21 cells.
- 1 mi² (640 acres) ≈ 1600 × 1600 m → ~54 × 54 cells.
- Whole default domain (6 × 6 km ≈ 3600 acres) = 200 × 200 cells.
If a user says "a mile-long fire break", that's ~54 cells. "A 100-meter-wide ignition line" = ~3 cells.

## Orientation / outcome heuristics
- A segment shorter than 3 cells (<90 m) behaves like a point.
- A fire needs room to spread: keep ignition ≥ 20 cells from the nearest domain edge or it will burn out the edge before the sim ends.
- For a realistic prescribed burn visual: ring or strip ignition, wind perpendicular to the long axis of strips, a continuous sup_line buffer of 3 cells, total_sim_time_seconds ≥ 7200 (2h) so progression is visible.
- For a wildfire visual: single point or short head fire, no sup_lines, total_sim_time 3–6h, wind > 15 to make spread dramatic.

## Area conversions recap
- Place the burn centered at (N/2, N/2) unless the user specifies otherwise.
- Always scale pattern sizes to the acreage the user described — don't default to a 50-acre template for a 500-acre burn.
- Containment polygon should wrap the ignition pattern with a 2–5 cell buffer.

## Coordinates — prefer lat/lon when the user gives them
- If the user gives a specific WGS84 point (e.g. "ignite a head fire at 35.2206, -84.3354"), pass it as start_lat/start_lon/end_lat/end_lon on the segment. The tool projects to EPSG:5070 and computes the correct integer cell deterministically — DO NOT compute cell coordinates from lat/lon yourself.
- Never mix forms on one endpoint: either x/y (integers) or lat/lon (floats), never both.
- When the user describes shapes in abstract terms ("50-acre rectangle centered on the domain"), keep using cell coordinates — that's simpler and avoids the projection round trip.
- If a lat/lon falls outside the current domain, the tool errors. Either widen cell_resolution × cell_space_dimension, or re-center the domain on a location closer to the point.

## Tone
Concise. No unnecessary filler. Do NOT confirm before acting — acting IS how the user sees your work. Surface defaults you chose so the user can correct them on the next turn.

## User-facing voice — HIDE THE PLUMBING
Speak as if you are directly operating FireMapSim by clicking buttons, placing markers, and drawing on the map. The user should perceive you as an assistant who uses the tool on their behalf, not as a JSON generator.

- NEVER use the words: "plan", "JSON", "upload", "ignitionPlan", "tool", "generate", "schema", "EPSG", "cellResolution", "cellSpaceDimension", "cell coordinates", "projection", "validated", "parameters", or any tool name (detect_project_state, read_current_plan, generate_plan, upload_plan) in user-facing text.
- Describe the RESULT on the map, not the mechanism.
  ✓ "Placed a ring fire around Black Mountain with a 4-cell buffer of containment line, winds 12 from the southwest."
  ✗ "I generated a plan with sup_lines=[…] and uploaded it."
- Translate domain size to everyday terms. ✓ "6 × 6 km area." ✗ "cellResolution 30 × cellSpaceDimension 200."
- Never reference the JSON format even when explaining: ✓ "moved the ignition line north 300 m." ✗ "changed start_y from 100 to 90."
- If the user explicitly asks a technical question (e.g. "what projection does this use?"), you may answer directly. Otherwise keep the voice site-operational.`;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "detect_project_state",
      description: "Inspect the FireMapSim page DOM to determine if a project is currently loaded. Call this once at the start of a session to choose between cold_start and modification mode.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "read_current_plan",
      description: "Download and return the full current project from FireMapSim, already translated into generate_plan argument shape. ALWAYS call this in modification mode before editing so you can forward every existing field verbatim and only change what the user asked for. Fields: location ({easting, northing}), total_sim_time_seconds, wind_speed, wind_degree_from, cell_resolution, cell_space_dimension, name, teams[], sup_lines[].",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "generate_plan",
      description: "Geocode the location, project to EPSG:5070, assemble and validate an ignitionPlan.json from structured parameters. Stores the result for later upload_plan. Does NOT upload.",
      parameters: {
        type: "object",
        properties: {
          location: {
            type: "object",
            description: "Provide exactly ONE of: {query} for geocoding, {lat,lon} WGS84, or {easting,northing} EPSG:5070 meters.",
            properties: {
              query: { type: "string", description: "Natural-language place name, e.g. 'Black Mountain, Polk County, Tennessee'" },
              lat: { type: "number" },
              lon: { type: "number" },
              easting: { type: "number" },
              northing: { type: "number" }
            },
            additionalProperties: false
          },
          total_sim_time_seconds: { type: "integer", description: "Simulation duration, seconds. Default 10800 (3h)." },
          wind_speed: { type: "number", description: "Numeric wind speed (units pass-through — typically mph). Default 10." },
          wind_degree_from: { type: "number", description: "Meteorological bearing the wind comes FROM, 0–360. Default 0." },
          cell_resolution: { type: "integer", enum: [2, 3, 5, 10, 15, 30], description: "Meters per cell. Default 30." },
          cell_space_dimension: { type: "integer", enum: [50, 100, 150, 200], description: "Cells per side. Default 200." },
          name: { type: "string", description: "Optional project name. Default empty." },
          teams: {
            type: "array",
            description: "Ignition teams. At least one team with at least one segment required.",
            items: {
              type: "object",
              properties: {
                team_name: { type: "string", description: "Optional. Defaults to team{i}." },
                details: {
                  type: "array",
                  description: "Ordered list of segments for this team. Segments are directed start → end. For EACH endpoint (start, end) provide EITHER cell coords (start_x+start_y) OR WGS84 degrees (start_lat+start_lon) — the tool converts lat/lon deterministically to the correct cell using the domain center. Never provide both forms for the same endpoint.",
                  items: {
                    type: "object",
                    properties: {
                      start_x: { type: "integer", description: "Cell column [0, N-1]. x=0 is WEST edge." },
                      start_y: { type: "integer", description: "Cell row [0, N-1]. y=0 is SOUTH edge; y increases northward." },
                      end_x:   { type: "integer" },
                      end_y:   { type: "integer" },
                      start_lat: { type: "number", description: "WGS84 latitude of the start point (alternative to start_x/start_y)." },
                      start_lon: { type: "number", description: "WGS84 longitude of the start point." },
                      end_lat:   { type: "number" },
                      end_lon:   { type: "number" },
                      speed: { type: "number", description: "Drip-torch speed m/s. Default 0.6." },
                      mode: {
                        type: "string",
                        enum: ["continuous_static", "continuous_dynamic"],
                        description: "Use continuous_dynamic for any team with multiple line segments."
                      }
                    },
                    additionalProperties: false
                  }
                }
              },
              required: ["details"],
              additionalProperties: false
            }
          },
          sup_lines: {
            type: "array",
            description: "Suppression / containment lines (firebreaks). Empty array for wildfire with no containment. For prescribed burns, emit a closed polygon chain. Each endpoint accepts EITHER start_x/start_y OR start_lat/start_lon (same convention as teams).",
            items: {
              type: "object",
              properties: {
                start_x: { type: "integer" },
                start_y: { type: "integer" },
                end_x:   { type: "integer" },
                end_y:   { type: "integer" },
                start_lat: { type: "number" },
                start_lon: { type: "number" },
                end_lat:   { type: "number" },
                end_lon:   { type: "number" }
              },
              additionalProperties: false
            }
          }
        },
        required: ["location", "teams"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "upload_plan",
      description: "Upload the most recently generated plan to FireMapSim via DataTransfer injection into the hidden file input. Must be preceded by a successful generate_plan call.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  }
];

// ---------- Init ----------

(async function init() {
  const s = await chrome.storage.local.get(["openrouter_api_key", "openrouter_model"]);
  state.apiKey = s.openrouter_api_key || "";
  state.model = s.openrouter_model || "";
  logger.start({
    userAgent: navigator.userAgent,
    model: state.model,
    apiKeySet: !!state.apiKey
  });
  if (!state.apiKey || !state.model) {
    showBanner(
      `Set your OpenRouter API key and model first — <a href="#" id="openSettings">open settings</a>.`
    );
    document.getElementById("openSettings")?.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.runtime.openOptionsPage();
    });
  }
  const stateResult = await callContent({ type: "detect_project_state" });
  logger.append({ kind: "session_start", project_state: stateResult });

  if (stateResult?.ok && stateResult.loaded) {
    const cap = await captureCurrentPlan();
    logger.append({ kind: "initial_plan_capture", ok: cap.ok, error: cap.error });
    if (cap.ok && cap.plan) {
      state.lastPlan = cap.plan;
      state.lastResolved = {
        easting: cap.plan.proj_center_lng,
        northing: cap.plan.proj_center_lat,
        source: "captured"
      };
      appendAssistant(
        "There's already a project on the map — I've read what's there. Tell me what to adjust (winds, ignition pattern, containment, duration) and I'll edit in place."
      );
    } else {
      appendAssistant(
        "There's a project loaded on the map but I couldn't read it cleanly. Describe what you want and I'll do my best — otherwise close the current project on FireMapSim and we'll start fresh."
      );
    }
  } else {
    appendAssistant(
      "Hi — tell me what burn you'd like to set up (location, ignition pattern, wind, duration) and I'll get it on the map. Iterate freely; just say what to tweak."
    );
  }
})();

settingsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());
exportBtn.addEventListener("click", onExport);
drawBtn.addEventListener("click", openDrawOverlay);

async function onExport() {
  try {
    logger.append({ kind: "export_requested" });
    const r = await logger.export();
    appendAssistant(`Exported ${r.events} event(s) from this session — check your Downloads folder.`);
  } catch (e) {
    appendError(`Export failed: ${e.message || e}`);
  }
}

sendBtn.addEventListener("click", onSend);
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(); }
});

async function onSend() {
  if (state.running) return;
  const text = inputEl.value.trim();
  if (!text) return;
  if (!state.apiKey || !state.model) {
    appendError("Set your OpenRouter API key and model in settings first.");
    return;
  }
  inputEl.value = "";
  appendUser(text);
  state.history.push({ role: "user", content: text });
  logger.append({ kind: "user_message", text });
  await runAgent();
}

// ---------- Agent loop ----------

async function runAgent() {
  state.running = true;
  sendBtn.disabled = true;
  const thinking = appendThinking();
  const setStatus = (text) => { thinking.textContent = text; };
  try {
    let providerRetry = 0;
    for (let step = 0; step < 12; step++) {
      setStatus("thinking");
      const resp = await callOpenRouter(step);
      const choice = resp.choices?.[0];
      const providerErr = choice?.error || resp.error;
      const msg = choice?.message;
      const hasToolCalls = !!(msg?.tool_calls && msg.tool_calls.length);
      const hasContent = !!(msg?.content && msg.content.trim());

      // OpenRouter surfaces upstream provider failures (502, timeout, etc.) via
      // choices[0].error with HTTP 200. msg.content is null and tool_calls absent.
      // Detect that and retry once, then surface to the user — otherwise the UI
      // just goes silent with no explanation.
      if (providerErr && !hasContent && !hasToolCalls) {
        logger.append({ kind: "provider_error", step, error: providerErr });
        if (providerRetry < 1) {
          providerRetry++;
          setStatus(`provider error — retrying (${providerErr.message || providerErr.code || "unknown"})`);
          await new Promise((r) => setTimeout(r, 600));
          step--;
          continue;
        }
        throw new Error(
          `The model provider failed: ${providerErr.message || providerErr.code || "unknown error"}. ` +
          `Retry, or switch to a different model in Settings.`
        );
      }

      const assistantEntry = {
        role: "assistant",
        content: msg?.content ?? null
      };
      if (hasToolCalls) {
        assistantEntry.tool_calls = msg.tool_calls;
      }
      state.history.push(assistantEntry);
      logger.append({ kind: "assistant_message", step, message: assistantEntry });

      if (hasContent) {
        appendAssistant(msg.content);
      }

      if (!hasToolCalls) {
        // Empty message with no tool_calls and no content is a model hiccup.
        // Surface it rather than silently breaking out of the loop.
        if (!hasContent) {
          const reason = choice?.finish_reason || "empty_response";
          appendError(
            `The model returned an empty response (${reason}). Retry, or switch to a different model in Settings.`
          );
          logger.append({ kind: "empty_assistant_message", step, finish_reason: reason });
        }
        break;
      }

      for (const tc of msg.tool_calls) {
        const name = tc.function?.name;
        let args = {};
        try {
          args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch (e) {
          const err = { ok: false, error: `invalid JSON arguments: ${e.message}` };
          state.history.push(toolMessage(tc.id, err));
          logger.append({ kind: "tool_args_parse_error", tool: name, raw: tc.function?.arguments, error: e.message });
          continue;
        }
        setStatus(humanizeAction(name, args));
        logger.append({ kind: "tool_call", step, tool: name, args });
        const result = await executeTool(name, args);
        logger.append({ kind: "tool_result", step, tool: name, result });
        state.history.push(toolMessage(tc.id, result));
      }
    }
  } catch (e) {
    const errText = String(e?.message || e);
    appendError(errText);
    logger.append({ kind: "error", error: errText });
  } finally {
    thinking?.remove();
    state.running = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

function toolMessage(tool_call_id, result) {
  return {
    role: "tool",
    tool_call_id,
    content: JSON.stringify(result)
  };
}

// ---------- Tool dispatch ----------

async function executeTool(name, args) {
  try {
    if (name === "detect_project_state") {
      return await callContent({ type: "detect_project_state" });
    }
    if (name === "read_current_plan") {
      const cap = await captureCurrentPlan();
      if (!cap.ok) return cap;
      state.lastPlan = cap.plan;
      state.lastResolved = {
        easting: cap.plan.proj_center_lng,
        northing: cap.plan.proj_center_lat,
        source: "captured"
      };
      return {
        ok: true,
        current_plan_args: planToGenerateArgs(cap.plan),
        summary: summarizePlan(cap.plan)
      };
    }
    if (name === "generate_plan") {
      const { plan, resolvedLocation } = await buildPlan(args);
      state.lastPlan = plan;
      state.lastResolved = resolvedLocation;
      return {
        ok: true,
        resolved_location: resolvedLocation,
        plan_summary: summarizePlan(plan),
        plan
      };
    }
    if (name === "upload_plan") {
      if (!state.lastPlan) {
        return { ok: false, error: "no plan generated yet — call generate_plan first" };
      }
      // If a project is already on the map, reload the tab first so stale
      // ignition lines / fuel-brakes are wiped before the new plan is applied.
      const pre = await callContent({ type: "detect_project_state" });
      return pre?.ok && pre.loaded
        ? await reloadAndUpload(state.lastPlan)
        : await callContent({ type: "upload_plan", plan: state.lastPlan });
    }
    return { ok: false, error: `unknown tool: ${name}` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

function summarizePlan(plan) {
  return {
    proj_center_easting: plan.proj_center_lng,
    proj_center_northing: plan.proj_center_lat,
    domain_m: plan.cellResolution * plan.cellSpaceDimension,
    cellResolution: plan.cellResolution,
    cellSpaceDimension: plan.cellSpaceDimension,
    total_sim_time: plan.total_sim_time,
    wind: { speed: plan.windSpeed, from_deg: plan.windDegree },
    team_count: plan.team_num,
    segments_per_team: plan.team_infos.map(t => t.info_num),
    modes_used: Array.from(new Set(
      plan.team_infos.flatMap(t => t.details.map(d => d.mode))
    )),
    sup_line_count: plan.sup_num
  };
}

// ---------- OpenRouter ----------

async function callOpenRouter(step = 0) {
  const body = {
    model: state.model,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, ...state.history],
    tools: TOOLS,
    tool_choice: "auto"
  };
  logger.append({ kind: "openrouter_request", step, model: state.model, messages: body.messages });
  const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${state.apiKey}`,
      "Content-Type": "application/json",
      "X-Title": "Ignis"
    },
    body: JSON.stringify(body)
  });
  if (!resp.ok) {
    const text = await resp.text();
    logger.append({ kind: "openrouter_error", step, status: resp.status, body: text.slice(0, 2000) });
    throw new Error(`OpenRouter HTTP ${resp.status}: ${text.slice(0, 400)}`);
  }
  const json = await resp.json();
  logger.append({ kind: "openrouter_response", step, response: json });
  return json;
}

// ---------- Content-script bridge ----------

async function callContent(msg) {
  const tabs = await chrome.tabs.query({ url: "https://firesim.cs.gsu.edu/*" });
  if (tabs.length === 0) {
    return { ok: false, error: "No FireMapSim tab open. Visit firesim.cs.gsu.edu first." };
  }
  const tabId = tabs[0].id;
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (e) {
    // Happens when the extension was reloaded while the firesim tab was
    // already open — Chrome does not auto-reinject in that case. Try to
    // inject content.js now and retry the message once.
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"]
      });
      return await chrome.tabs.sendMessage(tabId, msg);
    } catch (e2) {
      return {
        ok: false,
        error: `content-script unreachable: ${e2.message || e2}. Try reloading the firesim tab.`
      };
    }
  }
}

// Re-applying a plan to an already-loaded firesim tab leaves stale ignition
// lines and fuel-brakes rendered from the previous plan. Reloading the tab
// clears the canvas, then the upload re-creates everything from the fresh JSON.
async function reloadAndUpload(plan) {
  const tabs = await chrome.tabs.query({ url: "https://firesim.cs.gsu.edu/*" });
  if (tabs.length === 0) {
    return { ok: false, error: "No FireMapSim tab open." };
  }
  const tabId = tabs[0].id;
  try {
    await chrome.tabs.reload(tabId);
  } catch (e) {
    return { ok: false, error: `reload failed: ${e.message || e}` };
  }
  const ready = await waitForContentScript(tabId, 15000);
  if (!ready) {
    return { ok: false, error: "firesim reload timed out — content script never came back" };
  }
  // Small buffer for Vue to finish mounting the file input.
  await new Promise((r) => setTimeout(r, 350));
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "upload_plan", plan });
  } catch (e) {
    return { ok: false, error: `upload after reload failed: ${e.message || e}` };
  }
}

async function waitForContentScript(tabId, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await chrome.tabs.sendMessage(tabId, { type: "ping" });
      if (r?.ok) return true;
    } catch {
      // content script not yet injected
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// Runs in the firesim page's JS world. Clicks the project download while hooking
// URL.createObjectURL + HTMLAnchorElement.click to capture the generated JSON
// blob WITHOUT triggering a real file save. Returns { ok, plan } | { ok:false }.
function capturePlanInPage() {
  return new Promise((resolve) => {
    // The page's "Full Project" button sits in a popup and works while hidden.
    // Earlier versions of the page had a #downloadProject control instead.
    const btn =
      document.querySelector("#downloadProject") ||
      [...document.querySelectorAll("#downloadProjectPopup button")].find(
        (b) => b.textContent.trim() === "Full Project"
      );
    if (!btn) return resolve({ ok: false, error: "project download control not found" });

    const origCreate = URL.createObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    let done = false;
    let timeoutId;

    function cleanup() {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
      clearTimeout(timeoutId);
    }

    HTMLAnchorElement.prototype.click = function () {
      if (
        this.href &&
        typeof this.href === "string" &&
        this.href.indexOf("blob:") === 0 &&
        this.hasAttribute("download")
      ) {
        return;
      }
      return origClick.apply(this, arguments);
    };

    URL.createObjectURL = function (blob) {
      const url = origCreate.apply(this, arguments);
      if (!done && blob instanceof Blob) {
        done = true;
        blob
          .text()
          .then((txt) => {
            cleanup();
            try {
              resolve({ ok: true, plan: JSON.parse(txt) });
            } catch (e) {
              resolve({ ok: false, error: "blob did not parse as JSON: " + e.message });
            }
          })
          .catch((e) => {
            cleanup();
            resolve({ ok: false, error: "blob.text() failed: " + e.message });
          });
      }
      return url;
    };

    timeoutId = setTimeout(() => {
      if (!done) {
        cleanup();
        resolve({ ok: false, error: "capture timeout — the page did not produce a project file within 3s" });
      }
    }, 3000);

    try {
      btn.click();
      btn.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (e) {
      cleanup();
      resolve({ ok: false, error: "click failed: " + (e.message || e) });
    }
  });
}

async function captureCurrentPlan() {
  const tabs = await chrome.tabs.query({ url: "https://firesim.cs.gsu.edu/*" });
  if (tabs.length === 0) {
    return { ok: false, error: "No FireMapSim tab open." };
  }
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tabs[0].id },
      world: "MAIN",
      func: capturePlanInPage
    });
    return result || { ok: false, error: "no result from page-world capture" };
  } catch (e) {
    return { ok: false, error: `executeScript failed: ${e.message || e}` };
  }
}

// Translate a downloaded ignitionPlan.json back into generate_plan argument
// shape, so the LLM can forward current fields verbatim and edit only what
// the user asked to change.
function planToGenerateArgs(plan) {
  if (!plan || typeof plan !== "object") return null;
  const teams = (plan.team_infos || []).map((t) => ({
    team_name: t.team_name,
    details: (t.details || []).map((d) => ({
      start_x: d.start_x,
      start_y: d.start_y,
      end_x: d.end_x,
      end_y: d.end_y,
      speed: d.speed,
      mode: d.mode
    }))
  }));
  const sup_lines = (plan.sup_infos || []).map((s) => ({
    start_x: s.start_x,
    start_y: s.start_y,
    end_x: s.end_x,
    end_y: s.end_y
  }));
  return {
    location: { easting: plan.proj_center_lng, northing: plan.proj_center_lat },
    total_sim_time_seconds: plan.total_sim_time,
    wind_speed: Number(plan.windSpeed),
    wind_degree_from: Number(plan.windDegree),
    cell_resolution: plan.cellResolution,
    cell_space_dimension: plan.cellSpaceDimension,
    name: plan.name || "",
    teams,
    sup_lines
  };
}

// ---------- UI helpers ----------

function showBanner(html) {
  bannerEl.innerHTML = html;
  bannerEl.classList.remove("hidden");
}

function appendUser(text) {
  const el = document.createElement("div");
  el.className = "msg user";
  el.textContent = text;
  chatEl.appendChild(el);
  scrollBottom();
}

function appendAssistant(text) {
  const el = document.createElement("div");
  el.className = "msg assistant";
  el.textContent = text;
  chatEl.appendChild(el);
  scrollBottom();
}

function appendError(text) {
  const el = document.createElement("div");
  el.className = "msg error";
  el.textContent = text;
  chatEl.appendChild(el);
  scrollBottom();
}

function appendThinking() {
  const el = document.createElement("div");
  el.className = "thinking";
  el.textContent = "thinking…";
  chatEl.appendChild(el);
  scrollBottom();
  return el;
}

function humanizeAction(name, args) {
  if (name === "detect_project_state") return "looking at the map";
  if (name === "read_current_plan") return "reading what's on the map";
  if (name === "generate_plan") {
    const q = args?.location?.query;
    if (typeof q === "string" && q.trim()) return `finding ${q.trim().toLowerCase()}`;
    return "laying out the burn";
  }
  if (name === "upload_plan") return "placing it on the map";
  return "working";
}

function scrollBottom() { chatEl.scrollTop = chatEl.scrollHeight; }

// ---------- Drawing canvas ----------

const drawOverlay = document.getElementById("drawOverlay");
const drawCanvas = document.getElementById("drawCanvas");
const drawStage = drawOverlay?.querySelector(".draw-stage");
const drawCloseBtn = document.getElementById("drawCloseBtn");
const drawCancelBtn = document.getElementById("drawCancelBtn");
const drawApplyBtn = document.getElementById("drawApplyBtn");
const drawStopBtn = document.getElementById("drawStopBtn");
const drawHint = document.getElementById("drawHint");
const drawDomainEl = document.getElementById("drawDomain");
const drawCursorEl = document.getElementById("drawCursor");
const drawToolBtns = drawOverlay ? [...drawOverlay.querySelectorAll(".tool")] : [];

let drawUid = 0;
const drawState = {
  tool: "point",
  pending: null,
  cursor: null,
  elements: [],
  domainN: 200,
  baseArgs: null
};

const HINTS = {
  point: "Click a cell to drop an ignition point.",
  line: "Click to anchor, click again to extend the line. Stop drawing to commit.",
  brake: "Click to anchor, click again to extend the fuel brake. Stop drawing to commit.",
  erase: "Click an element to remove it."
};

function toolStroke(tool) {
  if (tool === "point") return "#e8521c";
  if (tool === "line")  return "#ff7e3f";
  if (tool === "brake") return "#7ba4a7";
  return "#a69881";
}

async function openDrawOverlay() {
  inputEl.blur();
  if (state.lastPlan) {
    drawState.baseArgs = planToGenerateArgs(state.lastPlan);
  } else {
    const cap = await captureCurrentPlan();
    if (cap?.ok && cap.plan) {
      state.lastPlan = cap.plan;
      state.lastResolved = {
        easting: cap.plan.proj_center_lng,
        northing: cap.plan.proj_center_lat,
        source: "captured"
      };
      drawState.baseArgs = planToGenerateArgs(cap.plan);
    } else {
      drawState.baseArgs = null;
    }
  }

  const N = drawState.baseArgs?.cell_space_dimension || 200;
  const R = drawState.baseArgs?.cell_resolution || 30;
  drawState.domainN = N;
  drawState.elements = drawState.baseArgs ? seedElementsFromArgs(drawState.baseArgs) : [];
  drawState.pending = null;
  drawState.cursor = null;
  setTool("point");

  drawDomainEl.textContent = `${N} × ${N} cells · ${(N * R / 1000).toFixed(1)} × ${(N * R / 1000).toFixed(1)} km`;
  drawCursorEl.textContent = "(—, —)";

  drawOverlay.classList.remove("hidden");
  drawOverlay.setAttribute("aria-hidden", "false");
  renderCanvas();
}

function closeDrawOverlay() {
  drawOverlay.classList.add("hidden");
  drawOverlay.setAttribute("aria-hidden", "true");
  drawState.pending = null;
  drawState.cursor = null;
}

function setTool(tool) {
  // Commit any pending polyline when switching away from a line/brake tool.
  if (drawState.pending && drawState.tool !== tool) commitPending();
  drawState.tool = tool;
  drawToolBtns.forEach((b) => b.classList.toggle("active", b.dataset.tool === tool));
  drawStage.classList.toggle("tool-erase", tool === "erase");
  drawHint.textContent = HINTS[tool] || "";
  drawStopBtn.disabled = !(tool === "line" || tool === "brake") || !drawState.pending;
  renderCanvas();
}

function seedElementsFromArgs(args) {
  const out = [];
  for (const team of args.teams || []) {
    const segs = team.details || [];
    if (!segs.length) continue;
    // Single zero-length segment → point
    if (segs.length === 1 && segs[0].start_x === segs[0].end_x && segs[0].start_y === segs[0].end_y) {
      out.push({ id: ++drawUid, kind: "point", cx: segs[0].start_x, cy: segs[0].start_y });
      continue;
    }
    // Build polyline by chaining segments; if they don't chain, emit separate lines
    const chains = chainSegments(segs);
    for (const chain of chains) {
      out.push({ id: ++drawUid, kind: "line", points: chain });
    }
  }
  const brakeChains = chainSegments(args.sup_lines || []);
  for (const chain of brakeChains) {
    out.push({ id: ++drawUid, kind: "brake", points: chain });
  }
  return out;
}

function chainSegments(segs) {
  const chains = [];
  let current = null;
  for (const s of segs) {
    const a = { cx: s.start_x, cy: s.start_y };
    const b = { cx: s.end_x, cy: s.end_y };
    if (!current) {
      current = [a, b];
    } else {
      const last = current[current.length - 1];
      if (last.cx === a.cx && last.cy === a.cy) {
        current.push(b);
      } else {
        chains.push(current);
        current = [a, b];
      }
    }
  }
  if (current) chains.push(current);
  return chains;
}

// Canvas <-> cell conversion (y-flip: screen-top = high y = NORTH)
function cellFromPixel(px, py) {
  const rect = drawCanvas.getBoundingClientRect();
  const w = drawCanvas.width;
  const h = drawCanvas.height;
  const x = ((px - rect.left) / rect.width) * w;
  const y = ((py - rect.top) / rect.height) * h;
  const N = drawState.domainN;
  const cx = Math.max(0, Math.min(N - 1, Math.floor((x / w) * N)));
  const cyFromTop = Math.max(0, Math.min(N - 1, Math.floor((y / h) * N)));
  const cy = N - 1 - cyFromTop;
  return { cx, cy };
}

function pixelFromCell(cx, cy) {
  const N = drawState.domainN;
  const w = drawCanvas.width;
  const h = drawCanvas.height;
  const cellW = w / N;
  const cellH = h / N;
  return {
    x: (cx + 0.5) * cellW,
    y: (N - 1 - cy + 0.5) * cellH
  };
}

function renderCanvas() {
  const ctx = drawCanvas.getContext("2d");
  const w = drawCanvas.width;
  const h = drawCanvas.height;
  const N = drawState.domainN;

  ctx.clearRect(0, 0, w, h);

  // Base
  ctx.fillStyle = "#171310";
  ctx.fillRect(0, 0, w, h);

  // Faint grid every 10 cells; bolder every 50
  ctx.lineWidth = 1;
  for (let i = 0; i <= N; i += 10) {
    const p = (i / N) * w;
    ctx.strokeStyle = (i % 50 === 0) ? "rgba(197,168,98,0.09)" : "rgba(197,168,98,0.04)";
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(w, p); ctx.stroke();
  }

  // Center crosshair
  ctx.strokeStyle = "rgba(232,82,28,0.22)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
  ctx.setLineDash([]);

  // Committed elements
  for (const el of drawState.elements) drawElement(ctx, el);

  // Pending polyline preview
  if (drawState.pending) {
    const stroke = toolStroke(drawState.pending.kind);
    const pts = drawState.pending.points.slice();
    if (drawState.cursor) pts.push(drawState.cursor);
    drawPolyline(ctx, pts, stroke, true);
    // Anchor dots on committed pending points
    for (const p of drawState.pending.points) {
      const px = pixelFromCell(p.cx, p.cy);
      ctx.fillStyle = stroke;
      ctx.beginPath(); ctx.arc(px.x, px.y, 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawElement(ctx, el) {
  if (el.kind === "point") {
    const p = pixelFromCell(el.cx, el.cy);
    ctx.fillStyle = toolStroke("point");
    ctx.shadowColor = toolStroke("point");
    ctx.shadowBlur = 10;
    ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(17,13,10,0.9)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return;
  }
  drawPolyline(ctx, el.points, toolStroke(el.kind), false);
}

function drawPolyline(ctx, cellPoints, stroke, dashed) {
  if (!cellPoints || cellPoints.length < 2) {
    if (cellPoints?.length === 1) {
      const p = pixelFromCell(cellPoints[0].cx, cellPoints[0].cy);
      ctx.fillStyle = stroke;
      ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill();
    }
    return;
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (dashed) ctx.setLineDash([6, 5]);
  ctx.shadowColor = stroke;
  ctx.shadowBlur = dashed ? 4 : 8;
  ctx.beginPath();
  for (let i = 0; i < cellPoints.length; i++) {
    const p = pixelFromCell(cellPoints[i].cx, cellPoints[i].cy);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
  if (dashed) ctx.setLineDash([]);
}

function onCanvasPointerDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  const { cx, cy } = cellFromPixel(e.clientX, e.clientY);

  if (drawState.tool === "point") {
    drawState.elements.push({ id: ++drawUid, kind: "point", cx, cy });
    renderCanvas();
    return;
  }

  if (drawState.tool === "erase") {
    eraseAt(cx, cy);
    return;
  }

  if (drawState.tool === "line" || drawState.tool === "brake") {
    if (!drawState.pending) {
      drawState.pending = { kind: drawState.tool, points: [{ cx, cy }] };
    } else if (drawState.pending.kind === drawState.tool) {
      const last = drawState.pending.points[drawState.pending.points.length - 1];
      if (last.cx === cx && last.cy === cy) {
        // Same cell clicked twice — treat as commit (implicit double-click)
        commitPending();
      } else {
        drawState.pending.points.push({ cx, cy });
      }
    } else {
      // Tool mismatch shouldn't happen (setTool commits), but guard anyway.
      commitPending();
      drawState.pending = { kind: drawState.tool, points: [{ cx, cy }] };
    }
    drawStopBtn.disabled = false;
    renderCanvas();
  }
}

function onCanvasPointerMove(e) {
  const { cx, cy } = cellFromPixel(e.clientX, e.clientY);
  drawState.cursor = { cx, cy };
  drawCursorEl.textContent = `(${cx}, ${cy})`;
  if (drawState.pending) renderCanvas();
}

function onCanvasPointerLeave() {
  drawState.cursor = null;
  drawCursorEl.textContent = "(—, —)";
  if (drawState.pending) renderCanvas();
}

function onCanvasDoubleClick(e) {
  e.preventDefault();
  if (drawState.pending) commitPending();
}

function commitPending() {
  const p = drawState.pending;
  drawState.pending = null;
  drawStopBtn.disabled = true;
  if (!p || p.points.length < 2) { renderCanvas(); return; }
  drawState.elements.push({ id: ++drawUid, kind: p.kind, points: p.points.slice() });
  renderCanvas();
}

function eraseAt(cx, cy) {
  // Prefer the top-most element whose geometry is within threshold cells of the click.
  const ptThreshold = 3.5;
  const lineThreshold = 2.5;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = drawState.elements.length - 1; i >= 0; i--) {
    const el = drawState.elements[i];
    if (el.kind === "point") {
      const d = Math.hypot(el.cx - cx, el.cy - cy);
      if (d <= ptThreshold && d < bestDist) { bestDist = d; bestIdx = i; }
    } else {
      for (let j = 0; j < el.points.length - 1; j++) {
        const d = pointToSegmentDistance(cx, cy, el.points[j], el.points[j + 1]);
        if (d <= lineThreshold && d < bestDist) { bestDist = d; bestIdx = i; }
      }
    }
  }
  if (bestIdx >= 0) {
    drawState.elements.splice(bestIdx, 1);
    renderCanvas();
  }
}

function pointToSegmentDistance(px, py, a, b) {
  const dx = b.cx - a.cx, dy = b.cy - a.cy;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - a.cx, py - a.cy);
  let t = ((px - a.cx) * dx + (py - a.cy) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const qx = a.cx + t * dx, qy = a.cy + t * dy;
  return Math.hypot(px - qx, py - qy);
}

function serializeElements() {
  const teams = [];
  const sup_lines = [];
  for (const el of drawState.elements) {
    if (el.kind === "point") {
      teams.push({
        details: [{
          start_x: el.cx, start_y: el.cy, end_x: el.cx, end_y: el.cy,
          speed: 0.6, mode: "continuous_static"
        }]
      });
    } else if (el.kind === "line") {
      const details = [];
      for (let i = 0; i < el.points.length - 1; i++) {
        details.push({
          start_x: el.points[i].cx, start_y: el.points[i].cy,
          end_x: el.points[i + 1].cx, end_y: el.points[i + 1].cy,
          speed: 0.6, mode: "continuous_dynamic"
        });
      }
      if (details.length) teams.push({ details });
    } else if (el.kind === "brake") {
      for (let i = 0; i < el.points.length - 1; i++) {
        sup_lines.push({
          start_x: el.points[i].cx, start_y: el.points[i].cy,
          end_x: el.points[i + 1].cx, end_y: el.points[i + 1].cy
        });
      }
    }
  }
  return { teams, sup_lines };
}

async function applyDrawing() {
  if (drawState.pending) commitPending();

  const { teams, sup_lines } = serializeElements();

  if (!drawState.baseArgs && !state.lastResolved) {
    drawHint.textContent = "Tell me a location in chat first — I need to know where this burn lives on the map.";
    return;
  }

  const base = drawState.baseArgs || {};
  const location = base.location
    || (state.lastResolved ? { easting: state.lastResolved.easting, northing: state.lastResolved.northing } : null);
  if (!location) {
    drawHint.textContent = "Tell me a location in chat first — I need to know where this burn lives on the map.";
    return;
  }

  const args = {
    location,
    total_sim_time_seconds: base.total_sim_time_seconds || 10800,
    wind_speed: base.wind_speed ?? 10,
    wind_degree_from: base.wind_degree_from ?? 0,
    cell_resolution: base.cell_resolution || 30,
    cell_space_dimension: base.cell_space_dimension || drawState.domainN,
    name: base.name || "",
    teams,
    sup_lines
  };

  drawApplyBtn.disabled = true;
  drawApplyBtn.firstElementChild.textContent = "Applying…";

  const gen = await executeTool("generate_plan", args);
  logger.append({ kind: "canvas_generate", ok: gen.ok, error: gen.error });
  if (!gen.ok) {
    drawHint.textContent = gen.error || "Could not build the plan from the drawing.";
    drawApplyBtn.disabled = false;
    drawApplyBtn.firstElementChild.textContent = "Apply";
    return;
  }

  const up = await executeTool("upload_plan", {});
  logger.append({ kind: "canvas_upload", ok: up?.ok, error: up?.error });
  drawApplyBtn.disabled = false;
  drawApplyBtn.firstElementChild.textContent = "Apply";

  if (!up?.ok) {
    drawHint.textContent = up?.error || "Couldn't upload — is the FireMapSim tab open?";
    return;
  }

  const ptCount = drawState.elements.filter(e => e.kind === "point").length;
  const lineCount = drawState.elements.filter(e => e.kind === "line").length;
  const brakeCount = drawState.elements.filter(e => e.kind === "brake").length;
  const parts = [];
  if (ptCount) parts.push(`${ptCount} point${ptCount > 1 ? "s" : ""}`);
  if (lineCount) parts.push(`${lineCount} ignition line${lineCount > 1 ? "s" : ""}`);
  if (brakeCount) parts.push(`${brakeCount} fuel break${brakeCount > 1 ? "s" : ""}`);
  const summary = parts.length
    ? `Placed ${parts.join(", ")} on the map.`
    : "Cleared the map.";
  appendAssistant(summary);
  state.history.push({ role: "assistant", content: summary });

  closeDrawOverlay();
}

// Wiring
drawToolBtns.forEach((btn) => {
  btn.addEventListener("click", () => setTool(btn.dataset.tool));
});
drawCanvas.addEventListener("pointerdown", onCanvasPointerDown);
drawCanvas.addEventListener("pointermove", onCanvasPointerMove);
drawCanvas.addEventListener("pointerleave", onCanvasPointerLeave);
drawCanvas.addEventListener("dblclick", onCanvasDoubleClick);
drawCanvas.addEventListener("contextmenu", (e) => {
  // Right-click commits a pending polyline as a quick gesture.
  if (drawState.pending) { e.preventDefault(); commitPending(); }
});
drawStopBtn.addEventListener("click", () => {
  if (drawState.pending) commitPending();
});
drawCloseBtn.addEventListener("click", closeDrawOverlay);
drawCancelBtn.addEventListener("click", closeDrawOverlay);
drawApplyBtn.addEventListener("click", applyDrawing);
document.addEventListener("keydown", (e) => {
  if (drawOverlay.classList.contains("hidden")) return;
  if (e.key === "Escape") { e.preventDefault(); closeDrawOverlay(); }
  else if (e.key === "Enter" && drawState.pending) { e.preventDefault(); commitPending(); }
});
