import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardPaste,
  Copy,
  Database,
  DollarSign,
  Loader2,
  MapPin,
  Radio,
  Scale,
  ScanText,
  Terminal,
  Truck,
  Weight,
  X,
} from 'lucide-react';
import {
  FUEL_SURCHARGE_PCT,
  HISTORY_WINDOW_DAYS,
  RATE_SOURCE,
  SPECIES,
  SPECIES_LIST,
  TARP_FEE,
  TRUCK_PAYLOAD_LBS,
  buildQuote,
  getTruckRate,
} from '../services/freightService.js';
import { destinationLabel } from '../services/geo.js';

const SAMPLE_QUOTE =
  'Canfor offering 3 trucks of 2x4 WSPF KD out of Kettle Falls, WA at $410 mill net.';

// ---------------------------------------------------------------------------
// Raw-text parser — pulls species / mill price / origin / product out of a
// messy pasted mill quote.
// ---------------------------------------------------------------------------
const SPECIES_PATTERNS = [
  { key: 'WSPF_KD', re: /\bW?SPF\s*(?:KD|kiln[\s-]*dried)\b/i },
  { key: 'SYP_KD', re: /\bSYP\s*(?:KD|kiln[\s-]*dried)?\b/i },
  { key: 'DF_GREEN', re: /(?:green\s+doug(?:las)?\s*fir|doug(?:las)?\s*fir\s+green|\bDF\s*green\b)/i },
  { key: 'DF_KD', re: /(?:doug(?:las)?\s*fir\s*KD|\bDF\s*KD\b|KD\s+doug(?:las)?\s*fir)/i },
];

function parseMillQuote(text) {
  const out = { species: null, millPrice: null, origin: null, product: null, trucks: null };
  if (!text) return out;

  for (const { key, re } of SPECIES_PATTERNS) {
    if (re.test(text)) {
      out.species = key;
      break;
    }
  }

  const price = text.match(/\$\s*(\d{2,4}(?:\.\d{1,2})?)/);
  if (price) out.millPrice = parseFloat(price[1]);

  // "out of Kettle Falls, WA at $410" -> "Kettle Falls, WA"
  const origin = text.match(/(?:out of|from|ex)\s+([A-Za-z .'-]+,\s*[A-Z]{2})/i);
  if (origin) out.origin = origin[1].trim();

  const product = text.match(/\b(\d\s*x\s*\d{1,2})\b/i);
  if (product) out.product = product[1].replace(/\s+/g, '').toLowerCase();

  const trucks = text.match(/(\d+)\s*(?:trucks?|loads?|TL)\b/i);
  if (trucks) out.trucks = parseInt(trucks[1], 10);

  return out;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------
const fmtUsd = (n, digits = 2) =>
  n == null || Number.isNaN(n)
    ? '—'
    : n.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });

const fmtInt = (n) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));

