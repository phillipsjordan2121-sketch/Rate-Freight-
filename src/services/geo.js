/**
 * geo.js — lightweight geography helpers shared by the freight service,
 * the external adapter, and the UI (pitch box destination labels).
 *
 * This is intentionally a tiny lookup table, NOT a real geocoder.
 * When you wire a real freight API (DAT / Truckstop), the API does the
 * mileage work for you and most of this file becomes display-only.
 */

// ---------------------------------------------------------------------------
// Known mill origins (rough lat/lon). Add your mills here.
// Keys are normalized (lowercase, collapsed whitespace).
// ---------------------------------------------------------------------------
const MILL_ORIGINS = {
  'kettle falls, wa':    { lat: 48.61, lon: -118.06 },
  'spokane, wa':         { lat: 47.66, lon: -117.43 },
  'eugene, or':          { lat: 44.05, lon: -123.09 },
  'warrenton, or':       { lat: 46.17, lon: -123.92 },
  'prince george, bc':   { lat: 53.92, lon: -122.75 },
  'dierks, ar':          { lat: 34.12, lon: -94.02 },
  'crossett, ar':        { lat: 33.13, lon: -91.96 },
  'moultrie, ga':        { lat: 31.18, lon: -83.79 },
};

// ---------------------------------------------------------------------------
// ZIP3 regions: first 3 digits of a destination zip -> metro centroid + label.
// Used for (a) lane matching ("same region" = same ZIP3), (b) simulated
// mileage in the mock adapter, (c) pretty destination names in the pitch box.
// ---------------------------------------------------------------------------
const ZIP3_REGIONS = {
  100: { city: 'New York, NY',      lat: 40.71, lon: -74.01 },
  191: { city: 'Philadelphia, PA',  lat: 39.95, lon: -75.17 },
  300: { city: 'Atlanta, GA',       lat: 33.75, lon: -84.39 },
  303: { city: 'Atlanta, GA',       lat: 33.75, lon: -84.39 },
  331: { city: 'Miami, FL',         lat: 25.76, lon: -80.19 },
  372: { city: 'Nashville, TN',     lat: 36.16, lon: -86.78 },
  441: { city: 'Cleveland, OH',     lat: 41.50, lon: -81.69 },
  460: { city: 'Indianapolis, IN',  lat: 39.77, lon: -86.16 },
  551: { city: 'St. Paul, MN',      lat: 44.95, lon: -93.09 },
  554: { city: 'Minneapolis, MN',   lat: 44.98, lon: -93.27 },
  606: { city: 'Chicago, IL',       lat: 41.88, lon: -87.63 },
  641: { city: 'Kansas City, MO',   lat: 39.10, lon: -94.58 },
  750: { city: 'Dallas, TX',        lat: 32.78, lon: -96.80 },
  770: { city: 'Houston, TX',       lat: 29.76, lon: -95.37 },
  787: { city: 'Austin, TX',        lat: 30.27, lon: -97.74 },
  800: { city: 'Denver, CO',        lat: 39.74, lon: -104.99 },
  801: { city: 'Denver, CO',        lat: 39.74, lon: -104.99 },
  802: { city: 'Denver, CO',        lat: 39.74, lon: -104.99 },
  837: { city: 'Boise, ID',         lat: 43.62, lon: -116.20 },
  841: { city: 'Salt Lake City, UT',lat: 40.76, lon: -111.89 },
  850: { city: 'Phoenix, AZ',       lat: 33.45, lon: -112.07 },
  900: { city: 'Los Angeles, CA',   lat: 34.05, lon: -118.24 },
  941: { city: 'San Francisco, CA', lat: 37.77, lon: -122.42 },
  981: { city: 'Seattle, WA',       lat: 47.61, lon: -122.33 },
};

export function normalizeOrigin(origin) {
  return String(origin || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function zip3(zip) {
  const digits = String(zip || '').replace(/\D/g, '');
  return digits.slice(0, 3);
}

/** Human-friendly destination label for the pitch box ("Denver, CO"). */
export function destinationLabel(zip) {
  const region = ZIP3_REGIONS[Number(zip3(zip))];
  return region ? region.city : `Zip ${zip}`;
}

/** Deterministic string hash — keeps the mock adapter stable per lane. */
export function laneHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function haversineMiles(a, b) {
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * Estimate road miles for a lane. Uses known mill + ZIP3 centroids when we
 * have them (haversine * 1.18 road-curvature factor); otherwise falls back
 * to a deterministic pseudo-distance so the demo always produces something.
 */
export function estimateMiles(origin, destZip) {
  const mill = MILL_ORIGINS[normalizeOrigin(origin)];
  const region = ZIP3_REGIONS[Number(zip3(destZip))];
  if (mill && region) {
    return Math.round(haversineMiles(mill, region) * 1.18);
  }
  // Unknown lane: deterministic 400–1,800 mi so the same inputs always
  // yield the same simulated quote.
  const h = laneHash(`${normalizeOrigin(origin)}->${zip3(destZip)}`);
  return 400 + (h % 1401);
}
