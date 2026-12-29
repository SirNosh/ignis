// EPSG:5070 (NAD83 Conus Albers Equal Area) forward projection.
// Ellipsoidal formulas from Snyder 1987, "Map Projections: A Working Manual".
// FireMapSim's proj_center_lng/lat fields hold EPSG:5070 easting/northing in meters.

const A = 6378137.0;                 // GRS80 semi-major axis
const F = 1 / 298.257222101;         // GRS80 flattening
const E2 = 2 * F - F * F;
const E = Math.sqrt(E2);

const D2R = Math.PI / 180;

const PHI_0 = 23.0 * D2R;
const LAM_0 = -96.0 * D2R;
const PHI_1 = 29.5 * D2R;
const PHI_2 = 45.5 * D2R;

function mFn(phi) {
  const s = Math.sin(phi);
  return Math.cos(phi) / Math.sqrt(1 - E2 * s * s);
}

function qFn(phi) {
  const s = Math.sin(phi);
  const es = E * s;
  return (1 - E2) * (
    s / (1 - es * es) -
    (1 / (2 * E)) * Math.log((1 - es) / (1 + es))
  );
}

const M1 = mFn(PHI_1);
const M2 = mFn(PHI_2);
const Q1 = qFn(PHI_1);
const Q2 = qFn(PHI_2);
const Q0 = qFn(PHI_0);
const N  = (M1 * M1 - M2 * M2) / (Q2 - Q1);
const C  = M1 * M1 + N * Q1;
const RHO0 = A * Math.sqrt(C - N * Q0) / N;

export function wgs84ToAlbers(lat, lon) {
  const phi = lat * D2R;
  const lam = lon * D2R;
  const rho = A * Math.sqrt(C - N * qFn(phi)) / N;
  const theta = N * (lam - LAM_0);
  const x = rho * Math.sin(theta);
  const y = RHO0 - rho * Math.cos(theta);
  return [x, y];
}