// ---------------------------------------------------------------------------
// Building blocks — dark terminal look, but sized for easy reading:
// large type, strong contrast, generous hit targets.
// ---------------------------------------------------------------------------
function Panel({ step, title, icon: Icon, children, accent = 'text-emerald-400' }) {
  return (
    <section className="border border-slate-700 bg-[#0e1319]">
      <header className="flex items-center gap-2.5 border-b border-slate-700 bg-[#131a22] px-4 py-2.5">
        {step && (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center border border-emerald-600 bg-emerald-600/15 text-base font-bold text-emerald-400">
            {step}
          </span>
        )}
        {Icon && <Icon size={18} className={accent} />}
        <h2 className="text-base font-bold uppercase tracking-wide text-slate-200">{title}</h2>
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-semibold uppercase tracking-wide text-slate-300">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputCls =
  'w-full border border-slate-600 bg-[#0a0e12] px-3 py-2.5 text-lg text-slate-100 ' +
  'placeholder-slate-500 outline-none focus:border-emerald-400';

function SourceBadge({ source, daysAgo }) {
  if (source === RATE_SOURCE.MANUAL) {
    return (
      <span className="border border-amber-400 bg-amber-500/15 px-2.5 py-1 text-sm font-bold text-amber-300">
        [MANUAL OVERRIDE]
      </span>
    );
  }
  if (source === RATE_SOURCE.INTERNAL) {
    return (
      <span className="border border-emerald-400 bg-emerald-500/15 px-2.5 py-1 text-sm font-bold text-emerald-300">
        [INTERNAL DATA - {daysAgo} DAY{daysAgo === 1 ? '' : 'S'} AGO]
      </span>
    );
  }
  return (
    <span className="border border-sky-400 bg-sky-500/15 px-2.5 py-1 text-sm font-bold text-sky-300">
      [EXTERNAL API - FALLBACK]
    </span>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function FreightCalculator() {
  // --- raw parser panel ---
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState(null);

  // --- controls ---
  const [origin, setOrigin] = useState('');
  const [destZip, setDestZip] = useState('80204');
  const [speciesKey, setSpeciesKey] = useState('WSPF_KD');
  const [millNet, setMillNet] = useState(410);
  const [tarpRequired, setTarpRequired] = useState(false);
  const [margin, setMargin] = useState(15);
  const [product, setProduct] = useState('');

  // --- waterfall result ---
  const [rateResult, setRateResult] = useState(null); // { truckRate, source, ... }
  const [loading, setLoading] = useState(false);
  const [manualRate, setManualRate] = useState('');

  // --- pitch ---
  const [copied, setCopied] = useState(false);

  const species = SPECIES[speciesKey];
  const zipValid = /^\d{5}$/.test(destZip.trim());
  const laneReady = origin.trim().length > 1 && zipValid;

  // Run the waterfall whenever the lane changes (debounced for typing).
  const requestSeq = useRef(0);
  useEffect(() => {
    if (!laneReady) {
      setRateResult(null);
      return undefined;
    }
    const seq = ++requestSeq.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await getTruckRate(origin.trim(), destZip.trim());
        if (requestSeq.current === seq) setRateResult(result);
      } finally {
        if (requestSeq.current === seq) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [origin, destZip, laneReady]);

  // Manual override beats the waterfall.
  const manualValue = parseFloat(manualRate);
  const manualActive = !Number.isNaN(manualValue) && manualValue > 0;
  const effectiveSource = manualActive
    ? RATE_SOURCE.MANUAL
    : rateResult
      ? rateResult.source
      : null;
  const baseTruckRate = manualActive ? manualValue : rateResult ? rateResult.truckRate : null;

  const quote = useMemo(() => {
    if (baseTruckRate == null || !species) return null;
    return buildQuote({
      baseTruckRate,
      species,
      millNet: Number(millNet) || 0,
      margin: Number(margin) || 0,
      tarpRequired,
    });
  }, [baseTruckRate, species, millNet, margin, tarpRequired]);

  const pitchText = useMemo(() => {
    if (!quote || !zipValid) return '';
    const dims = product ? `${product} ` : '';
    return `Quoting: ${dims}${species.label} Delivered to ${destinationLabel(destZip.trim())} at ${fmtUsd(
      quote.deliveredPrice,
      0
    )}/MBF.`;
  }, [quote, product, species, destZip, zipValid]);

  const loadSample = () => setRawText(SAMPLE_QUOTE);

  const runParser = useCallback(
    (text) => {
      const p = parseMillQuote(text);
      setParsed(p);
      if (p.species) setSpeciesKey(p.species);
      if (p.millPrice != null) setMillNet(p.millPrice);
      if (p.origin) setOrigin(p.origin);
      if (p.product) setProduct(p.product);
    },
    []
  );

  const copyPitch = async () => {
    if (!pitchText) return;
    try {
      await navigator.clipboard.writeText(pitchText);
    } catch {
      // Clipboard API can be unavailable (http, older browsers) — fall back.
      const ta = document.createElement('textarea');
      ta.value = pitchText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const heavySpecies = species.lbsPerMbf >= 3000;

  return (
    <div className="min-h-screen bg-[#0a0e12] p-4 text-lg text-slate-100">
      <div className="mx-auto max-w-6xl space-y-3">
        {/* ------------------------------------------------ header */}
        <header className="flex flex-wrap items-center justify-between gap-2 border border-slate-700 bg-[#0e1319] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Terminal size={20} className="text-emerald-400" />
            <h1 className="text-lg font-bold uppercase tracking-wide text-slate-100 sm:text-xl">
              Lumber Truck-Freight <span className="text-slate-400">&amp;</span> Margin Calculator
            </h1>
          </div>
          <div className="hidden gap-5 text-sm uppercase tracking-wide text-slate-400 md:flex">
            <span>Payload: {fmtInt(TRUCK_PAYLOAD_LBS)} lbs</span>
            <span>FSC: {(FUEL_SURCHARGE_PCT * 100).toFixed(0)}%</span>
            <span>History window: {HISTORY_WINDOW_DAYS}d</span>
          </div>
        </header>

        {/* ------------------------------------------------ raw text parser */}
        <Panel step="1" title="Paste the Mill Quote" icon={ScanText}>
          <div className="flex flex-col gap-3">
            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder='Paste a mill quote here, e.g. "Canfor offering 3 trucks of 2x4 WSPF KD out of Kettle Falls, WA at $410 mill net."'
              className={`${inputCls} resize-none font-mono leading-relaxed`}
            />
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={loadSample}
                className="flex items-center gap-2 border border-slate-500 bg-[#131a22] px-4 py-2.5 text-base font-bold uppercase tracking-wide text-slate-200 hover:border-slate-300"
              >
                <ClipboardPaste size={16} /> Load Sample Quote
              </button>
              <button
                type="button"
                onClick={() => runParser(rawText)}
                disabled={!rawText.trim()}
                className="flex items-center gap-2 border border-emerald-500 bg-emerald-600/20 px-4 py-2.5 text-base font-bold uppercase tracking-wide text-emerald-300 hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ScanText size={16} /> Parse &amp; Fill
              </button>
            </div>
            {parsed && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold uppercase tracking-wide text-slate-400">Found:</span>
                {[
                  ['Species', parsed.species ? SPECIES[parsed.species].label : null],
                  ['Price', parsed.millPrice != null ? fmtUsd(parsed.millPrice, 0) : null],
                  ['Origin', parsed.origin],
                  ['Product', parsed.product],
                  ['Trucks', parsed.trucks],
                ].map(([k, v]) => (
                  <span
                    key={k}
                    className={`border px-2.5 py-1 font-bold ${
                      v != null
                        ? 'border-emerald-600 bg-emerald-500/15 text-emerald-300'
                        : 'border-red-700 bg-red-500/15 text-red-300'
                    }`}
                  >
                    {k}: {v != null ? v : 'not found'}
                  </span>
                ))}
              </div>
            )}
          </div>
        </Panel>

        {/* ------------------------------------------------ controls + glass box */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* ---------- sidebar controls ---------- */}
          <div className="lg:col-span-4">
            <Panel step="2" title="Check the Inputs" icon={Truck}>
              <div className="space-y-4">
                <Field label="Origin Mill">
                  <div className="relative">
                    <MapPin size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      value={origin}
                      onChange={(e) => setOrigin(e.target.value)}
                      placeholder="Kettle Falls, WA"
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                </Field>

                <Field label="Destination Zip">
                  <input
                    value={destZip}
                    onChange={(e) => setDestZip(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                    placeholder="80204"
                    inputMode="numeric"
                    className={`${inputCls} ${destZip && !zipValid ? 'border-red-600' : ''}`}
                  />
                  {zipValid && (
                    <span className="mt-1 block text-base text-emerald-300">
                      → {destinationLabel(destZip)}
                    </span>
                  )}
                </Field>

                <Field label="Species / Condition">
                  <select
                    value={speciesKey}
                    onChange={(e) => setSpeciesKey(e.target.value)}
                    className={inputCls}
                  >
                    {SPECIES_LIST.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label} — {fmtInt(s.lbsPerMbf)} lbs/MBF ({s.capacityMbf.toFixed(1)} MBF cap)
                      </option>
                    ))}
                  </select>
                </Field>

                <Field label="Mill Net Price ($/MBF)">
                  <div className="relative">
                    <DollarSign size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      type="number"
                      value={millNet}
                      min="0"
                      step="5"
                      onChange={(e) => setMillNet(e.target.value)}
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                </Field>

                <label className="flex cursor-pointer items-center gap-3 border border-slate-700 bg-[#0a0e12] px-3 py-3">
                  <input
                    type="checkbox"
                    checked={tarpRequired}
                    onChange={(e) => setTarpRequired(e.target.checked)}
                    className="h-5 w-5 accent-emerald-500"
                  />
                  <span className="text-base text-slate-200">
                    Tarping Required?{' '}
                    <span className="text-slate-400">(+{fmtUsd(TARP_FEE, 0)} flat on truck rate)</span>
                  </span>
                </label>

                <Field label={`Target Margin — ${fmtUsd(Number(margin) || 0, 0)}/MBF`}>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={margin}
                      onChange={(e) => setMargin(Number(e.target.value))}
                      className="flex-1"
                    />
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={margin}
                      onChange={(e) => setMargin(e.target.value)}
                      className={`${inputCls} w-24 text-right`}
                    />
                  </div>
                </Field>
              </div>
            </Panel>
          </div>

          {/* ---------- glass-box breakdown ---------- */}
          <div className="lg:col-span-8">
            <Panel step="3" title="How the Price Is Built" icon={Scale}>
              {!laneReady ? (
                <div className="flex items-center gap-3 px-1 py-8 text-lg text-slate-300">
                  <AlertTriangle size={20} className="shrink-0 text-amber-400" />
                  Enter an Origin Mill and a 5-digit Destination Zip to look up the truck rate.
                </div>
              ) : (
                <div className="space-y-3">
                  {/* base truck rate + source + manual override */}
                  <div className="border border-slate-700 bg-[#0a0e12] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-base font-semibold uppercase tracking-wide text-slate-300">
                          Base Truck Rate
                        </span>
                        {loading && !manualActive ? (
                          <Loader2 size={20} className="animate-spin text-sky-400" />
                        ) : (
                          <span className="text-3xl font-bold text-white">
                            {fmtUsd(baseTruckRate, 0)}
                          </span>
                        )}
                        {effectiveSource && !loading && (
                          <SourceBadge source={effectiveSource} daysAgo={rateResult?.daysAgo} />
                        )}
                        {manualActive && loading && (
                          <SourceBadge source={RATE_SOURCE.MANUAL} />
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold uppercase tracking-wide text-slate-400">
                          Manual override
                        </span>
                        <div className="relative">
                          <DollarSign size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                          <input
                            type="number"
                            min="0"
                            step="25"
                            value={manualRate}
                            placeholder="3200"
                            onChange={(e) => setManualRate(e.target.value)}
                            className={`${inputCls} w-32 pl-8 ${manualActive ? 'border-amber-400 text-amber-200' : ''}`}
                          />
                        </div>
                        {manualActive && (
                          <button
                            type="button"
                            onClick={() => setManualRate('')}
                            title="Clear override — back to looked-up rate"
                            className="border border-slate-600 p-2 text-slate-300 hover:border-red-500 hover:text-red-300"
                          >
                            <X size={16} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* provenance detail line */}
                    {!loading && rateResult && !manualActive && (
                      <div className="mt-2 flex items-start gap-2 text-base text-slate-300">
                        {rateResult.source === RATE_SOURCE.INTERNAL ? (
                          <>
                            <Database size={16} className="mt-1 shrink-0 text-emerald-400" />
                            <span>
                              We booked this lane {rateResult.daysAgo} day
                              {rateResult.daysAgo === 1 ? '' : 's'} ago — shipment{' '}
                              {rateResult.shipment.id} with {rateResult.shipment.carrier} (
                              {origin.trim()} → {destZip}).
                            </span>
                          </>
                        ) : (
                          <>
                            <Radio size={16} className="mt-1 shrink-0 text-sky-400" />
                            <span>
                              No booked load on this lane in the last {HISTORY_WINDOW_DAYS} days, so
                              this is a market estimate: {fmtInt(rateResult.miles)} miles at{' '}
                              {fmtUsd(rateResult.ratePerMile)}/mile.
                            </span>
                          </>
                        )}
                      </div>
                    )}
                    {manualActive && (
                      <div className="mt-2 text-base text-amber-300">
                        Your manual rate is being used. Click the ✕ button to go back to the
                        looked-up rate.
                      </div>
                    )}
                  </div>

                  {quote && (
                    <>
                      {/* truck-level math */}
                      <table className="w-full border-collapse text-lg">
                        <tbody>
                          <tr className="border-b border-slate-700/60">
                            <td className="py-1.5 text-slate-300">Base Truck Rate</td>
                            <td className="py-1.5 text-right text-slate-100">{fmtUsd(quote.baseTruckRate, 0)}</td>
                          </tr>
                          <tr className="border-b border-slate-700/60">
                            <td className="py-1.5 text-slate-300">
                              + Fuel Surcharge (FSC {(FUEL_SURCHARGE_PCT * 100).toFixed(0)}%)
                            </td>
                            <td className="py-1.5 text-right text-slate-100">{fmtUsd(quote.fuelSurcharge, 0)}</td>
                          </tr>
                          <tr className="border-b border-slate-700/60">
                            <td className="py-1.5 text-slate-300">+ Tarping Fee</td>
                            <td className={`py-1.5 text-right ${quote.tarpFee ? 'text-slate-100' : 'text-slate-500'}`}>
                              {quote.tarpFee ? fmtUsd(quote.tarpFee, 0) : '$0 (not required)'}
                            </td>
                          </tr>
                          <tr>
                            <td className="py-1.5 text-lg font-bold text-slate-100">= All-In Truck Rate</td>
                            <td className="py-1.5 text-right text-lg font-bold text-white">
                              {fmtUsd(quote.allInTruckRate, 0)}
                            </td>
                          </tr>
                        </tbody>
                      </table>

                      {/* payload details */}
                      <div className={`border p-3 text-base ${heavySpecies ? 'border-red-700 bg-red-500/10' : 'border-slate-700 bg-[#0a0e12]'}`}>
                        <div className="flex items-start gap-2">
                          <Weight size={16} className={`mt-1 shrink-0 ${heavySpecies ? 'text-red-300' : 'text-slate-400'}`} />
                          <span className={heavySpecies ? 'text-red-200' : 'text-slate-200'}>
                            {heavySpecies
                              ? `${species.label} is heavy (${fmtInt(species.lbsPerMbf)} lbs/MBF). Max truck payload is ${species.capacityMbf.toFixed(1)} MBF.`
                              : `${species.label} weighs ${fmtInt(species.lbsPerMbf)} lbs/MBF, so a ${fmtInt(TRUCK_PAYLOAD_LBS)} lb truck holds ${species.capacityMbf.toFixed(1)} MBF.`}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center gap-3">
                          <div className="h-2.5 flex-1 bg-slate-800">
                            <div
                              className={`h-full ${heavySpecies ? 'bg-red-400' : 'bg-emerald-400'}`}
                              style={{ width: `${Math.min(100, (quote.payloadUsedLbs / TRUCK_PAYLOAD_LBS) * 100)}%` }}
                            />
                          </div>
                          <span className="whitespace-nowrap text-sm text-slate-300">
                            {fmtInt(quote.payloadUsedLbs)} / {fmtInt(TRUCK_PAYLOAD_LBS)} lbs
                          </span>
                        </div>
                      </div>

                      {/* per-MBF conversion */}
                      <div className="border border-slate-700 bg-[#0a0e12] p-3 text-lg">
                        <span className="text-slate-300">Freight per MBF = </span>
                        <span className="text-slate-100">
                          {fmtUsd(quote.allInTruckRate, 0)} ÷ {quote.capacityMbf.toFixed(1)} MBF ={' '}
                        </span>
                        <span className="text-xl font-bold text-emerald-300">{fmtUsd(quote.freightPerMbf)}</span>
                        <span className="text-slate-400"> /MBF</span>
                      </div>

                      {/* step-by-step delivered price */}
                      <div className="border-2 border-emerald-600 bg-emerald-500/10 p-4">
                        <div className="text-sm font-semibold uppercase tracking-widest text-emerald-300">
                          Your Delivered Price
                        </div>
                        <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-lg">
                          <span className="text-slate-200">Mill Net ({fmtUsd(quote.millNet)})</span>
                          <span className="text-slate-400">+</span>
                          <span className="text-slate-200">Freight ({fmtUsd(quote.freightPerMbf)})</span>
                          <span className="text-slate-400">+</span>
                          <span className="text-slate-200">Margin ({fmtUsd(quote.margin)})</span>
                          <span className="text-slate-400">=</span>
                          <span className="text-4xl font-bold text-emerald-300">
                            {fmtUsd(quote.deliveredPrice)}
                          </span>
                          <span className="text-base text-slate-300">/MBF delivered</span>
                        </div>
                        {quote.margin <= 0 && (
                          <div className="mt-2 flex items-center gap-2 text-base text-red-300">
                            <AlertTriangle size={16} /> Zero / negative margin — you are working for free.
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </Panel>
          </div>
        </div>

        {/* ------------------------------------------------ pitch copy box */}
        <Panel step="4" title="Copy the Pitch for Your Customer" icon={Copy}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
            <code className="flex flex-1 items-center border border-slate-700 bg-[#0a0e12] px-4 py-3 text-lg text-slate-100">
              {pitchText || <span className="text-slate-500">Your pitch appears here once a lane is priced…</span>}
            </code>
            <button
              type="button"
              onClick={copyPitch}
              disabled={!pitchText}
              className={`flex items-center justify-center gap-2 border-2 px-6 py-3 text-base font-bold uppercase tracking-wide transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                copied
                  ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200'
                  : 'border-emerald-500 bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30'
              }`}
            >
              {copied ? <Check size={18} /> : <Copy size={18} />}
              {copied ? 'Copied!' : 'Copy Pitch'}
            </button>
          </div>
        </Panel>

        <footer className="px-1 pb-2 text-sm text-slate-500">
          Rate lookup order: our booked lanes from the last {HISTORY_WINDOW_DAYS} days → market
          estimate (mock API — see src/services/adapters/ExternalFreightAdapter.js to wire
          DAT/Truckstop). A manual override always wins.
        </footer>
      </div>
    </div>
  );
}
