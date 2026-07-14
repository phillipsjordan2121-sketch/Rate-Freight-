/**
 * ExternalFreightAdapter.js
 * ---------------------------------------------------------------------------
 * The pluggable "external rate provider" for the freight waterfall.
 *
 * TODAY:  returns a simulated but realistic spot rate based on estimated
 *         lane mileage at $2.50–$4.00 per mile (deterministic per lane, so
 *         the same inputs always quote the same number).
 *
 * LATER:  swap the body of `fetchRate()` for a real call to DAT RateView
 *         or Truckstop Rate Insights. The function signature and the shape
 *         of the resolved object are the contract — keep those stable and
 *         nothing upstream (freightService, UI) has to change.
 *
 * ===========================================================================
 * HOW TO CONNECT A REAL PROVIDER
 * ===========================================================================
 *
 * 1) Put your credentials here (better: move to env vars / a backend proxy —
 *    never ship a rate-API key to the browser in production):
 */
const API_KEY = 'YOUR_DAT_OR_TRUCKSTOP_KEY';
const API_BASE_URL = 'https://analytics.dat.com/rateview/v3'; // or Truckstop's endpoint

/*
 * 2) Replace the simulation inside `fetchRate()` with a real fetch, e.g.
 *    for DAT RateView (flatbed spot, lane by city/state -> 3-digit zip):
 *
 *    const res = await fetch(`${API_BASE_URL}/lookups`, {
 *      method: 'POST',
 *      headers: {
 *        'Authorization': `Bearer ${API_KEY}`,
 *        'Content-Type': 'application/json',
 *      },
 *      body: JSON.stringify({
 *        equipment: 'FLATBED',
 *        rateType: 'SPOT',
 *        origin:      { city: originCity, stateProv: originState },
 *        destination: { postalCode: destZip },
 *      }),
 *    });
 *    if (!res.ok) throw new Error(`DAT RateView ${res.status}`);
 *    const data = await res.json();
 *    // Map the provider payload into the adapter contract below:
 *    return {
 *      truckRate: Math.round(data.rate.perTrip.rateUsd),
 *      miles: data.mileage,
 *      ratePerMile: data.rate.perMile.rateUsd,
 *      provider: 'DAT RateView',
 *    };
 *
 *    For Truckstop Rate Insights the shape differs but the idea is identical:
 *    POST the lane, read back rate-per-trip + mileage, return the same
 *    { truckRate, miles, ratePerMile, provider } object.
 *
 * 3) Delete the simulation block. Done — the waterfall in freightService.js
 *    never knows the difference.
 * ===========================================================================
 */

import { estimateMiles, laneHash, normalizeOrigin, zip3 } from '../geo.js';

const SIMULATED_LATENCY_MS = 450; // feels like a real API round-trip
const MIN_RATE_PER_MILE = 2.5;
const MAX_RATE_PER_MILE = 4.0;
const MIN_TRUCK_RATE = 650; // nobody moves a flatbed for less

/**
 * Adapter contract — resolves:
 *   {
 *     truckRate:    number  // flat $ per truckload
 *     miles:        number  // lane mileage the rate was built on
 *     ratePerMile:  number  // $/mile used
 *     provider:     string  // where the number came from
 *   }
 */
export async function fetchRate(origin, destZip) {
  console.log(`[API Fallback Triggered for Lane: ${origin} -> ${destZip}]`);

  // ------------------------------------------------------------------
  // SIMULATION — delete from here down when wiring a real provider.
  // ------------------------------------------------------------------
  const miles = estimateMiles(origin, destZip);

  // Deterministic per-lane $/mile inside [2.50, 4.00]. Short hauls price
  // higher per mile (fixed costs dominate), long hauls settle lower —
  // mirrors how real spot flatbed rates behave.
  const distanceFactor = Math.min(miles, 1500) / 1500; // 0 = short, 1 = long
  const jitter = ((laneHash(`${normalizeOrigin(origin)}|${zip3(destZip)}`) % 41) - 20) / 100; // ±$0.20
  let ratePerMile =
    MAX_RATE_PER_MILE - distanceFactor * (MAX_RATE_PER_MILE - MIN_RATE_PER_MILE) + jitter;
  ratePerMile = Math.min(MAX_RATE_PER_MILE, Math.max(MIN_RATE_PER_MILE, ratePerMile));

  // Round to nearest $25 like a dispatcher would quote it.
  const truckRate = Math.max(MIN_TRUCK_RATE, Math.round((miles * ratePerMile) / 25) * 25);

  await new Promise((resolve) => setTimeout(resolve, SIMULATED_LATENCY_MS));

  return {
    truckRate,
    miles,
    ratePerMile: Number(ratePerMile.toFixed(2)),
    provider: 'Simulated Spot Market (swap for DAT/Truckstop)',
  };
  // ------------------------------------------------------------------
  // END SIMULATION
  // ------------------------------------------------------------------
}

export default { fetchRate };
