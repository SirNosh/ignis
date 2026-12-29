// Plan assembly + validation for FireMapSim's ignitionPlan.json.
// The LLM never writes that file itself; it passes structured args here.

import { wgs84ToAlbers } from "./proj.js";

// Resolve a WGS84 (lat, lon) to an integer cell (col, row) inside the domain.
// cx, cy are the EPSG:5070 easting/northing of the domain center.
// N is cellSpaceDimension; R is cellResolution (meters/cell).
// FireMapSim counts rows from the south: y=0 is the SOUTH edge, y=N-1 the NORTH.
// Throws if the point falls outside the domain rather than silently clipping —
// clipping would let a user ignite at a point that isn't where they said.
function latLonToCell(lat, lon, cx, cy, N, R, label) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error(`${label}: lat/lon must be finite numbers`);
  }
  const [px, py] = wgs84ToAlbers(lat, lon);
  const half = (N * R) / 2;
  const col = Math.floor((px - (cx - half)) / R);
  const row = Math.floor((py - (cy - half)) / R);
  if (col < 0 || col > N - 1 || row < 0 || row > N - 1) {
    const sideKm = (N * R) / 1000;
    throw new Error(
      `${label}: WGS84 (${lat}, ${lon}) → cell (${col}, ${row}) lies outside ` +
      `the ${sideKm} km domain. Move the domain center (location) or widen ` +
      `the domain (cell_resolution × cell_space_dimension).`
    );
  }
  return [col, row];
}

// Resolve either cell or lat/lon form for a segment endpoint ("start" | "end").
// ep is the raw object, ctx carries { cx, cy, N, R }.
function resolveEndpoint(ep, prefix, ctx, label) {
  const xk = `${prefix}_x`, yk = `${prefix}_y`;
  const latk = `${prefix}_lat`, lonk = `${prefix}_lon`;
  const hasCell = Number.isFinite(ep[xk]) && Number.isFinite(ep[yk]);
  const hasGeo = Number.isFinite(ep[latk]) && Number.isFinite(ep[lonk]);
  if (hasCell && hasGeo) {
    throw new Error(
      `${label}: provide either ${xk}/${yk} OR ${latk}/${lonk}, not both`
    );
  }
  if (hasCell) {
    const x = validateCellValue(ep[xk], xk, ctx.N, label);
    const y = validateCellValue(ep[yk], yk, ctx.N, label);
    return { x, y };
  }
  if (hasGeo) {
    const [x, y] = latLonToCell(ep[latk], ep[lonk], ctx.cx, ctx.cy, ctx.N, ctx.R, label);
    return { x, y };
  }
  throw new Error(
    `${label}: provide either ${xk}+${yk} (cell coords) or ${latk}+${lonk} (WGS84 degrees)`
  );
}

const ALLOWED_CELL_RES = new Set([2, 3, 5, 10, 15, 30]);
const ALLOWED_CELL_DIM = new Set([50, 100, 150, 200]);
const ALLOWED_MODES = new Set(["continuous_static", "continuous_dynamic"]);

// Geocode via OpenStreetMap Nominatim. Returns { lat, lon, display_name }.
export async function geocode(query) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  const resp = await fetch(url.toString(), {
    headers: { "Accept": "application/json" }
  });
  if (!resp.ok) throw new Error(`Nominatim HTTP ${resp.status}`);
  const arr = await resp.json();
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new Error(`No geocoding result for "${query}"`);
  }
  const hit = arr[0];
  return {
    lat: parseFloat(hit.lat),
    lon: parseFloat(hit.lon),
    display_name: hit.display_name
  };
}

// Resolve a location spec to EPSG:5070 (easting, northing) in meters.
// Accepts:
//   { query: "..." }
//   { lat: ..., lon: ... }      (WGS84)
//   { easting: ..., northing: ... }   (EPSG:5070, pass-through)
export async function resolveLocation(loc) {
  if (!loc || typeof loc !== "object") {
    throw new Error("location must be an object");
  }
  if (typeof loc.easting === "number" && typeof loc.northing === "number") {
    return {
      easting: loc.easting,
      northing: loc.northing,
      source: "direct"
    };
  }
  let lat, lon, display_name;
  if (typeof loc.lat === "number" && typeof loc.lon === "number") {
    lat = loc.lat; lon = loc.lon; display_name = `${lat}, ${lon}`;
  } else if (typeof loc.query === "string" && loc.query.trim()) {
    const geo = await geocode(loc.query);
    lat = geo.lat; lon = geo.lon; display_name = geo.display_name;
  } else {
    throw new Error(
      "location must provide one of: {query}, {lat,lon}, or {easting,northing}"
    );
  }
  const [x, y] = wgs84ToAlbers(lat, lon);
  return {
    easting: x,
    northing: y,
    wgs84: { lat, lon },
    display_name,
    source: loc.query ? "geocode" : "wgs84"
  };
}

