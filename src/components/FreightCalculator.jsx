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
// Small building blocks (terminal style: sharp corners, dense, mono)
// ---------------------------------------------------------------------------
function Panel({ title, icon: Icon, children, accent = 'text-slate-400' }) {
  return (
    <section className="border border-slate-800 bg-[#0e1319]">
      <header className="flex items-center gap-2 border-b border-slate-800 bg-[#11161d] px-2 py-1">
        {Icon && <Icon size={12} className={accent} />}
        <h2 className="text-[11px] font-bold uppercase tracking-widest text-slate-400">{title}</h2>
      </header>
      <div className="p-2">{children}</div>
    </section>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[10px] uppercase tracking-wider text-slate-500">
        {label}
      </span>
      {children}
    </label>
  );
}

const inputCls =
  'w-full border border-slate-700 bg-[#0a0e12] px-2 py-1 text-[13px] text-slate-200 ' +
  'placeholder-slate-600 outline-none focus:border-emerald-500';

function SourceBadge({ source, daysAgo }) {
  if (source === RATE_SOURCE.MANUAL) {
    return (
      <span className="border border-amber-500 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
        [MANUAL OVERRIDE]
      </span>
    );
  }
  if (source === RATE_SOURCE.INTERNAL) {
    return (
      <span className="border border-emerald-500 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold text-emerald-400">
        [INTERNAL DATA - {daysAgo} DAY{daysAgo === 1 ? '' : 'S'} AGO]
      </span>
    );
  }
  return (
    <span className="border border-sky-500 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">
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
    <div className="min-h-screen bg-[#0a0e12] p-3 text-slate-200">
      <div className="mx-auto max-w-6xl space-y-2">
        {/* ------------------------------------------------ header */}
        <header className="flex items-center justify-between border border-slate-800 bg-[#0e1319] px-3 py-1.5">
          <div className="flex items-center gap-2">
            <Terminal size={14} className="text-emerald-400" />
            <h1 className="text-[13px] font-bold uppercase tracking-widest text-slate-100">
              Lumber Truck-Freight <span className="text-slate-500">&amp;</span> Margin Calculator
            </h1>
          </div>
          <div className="hidden gap-4 text-[10px] uppercase tracking-wider text-slate-500 sm:flex">
            <span>Payload: {fmtInt(TRUCK_PAYLOAD_LBS)} lbs</span>
            <span>FSC: {(FUEL_SURCHARGE_PCT * 100).toFixed(0)}%</span>
            <span>History window: {HISTORY_WINDOW_DAYS}d</span>
          </div>
        </header>

        {/* ------------------------------------------------ raw text parser */}
        <Panel title="Raw Quote Parser" icon={ScanText} accent="text-emerald-400">
          <div className="flex flex-col gap-1.5">
            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder='Paste a messy mill quote here, e.g. "Canfor offering 3 trucks of 2x4 WSPF KD out of Kettle Falls, WA at $410 mill net."'
              className={`${inputCls} resize-none font-mono leading-snug`}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={loadSample}
                className="flex items-center gap-1 border border-slate-700 bg-[#11161d] px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-slate-300 hover:border-slate-500"
              >
                <ClipboardPaste size={11} /> Load Sample Quote
              </button>
              <button
                type="button"
                onClick={() => runParser(rawText)}
                disabled={!rawText.trim()}
                className="flex items-center gap-1 border border-emerald-600 bg-emerald-600/15 px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-emerald-400 hover:bg-emerald-600/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ScanText size={11} /> Parse &amp; Fill
              </button>
              {parsed && (
                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                  {[
                    ['SPECIES', parsed.species ? SPECIES[parsed.species].label : null],
                    ['PRICE', parsed.millPrice != null ? fmtUsd(parsed.millPrice, 0) : null],
                    ['ORIGIN', parsed.origin],
                    ['PRODUCT', parsed.product],
                    ['TRUCKS', parsed.trucks],
                  ].map(([k, v]) => (
                    <span
                      key={k}
                      className={`border px-1.5 py-0.5 font-bold ${
                        v != null
                          ? 'border-emerald-700 bg-emerald-500/10 text-emerald-400'
                          : 'border-red-800 bg-red-500/10 text-red-400'
                      }`}
                    >
                      {k}: {v != null ? v : 'N/A'}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Panel>

        {/* ------------------------------------------------ controls + glass box */}
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-12">
          {/* ---------- sidebar controls ---------- */}
          <div className="lg:col-span-4">
            <Panel title="Trade Inputs" icon={Truck} accent="text-emerald-400">
              <div className="space-y-2">
                <Field label="Origin Mill">
                  <div className="relative">
                    <MapPin size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-600" />
                    <input
                      value={origin}
                      onChange={(e) => setOrigin(e.target.value)}
                      placeholder="Kettle Falls, WA"
                      className={`${inputCls} pl-6`}
                    />
                  </div>
                </Field>

                <Field label="Destination Zip">
                  <input
                    value={destZip}
                    onChange={(e) => setDestZip(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                    placeholder="80204"
                    inputMode="numeric"
                    className={`${inputCls} ${destZip && !zipValid ? 'border-red-700' : ''}`}
                  />
                  {zipValid && (
                    <span className="mt-0.5 block text-[10px] text-slate-500">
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
                    <DollarSign size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-600" />
                    <input
                      type="number"
                      value={millNet}
                      min="0"
                      step="5"
                      onChange={(e) => setMillNet(e.target.value)}
                      className={`${inputCls} pl-6`}
                    />
                  </div>
                </Field>

                <label className="flex cursor-pointer items-center gap-2 border border-slate-800 bg-[#0a0e12] px-2 py-1.5">
                  <input
                    type="checkbox"
                    checked={tarpRequired}
                    onChange={(e) => setTarpRequired(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  <span className="text-[12px] text-slate-300">
                    Tarping Required?{' '}
                    <span className="text-slate-500">(+{fmtUsd(TARP_FEE, 0)} flat on truck rate)</span>
                  </span>
                </label>

                <Field label={`Target Margin — ${fmtUsd(Number(margin) || 0, 0)}/MBF`}>
                  <div className="flex items-center gap-2">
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
                      className={`${inputCls} w-16 text-right`}
                    />
                  </div>
                </Field>
              </div>
            </Panel>
          </div>

          {/* ---------- glass-box breakdown ---------- */}
          <div className="lg:col-span-8">
            <Panel title="Glass-Box Rate Breakdown" icon={Scale} accent="text-emerald-400">
              {!laneReady ? (
                <div className="flex items-center gap-2 px-1 py-6 text-[12px] text-slate-500">
                  <AlertTriangle size={13} className="text-amber-500" />
                  Enter an Origin Mill and a 5-digit Destination Zip to run the freight waterfall.
                </div>
              ) : (
                <div className="space-y-2 text-[13px]">
                  {/* base truck rate + source + manual override */}
                  <div className="border border-slate-800 bg-[#0a0e12] p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-slate-400">BASE TRUCK RATE</span>
                        {loading && !manualActive ? (
                          <Loader2 size={13} className="animate-spin text-sky-400" />
                        ) : (
                          <span className="text-lg font-bold text-slate-100">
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
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500">
                          Manual override
                        </span>
                        <div className="relative">
                          <DollarSign size={11} className="absolute left-1.5 top-1/2 -translate-y-1/2 text-slate-600" />
                          <input
                            type="number"
                            min="0"
                            step="25"
                            value={manualRate}
                            placeholder="3200"
                            onChange={(e) => setManualRate(e.target.value)}
                            className={`${inputCls} w-24 pl-5 ${manualActive ? 'border-amber-500 text-amber-300' : ''}`}
                          />
                        </div>
                        {manualActive && (
                          <button
                            type="button"
                            onClick={() => setManualRate('')}
                            title="Clear override — back to waterfall rate"
                            className="border border-slate-700 p-1 text-slate-400 hover:border-red-600 hover:text-red-400"
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* provenance detail line */}
                    {!loading && rateResult && !manualActive && (
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                        {rateResult.source === RATE_SOURCE.INTERNAL ? (
                          <>
                            <Database size={11} className="text-emerald-500" />
                            <span>
                              Booked lane {rateResult.shipment.id} · {rateResult.shipment.carrier} ·{' '}
                              {origin.trim()} → {destZip} · {rateResult.daysAgo}d ago
                            </span>
                          </>
                        ) : (
                          <>
                            <Radio size={11} className="text-sky-500" />
                            <span>
                              No booked lane in last {HISTORY_WINDOW_DAYS} days · est.{' '}
                              {fmtInt(rateResult.miles)} mi @ {fmtUsd(rateResult.ratePerMile)}/mi ·{' '}
                              {rateResult.provider}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                    {manualActive && (
                      <div className="mt-1 text-[11px] text-amber-500">
                        Trader override active — waterfall rate ignored until cleared.
                      </div>
                    )}
                  </div>

                  {quote && (
                    <>
                      {/* truck-level math */}
                      <table className="w-full border-collapse text-[12px]">
                        <tbody>
                          <tr className="border-b border-slate-800/60">
                            <td className="py-0.5 text-slate-400">Base Truck Rate</td>
                            <td className="py-0.5 text-right text-slate-200">{fmtUsd(quote.baseTruckRate, 0)}</td>
                          </tr>
                          <tr className="border-b border-slate-800/60">
                            <td className="py-0.5 text-slate-400">
                              + Fuel Surcharge (FSC {(FUEL_SURCHARGE_PCT * 100).toFixed(0)}%)
                            </td>
                            <td className="py-0.5 text-right text-slate-200">{fmtUsd(quote.fuelSurcharge, 0)}</td>
                          </tr>
                          <tr className="border-b border-slate-800/60">
                            <td className="py-0.5 text-slate-400">+ Tarping Fee</td>
                            <td className={`py-0.5 text-right ${quote.tarpFee ? 'text-slate-200' : 'text-slate-600'}`}>
                              {quote.tarpFee ? fmtUsd(quote.tarpFee, 0) : '$0 (not required)'}
                            </td>
                          </tr>
                          <tr>
                            <td className="py-0.5 font-bold text-slate-300">= All-In Truck Rate</td>
                            <td className="py-0.5 text-right font-bold text-slate-100">
                              {fmtUsd(quote.allInTruckRate, 0)}
                            </td>
                          </tr>
                        </tbody>
                      </table>

                      {/* payload details */}
                      <div className={`border p-2 text-[11px] ${heavySpecies ? 'border-red-900 bg-red-500/5' : 'border-slate-800 bg-[#0a0e12]'}`}>
                        <div className="flex items-center gap-1.5">
                          <Weight size={11} className={heavySpecies ? 'text-red-400' : 'text-slate-500'} />
                          <span className={heavySpecies ? 'text-red-300' : 'text-slate-400'}>
                            {heavySpecies
                              ? `${species.label} is heavy (${fmtInt(species.lbsPerMbf)} lbs/MBF). Max truck payload is ${species.capacityMbf.toFixed(1)} MBF.`
                              : `${species.label} @ ${fmtInt(species.lbsPerMbf)} lbs/MBF → max ${species.capacityMbf.toFixed(1)} MBF on a ${fmtInt(TRUCK_PAYLOAD_LBS)} lb truck.`}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="h-1.5 flex-1 bg-slate-800">
                            <div
                              className={`h-full ${heavySpecies ? 'bg-red-500' : 'bg-emerald-500'}`}
                              style={{ width: `${Math.min(100, (quote.payloadUsedLbs / TRUCK_PAYLOAD_LBS) * 100)}%` }}
                            />
                          </div>
                          <span className="text-slate-500">
                            {fmtInt(quote.payloadUsedLbs)} / {fmtInt(TRUCK_PAYLOAD_LBS)} lbs
                          </span>
                        </div>
                      </div>

                      {/* per-MBF conversion */}
                      <div className="border border-slate-800 bg-[#0a0e12] p-2 text-[12px]">
                        <span className="text-slate-400">Freight / MBF = </span>
                        <span className="text-slate-200">
                          {fmtUsd(quote.allInTruckRate, 0)} ÷ {quote.capacityMbf.toFixed(1)} MBF ={' '}
                        </span>
                        <span className="font-bold text-emerald-400">{fmtUsd(quote.freightPerMbf)}</span>
                        <span className="text-slate-500"> /MBF</span>
                      </div>

                      {/* step-by-step delivered price */}
                      <div className="border border-emerald-800 bg-emerald-500/5 p-2">
                        <div className="text-[11px] uppercase tracking-widest text-slate-500">
                          Delivered pitch build
                        </div>
                        <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-[13px]">
                          <span className="text-slate-300">Mill Net ({fmtUsd(quote.millNet)})</span>
                          <span className="text-slate-500">+</span>
                          <span className="text-slate-300">Freight ({fmtUsd(quote.freightPerMbf)})</span>
                          <span className="text-slate-500">+</span>
                          <span className="text-slate-300">Margin ({fmtUsd(quote.margin)})</span>
                          <span className="text-slate-500">=</span>
                          <span className="text-xl font-bold text-emerald-400">
                            {fmtUsd(quote.deliveredPrice)}
                          </span>
                          <span className="text-[11px] text-slate-500">/MBF delivered</span>
                        </div>
                        {quote.margin <= 0 && (
                          <div className="mt-1 flex items-center gap-1 text-[11px] text-red-400">
                            <AlertTriangle size={11} /> Zero / negative margin — you are working for free.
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
        <Panel title="Pitch Copy" icon={Copy} accent="text-emerald-400">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
            <code className="flex-1 border border-slate-800 bg-[#0a0e12] px-2 py-1.5 text-[13px] text-slate-200">
              {pitchText || <span className="text-slate-600">Pitch appears here once a lane is priced…</span>}
            </code>
            <button
              type="button"
              onClick={copyPitch}
              disabled={!pitchText}
              className={`flex items-center justify-center gap-1.5 border px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                copied
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                  : 'border-emerald-600 bg-emerald-600/15 text-emerald-400 hover:bg-emerald-600/25'
              }`}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy Pitch'}
            </button>
          </div>
        </Panel>

        <footer className="px-1 text-[10px] text-slate-600">
          Waterfall: internal booked lanes (≤{HISTORY_WINDOW_DAYS}d) → external API adapter (mock — see
          src/services/adapters/ExternalFreightAdapter.js to wire DAT/Truckstop). Manual override always wins.
        </footer>
      </div>
    </div>
  );
}
