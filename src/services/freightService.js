/**
 * freightService.js
 * ---------------------------------------------------------------------------
 * The waterfall controller + lumber math engine.
 *
 * Service/Adapter pattern:
 *   UI  ->  freightService.getTruckRate()   (the waterfall — THIS file)
 *              1. Internal historical shipments (booked <= 7 days ago)
 *              2. ExternalFreightAdapter (mock today, DAT/Truckstop later)
 *
 * The UI never talks to an adapter directly, so swapping providers is a
 * one-file change in src/services/adapters/.
 */

import historicalShipments from '../data/historicalShipments.json';
import ExternalFreightAdapter from './adapters/ExternalFreightAdapter.js';
import { normalizeOrigin, zip3 } from './geo.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
export const TRUCK_PAYLOAD_LBS = 48000;
export const HISTORY_WINDOW_DAYS = 7;
export const FUEL_SURCHARGE_PCT = 0.18; // 18% of base truck rate
export const TARP_FEE = 120; // flat $ added to the truck rate

export const RATE_SOURCE = {
  INTERNAL: 'INTERNAL',
  EXTERNAL: 'EXTERNAL',
  MANUAL: 'MANUAL',
};

// ---------------------------------------------------------------------------
// Lumber math engine — species drive weight, weight drives capacity.
// capacityMbf = TRUCK_PAYLOAD_LBS / lbsPerMbf (displayed values match the
// trading-desk convention: 24.0 / 17.7 / 14.5 / 19.2).
// ---------------------------------------------------------------------------
export const SPECIES = {
  WSPF_KD: { key: 'WSPF_KD', label: 'WSPF KD', lbsPerMbf: 2000, capacityMbf: 24.0 },
  SYP_KD: { key: 'SYP_KD', label: 'SYP KD', lbsPerMbf: 2700, capacityMbf: 17.7 },
  DF_GREEN: { key: 'DF_GREEN', label: 'Doug Fir Green', lbsPerMbf: 3300, capacityMbf: 14.5 },
  DF_KD: { key: 'DF_KD', label: 'Doug Fir KD', lbsPerMbf: 2500, capacityMbf: 19.2 },
};

export const SPECIES_LIST = Object.values(SPECIES);

// ---------------------------------------------------------------------------
// Priority 1 — internal historical shipments
// ---------------------------------------------------------------------------

/**
 * Find the freshest internal shipment on this lane booked within the
 * HISTORY_WINDOW_DAYS window. Lane = same origin + same ZIP3 region.
 *
 * NOTE ON DATES: the mock JSON stores `bookedDaysAgo` so the demo data never
 * goes stale. A real TMS/ERP feed would give you a `bookedAt` timestamp —
 * replace the `bookedDaysAgo` read with a date diff against Date.now().
 */
export function findHistoricalRate(origin, destZip) {
  const wantOrigin = normalizeOrigin(origin);
  const wantRegion = zip3(destZip);
  if (!wantOrigin || wantRegion.length < 3) return null;

  const matches = historicalShipments
    .filter(
      (s) =>
        normalizeOrigin(s.origin) === wantOrigin &&
        zip3(s.destZip) === wantRegion &&
        s.bookedDaysAgo <= HISTORY_WINDOW_DAYS
    )
    .sort((a, b) => a.bookedDaysAgo - b.bookedDaysAgo);

  return matches.length > 0 ? matches[0] : null;
}

// ---------------------------------------------------------------------------
// The waterfall
// ---------------------------------------------------------------------------

/**
 * Resolve a flat truckload rate for a lane.
 *
 * Resolves:
 *   {
 *     truckRate: number,
 *     source: 'INTERNAL' | 'EXTERNAL',
 *     daysAgo?: number,       // INTERNAL only
 *     shipment?: object,      // INTERNAL only — the matched record
 *     miles?: number,         // EXTERNAL only
 *     ratePerMile?: number,   // EXTERNAL only
 *     provider?: string,      // EXTERNAL only
 *   }
 */
export async function getTruckRate(origin, destZip) {
  // 1) Internal DB first — an actual booked rate beats any market estimate.
  const hit = findHistoricalRate(origin, destZip);
  if (hit) {
    return {
      truckRate: hit.truckRate,
      source: RATE_SOURCE.INTERNAL,
      daysAgo: hit.bookedDaysAgo,
      shipment: hit,
    };
  }

  // 2) Fallback — external provider (mock adapter today, DAT/Truckstop later).
  const external = await ExternalFreightAdapter.fetchRate(origin, destZip);
  return {
    truckRate: external.truckRate,
    source: RATE_SOURCE.EXTERNAL,
    miles: external.miles,
    ratePerMile: external.ratePerMile,
    provider: external.provider,
  };
}

// ---------------------------------------------------------------------------
// Pricing math — pure and synchronous so the UI can show every step.
// ---------------------------------------------------------------------------

/**
 * Build the full glass-box breakdown from a resolved truck rate.
 *
 * All-In Truck  = Base Rate + FSC (18% of base) + Tarp ($120 if required)
 * Freight/MBF   = All-In Truck / species capacity (MBF)
 * Delivered     = Mill Net + Freight/MBF + Margin
 */
export function buildQuote({ baseTruckRate, species, millNet, margin, tarpRequired }) {
  const fuelSurcharge = baseTruckRate * FUEL_SURCHARGE_PCT;
  const tarpFee = tarpRequired ? TARP_FEE : 0;
  const allInTruckRate = baseTruckRate + fuelSurcharge + tarpFee;
  const freightPerMbf = allInTruckRate / species.capacityMbf;
  const deliveredPrice = millNet + freightPerMbf + margin;

  return {
    baseTruckRate,
    fuelSurcharge,
    tarpFee,
    allInTruckRate,
    capacityMbf: species.capacityMbf,
    lbsPerMbf: species.lbsPerMbf,
    payloadUsedLbs: Math.round(species.capacityMbf * species.lbsPerMbf),
    freightPerMbf,
    millNet,
    margin,
    deliveredPrice,
  };
}
