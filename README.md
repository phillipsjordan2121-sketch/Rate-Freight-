# Lumber Truck-Freight & Margin Calculator

A lightweight, high-density, terminal-styled single-page app for lumber traders:
paste a messy mill quote, resolve truck freight through a prioritized waterfall,
convert the truckload rate to $/MBF, and copy a clean delivered pitch.

## Run it

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production bundle in dist/
```

## The Freight Selection Waterfall

When an Origin Mill + Destination Zip are entered, `src/services/freightService.js`
resolves the truckload rate in strict priority order:

1. **Internal DB** — `src/data/historicalShipments.json` is scanned for the same
   lane (normalized origin + destination ZIP3 region) booked within the **past
   7 days**. Freshest match wins and is shown as `[INTERNAL DATA - N DAYS AGO]`.
2. **External API fallback** — otherwise `ExternalFreightAdapter.fetchRate()` is
   called, logging `[API Fallback Triggered for Lane: Origin -> Destination]`
   and returning a simulated spot rate at $2.50–$4.00/mile (deterministic per
   lane). Shown as `[EXTERNAL API - FALLBACK]`.
3. **Manual override** — a trader-entered truck rate in the breakdown panel
   instantly wins over both.

### Plugging in DAT / Truckstop

Open `src/services/adapters/ExternalFreightAdapter.js`. It contains
`const API_KEY = "YOUR_DAT_OR_TRUCKSTOP_KEY"`, a commented real-`fetch` example
for DAT RateView, and a marked simulation block to delete. The adapter contract
(`{ truckRate, miles, ratePerMile, provider }`) is the only interface the rest
of the app sees, so swapping providers touches one file.

## Lumber Math Engine

Truck payload limit: **48,000 lbs**. Species selection drives weight and capacity:

| Species          | lbs/MBF | Max MBF |
| ---------------- | ------- | ------- |
| WSPF KD          | 2,000   | 24.0    |
| SYP KD           | 2,700   | 17.7    |
| Doug Fir Green   | 3,300   | 14.5    |
| Doug Fir KD      | 2,500   | 19.2    |

```
All-In Truck Rate = Base Rate + FSC (18% of base) + Tarping ($120 flat, if required)
Freight $/MBF     = All-In Truck Rate ÷ Max MBF Capacity
Delivered Pitch   = Mill Net + Freight $/MBF + Target Margin
```

## File map

- `src/components/FreightCalculator.jsx` — UI, raw-quote regex parser, glass-box breakdown, pitch copy
- `src/services/freightService.js` — waterfall controller + pricing math
- `src/services/adapters/ExternalFreightAdapter.js` — pluggable external rate provider (mock)
- `src/services/geo.js` — mill/ZIP3 lookup tables, mileage estimation, destination labels
- `src/data/historicalShipments.json` — mock internal shipments (fresh + stale lanes to demo the waterfall)

### Demo lanes

- `Kettle Falls, WA → 80204` — internal hit, 4 days ago ($3,050)
- `Kettle Falls, WA → 75201` — history is 12 days old → **external fallback fires**
- `Spokane, WA → 80202` — internal hit, 2 days ago
- Anything else — external fallback

Note: the mock JSON stores `bookedDaysAgo` (instead of fixed timestamps) so the
demo waterfall never goes stale; a real TMS feed would supply `bookedAt` dates.