// Build and validate a full ignitionPlan.json object from structured args.
// Throws on invalid input. Returns the validated plan object.
export async function buildPlan(args) {
  const a = args || {};

  const cellResolution = intDefault(a.cell_resolution, 30);
  if (!ALLOWED_CELL_RES.has(cellResolution)) {
    throw new Error(
      `cell_resolution must be one of ${[...ALLOWED_CELL_RES].join(", ")}`
    );
  }
  const cellSpaceDimension = intDefault(a.cell_space_dimension, 200);
  if (!ALLOWED_CELL_DIM.has(cellSpaceDimension)) {
    throw new Error(
      `cell_space_dimension must be one of ${[...ALLOWED_CELL_DIM].join(", ")}`
    );
  }

  const totalSimTime = intDefault(a.total_sim_time_seconds, 10800);
  if (totalSimTime <= 0) throw new Error("total_sim_time_seconds must be > 0");

  const windSpeed = numDefault(a.wind_speed, 10);
  const windDegree = numDefault(a.wind_degree_from, 0);

  // FireMapSim saves UI-edited wind values as strings, so emit strings too.
  const windSpeedStr = String(windSpeed);
  const windDegreeStr = String(windDegree);

  // Location -> EPSG:5070
  const resolved = await resolveLocation(a.location);
  const ctx = {
    cx: resolved.easting,
    cy: resolved.northing,
    N: cellSpaceDimension,
    R: cellResolution
  };

  // Teams
  const teamsIn = Array.isArray(a.teams) ? a.teams : [];
  if (teamsIn.length === 0) {
    throw new Error("at least one team with at least one segment is required");
  }
  const team_infos = teamsIn.map((t, ti) => {
    const details = Array.isArray(t.details) ? t.details : [];
    if (details.length === 0) {
      throw new Error(`team ${ti} has no details[]`);
    }

    const resolvedDetails = details.map((d, di) => {
      const label = `team ${ti} detail ${di}`;
      const s = resolveEndpoint(d, "start", ctx, `${label} start`);
      const e = resolveEndpoint(d, "end",   ctx, `${label} end`);
      return { raw: d, s, e };
    });

    const hasMultipleLines =
      resolvedDetails.filter(({ s, e }) => !(s.x === e.x && s.y === e.y)).length > 1;

    const validated = resolvedDetails.map(({ raw: d, s, e }, di) => {
      let mode = d.mode;
      if (!mode) {
        // Multi-line teams need continuous_dynamic (see the check below).
        mode = hasMultipleLines ? "continuous_dynamic" : "continuous_static";
      }
      if (!ALLOWED_MODES.has(mode)) {
        throw new Error(
          `team ${ti} detail ${di}: mode must be one of ${[...ALLOWED_MODES].join(", ")}`
        );
      }
      const speed = numDefault(d.speed, 0.6);
      return {
        type: "segment",
        start_x: s.x, start_y: s.y, end_x: e.x, end_y: e.y,
        speed,
        mode,
        distance: null
      };
    });

    // With continuous_static, only the first line of a multi-line team ignites.
    // Refuse that combination instead of letting lines disappear silently.
    if (hasMultipleLines && validated.some(d => d.mode === "continuous_static")) {
      throw new Error(
        `team ${ti}: multi-line segments require mode="continuous_dynamic" ` +
        `(continuous_static silently drops all but the first line)`
      );
    }

    return {
      team_name: t.team_name || `team${ti}`,
      info_num: validated.length,
      details: validated
    };
  });

  // Suppression lines
  const supIn = Array.isArray(a.sup_lines) ? a.sup_lines : [];
  const sup_infos = supIn.map((sup, i) => {
    const label = `sup_lines[${i}]`;
    const s = resolveEndpoint(sup, "start", ctx, `${label} start`);
    const e = resolveEndpoint(sup, "end",   ctx, `${label} end`);
    return {
      type: "supLine",
      start_x: s.x, start_y: s.y, end_x: e.x, end_y: e.y
    };
  });

  const plan = {
    name: typeof a.name === "string" ? a.name : "",
    info_type: "simulation",
    team_num: team_infos.length,
    total_sim_time: totalSimTime,
    windSpeed: windSpeedStr,
    windDegree: windDegreeStr,
    team_infos,
    sup_infos,
    proj_center_lng: resolved.easting,   // misnamed by the format: easting
    proj_center_lat: resolved.northing,  // misnamed by the format: northing
    fuel_data_adjusted: [],
    customizedFuelGrid: "",
    slope_data_adjusted: [],
    aspect_data_adjusted: [],
    cellResolution,
    cellSpaceDimension,
    cellSpaceDimensionLat: cellSpaceDimension,
    customized_cell_state: [],
    sup_num: sup_infos.length
  };

  validatePlan(plan);

  return { plan, resolvedLocation: resolved };
}

export function validatePlan(plan) {
  if (plan.team_num !== plan.team_infos.length) {
    throw new Error("team_num does not match team_infos length");
  }
  if (plan.sup_num !== plan.sup_infos.length) {
    throw new Error("sup_num does not match sup_infos length");
  }
  for (let i = 0; i < plan.team_infos.length; i++) {
    const t = plan.team_infos[i];
    if (t.info_num !== t.details.length) {
      throw new Error(`team_infos[${i}].info_num != details length`);
    }
  }
  return true;
}

function validateCellValue(v, name, N, label) {
  if (!Number.isInteger(v)) {
    throw new Error(`${label}: ${name} must be integer, got ${v}`);
  }
  if (v < 0 || v > N - 1) {
    throw new Error(`${label}: ${name}=${v} out of [0, ${N - 1}]`);
  }
  return v;
}

function intDefault(v, d) {
  if (v === undefined || v === null) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`expected integer, got ${v}`);
  return Math.trunc(n);
}

function numDefault(v, d) {
  if (v === undefined || v === null) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`expected number, got ${v}`);
  return n;
}
