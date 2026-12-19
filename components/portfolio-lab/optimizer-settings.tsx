'use client';

/**
 * Optimizer settings shared by the Regime-Aware Optimizer and the Portfolio Lab's Optimizer tab:
 * the research preset for a regime, or custom settings (optimizer, parameters, regime tilts, asset-class
 * bands, fixed-income duration and credit, per-sector limits).
 */
import { Fragment } from 'react';
import { Segmented } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const REGIME_LIST = ['Goldilocks', 'Expansion', 'Inflationary slowdown', 'Contraction'];
export const GICS = ['Information Technology', 'Health Care', 'Financials', 'Consumer Discretionary', 'Communication Services', 'Industrials',
  'Consumer Staples', 'Energy', 'Utilities', 'Real Estate', 'Materials'];
const OPT_NAMES: Record<string, string> = { cvar: 'Mean-CVaR', rmvo: 'Robust MVO', erc: 'Risk budgeting' };
type Band = [string, string];

export interface OptimizerSettingsValue {
  regime: string;
  bands: 'research' | 'mandate';
  stockCap: string;
  sectorCap: string;
  custom: boolean;
  kind: 'rmvo' | 'cvar' | 'erc';
  params: Record<string, string>;
  profile: string;
  assetBands: { equity: Band; fi: Band; alt: Band };
  durLo: string;
  durHi: string;
  creditMax: string;
  sectors: Record<string, Band>;
}

export function defaultSettings(state: Json): OptimizerSettingsValue {
  const b = state?.constraints?.assetClassBands ?? { equity: [0.75, 0.85], fi: [0.15, 0.25], alt: [0, 0.05] };
  const p = (x: number) => String(Math.round(x * 100));
  return {
    regime: 'current', bands: 'research', stockCap: '5', sectorCap: '', custom: false, kind: 'rmvo',
    params: { kappa: '1', gamma: '8', lam: '5', alpha: '0.975', budgets: 'static' }, profile: 'base',
    assetBands: { equity: [p(b.equity[0]), p(b.equity[1])], fi: [p(b.fi[0]), p(b.fi[1])], alt: [p(b.alt[0]), p(b.alt[1])] },
    durLo: String(state?.constraints?.durationBand?.[0] ?? 2), durHi: String(state?.constraints?.durationBand?.[1] ?? 9),
    creditMax: p(state?.constraints?.creditMax ?? 0.15), sectors: {},
  };
}

/** The request fields understood by /api/portfolio-lab/optimize and the regime-optimizer model. */
export function settingsToParams(v: OptimizerSettingsValue): Record<string, unknown> {
  const out: Record<string, unknown> = {
    regime: v.regime, bands: v.bands, stockCap: (parseFloat(v.stockCap) || 5) / 100, sectorCap: v.sectorCap ? parseFloat(v.sectorCap) / 100 : null,
  };
  if (!v.custom) return { ...out, optimizer: null };
  return {
    ...out,
    optimizer: { kind: v.kind, profile: v.profile, params: v.kind === 'cvar' ? { lam: +v.params.lam, alpha: +v.params.alpha } : v.kind === 'rmvo' ? { kappa: +v.params.kappa, gamma: +v.params.gamma } : { budgets: v.params.budgets } },
    customBands: Object.fromEntries((['equity', 'fi', 'alt'] as const).map((k) => [k, [(+v.assetBands[k][0] || 0) / 100, (v.assetBands[k][1] === '' ? 100 : +v.assetBands[k][1]) / 100]])),
    customFi: { durationBand: [+v.durLo || 0, v.durHi === '' ? 30 : +v.durHi], creditMax: v.creditMax === '' ? undefined : +v.creditMax / 100 },
    sectorBounds: Object.fromEntries(Object.entries(v.sectors).filter(([, [lo, hi]]) => lo !== '' || hi !== '')
      .map(([g, [lo, hi]]) => [g, [(+lo || 0) / 100, hi === '' ? 1 : +hi / 100]])),
  };
}

export function describeChoice(kind: string, params: Record<string, any>, profile?: string) {
  const p = kind === 'cvar' ? `λ = ${params.lam}, α = ${params.alpha}` : kind === 'rmvo' ? `κ = ${params.kappa}, γ = ${params.gamma}` : `${params.budgets} budgets`;
  return `${OPT_NAMES[kind] ?? kind} (${p})${profile ? `, ${profile} constraints` : ''}`;
}

const input = 'mt-1 w-full rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-sm tabular-nums';

export function OptimizerSettings({ value: v, onChange, state, compact }: { value: OptimizerSettingsValue; onChange: (v: OptimizerSettingsValue) => void; state: Json | null; compact?: boolean }) {
  const set = (patch: Partial<OptimizerSettingsValue>) => onChange({ ...v, ...patch });
  const regimeKey = v.regime === 'current' ? state?.currentRegime : v.regime;
  const selection = v.bands === 'mandate' && state?.mandateSelection ? state.mandateSelection : state?.selection;
  const pick = v.regime !== 'static' && selection && regimeKey ? selection[regimeKey] : selection?.[state?.currentRegime];
  const nextProb = state?.nextMonthProbs?.[state?.currentRegime];
  const setBand = (k: keyof OptimizerSettingsValue['assetBands'], i: 0 | 1, val: string) =>
    set({ assetBands: { ...v.assetBands, [k]: (i === 0 ? [val, v.assetBands[k][1]] : [v.assetBands[k][0], val]) as Band } });
  const setSector = (g: string, i: 0 | 1, val: string) => {
    const cur = v.sectors[g] ?? ['', ''];
    set({ sectors: { ...v.sectors, [g]: (i === 0 ? [val, cur[1]] : [cur[0], val]) as Band } });
  };

  return (
    <div className="space-y-4">
      <div className={`grid gap-4 md:grid-cols-2 ${compact ? 'lg:grid-cols-3' : 'lg:grid-cols-4'}`}>
        <label className="text-xs font-medium text-[#63768e]">Regime
          <select value={v.regime} onChange={(e) => set({ regime: e.target.value })} className={input}>
            <option value="current">Current: {state?.currentRegime ?? '…'}{nextProb ? ` (${Math.round(nextProb * 100)}% next month)` : ''}</option>
            {REGIME_LIST.map((k) => <option key={k} value={k}>What if: {k}</option>)}
            <option value="static">No regime (long-run averages)</option>
          </select>
        </label>
        {!v.custom && (
          <label className="text-xs font-medium text-[#63768e]">Asset-class bands
            <select value={v.bands} onChange={(e) => set({ bands: e.target.value as 'research' | 'mandate' })} className={input}>
              <option value="research">Research: equity {state?.constraints ? `${Math.round(state.constraints.assetClassBands.equity[0] * 100)}–${Math.round(state.constraints.assetClassBands.equity[1] * 100)}%` : '…'}</option>
              {state?.mandateBands && <option value="mandate">Mandate-centred: equity 75–85% (exploratory)</option>}
            </select>
          </label>
        )}
        <label className="text-xs font-medium text-[#63768e]">Max per stock (%)
          <input type="number" min="0.5" max="50" step="0.5" value={v.stockCap} onChange={(e) => set({ stockCap: e.target.value })} className={input} />
        </label>
        {!compact && (
          <label className="text-xs font-medium text-[#63768e]">Max per GICS sector (%, optional)
            <input type="number" min="5" max="100" step="5" value={v.sectorCap} placeholder="none" onChange={(e) => set({ sectorCap: e.target.value })} className={input} />
          </label>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e3e9f1] bg-[#f7f9fc] px-4 py-3">
        <p className="text-sm text-[#334155]">
          {v.custom
            ? 'Custom settings: your optimizer, parameters and limits replace the research preset.'
            : v.regime === 'static'
              ? 'No regime: long-run factor averages, with the research choice for the current regime.'
              : pick ? <>Research preset for <strong>{regimeKey}</strong>: {describeChoice(pick.kind, pick.params, pick.profile)}.</> : 'Loading the research choice…'}
        </p>
        <Segmented label="Settings" value={v.custom ? 'custom' : 'preset'} onChange={(x) => set({ custom: x === 'custom' })}
          options={[['preset', 'Research preset'], ['custom', 'Custom settings']] as const} />
      </div>

      {v.custom && (
        <div className="space-y-5 rounded-xl border border-[#e3e9f1] p-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Optimizer</p>
            <div className="mt-2 grid gap-2 md:grid-cols-3">
              {([
                ['rmvo', 'Robust MVO', 'Return vs risk, holding back where forecasts are least reliable.'],
                ['cvar', 'Mean-CVaR', 'Return minus a penalty on the average loss in the worst months.'],
                ['erc', 'Risk budgeting', 'No return forecasts; each asset class takes a set share of risk.'],
              ] as const).map(([k, name, d]) => (
                <button key={k} type="button" role="radio" aria-checked={v.kind === k} onClick={() => set({ kind: k })}
                  className={`rounded-xl border p-3 text-left transition-colors ${v.kind === k ? 'border-[#257de0] bg-[#f2f7fd] ring-2 ring-[#257de0]/15' : 'border-[#e3e9f1] bg-white hover:border-[#c7d2df]'}`}>
                  <span className="block text-sm font-semibold text-[#172f50]">{name}</span>
                  <span className="mt-0.5 block text-xs text-[#63768e]">{d}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {v.kind === 'rmvo' && (['kappa', 'gamma'] as const).map((p) => (
                <label key={p} className="text-xs font-medium text-[#63768e]">{p === 'kappa' ? 'κ: distrust of forecasts (0–3)' : 'γ: risk aversion (1–20)'}
                  <input type="number" step="0.5" value={v.params[p]} onChange={(e) => set({ params: { ...v.params, [p]: e.target.value } })} className={input} />
                </label>
              ))}
              {v.kind === 'cvar' && (['lam', 'alpha'] as const).map((p) => (
                <label key={p} className="text-xs font-medium text-[#63768e]">{p === 'lam' ? 'λ: tail-risk aversion (1–10)' : 'α: confidence (0.9–0.99)'}
                  <input type="number" step={p === 'lam' ? '0.5' : '0.005'} value={v.params[p]} onChange={(e) => set({ params: { ...v.params, [p]: e.target.value } })} className={input} />
                </label>
              ))}
              {v.kind === 'erc' && (
                <label className="text-xs font-medium text-[#63768e]">Risk budgets
                  <select value={v.params.budgets} onChange={(e) => set({ params: { ...v.params, budgets: e.target.value } })} className={input}>
                    <option value="static">Static (70/20/10)</option>
                    <option value="regime">Regime-specific</option>
                  </select>
                </label>
              )}
              <label className="text-xs font-medium text-[#63768e]">Regime tilts (from the research)
                <select value={v.profile} onChange={(e) => set({ profile: e.target.value })} className={input}>
                  <option value="base">None</option>
                  <option value="sector">Cyclical / defensive limits</option>
                  <option value="factor">Beta and factor floors</option>
                  <option value="full">All tilts and geography</option>
                </select>
              </label>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Asset-class weights (%)</p>
              <div className="mt-2 space-y-2">
                {([['equity', 'Equity'], ['fi', 'Fixed income'], ['alt', 'Alternatives']] as const).map(([k, label]) => (
                  <div key={k} className="grid grid-cols-[110px_1fr_1fr] items-center gap-2">
                    <span className="text-sm text-[#334155]">{label}</span>
                    <input aria-label={`${label} minimum`} type="number" min="0" max="100" value={v.assetBands[k][0]} onChange={(e) => setBand(k, 0, e.target.value)} className="rounded-lg border border-[#d7e0eb] px-2.5 py-1.5 text-sm tabular-nums" placeholder="min" />
                    <input aria-label={`${label} maximum`} type="number" min="0" max="100" value={v.assetBands[k][1]} onChange={(e) => setBand(k, 1, e.target.value)} className="rounded-lg border border-[#d7e0eb] px-2.5 py-1.5 text-sm tabular-nums" placeholder="max" />
                  </div>
                ))}
                <p className="text-[11px] text-[#94a3b8]">Minimum and maximum share of the portfolio. Minimums must total ≤ 100% and maximums ≥ 100%.</p>
              </div>
              <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Fixed income</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                <label className="text-xs font-medium text-[#63768e]">Duration min (yrs)
                  <input type="number" min="0" max="30" step="0.5" value={v.durLo} onChange={(e) => set({ durLo: e.target.value })} className={input} />
                </label>
                <label className="text-xs font-medium text-[#63768e]">Duration max (yrs)
                  <input type="number" min="0" max="30" step="0.5" value={v.durHi} onChange={(e) => set({ durHi: e.target.value })} className={input} />
                </label>
                <label className="text-xs font-medium text-[#63768e]">Credit max (%)
                  <input type="number" min="0" max="100" value={v.creditMax} onChange={(e) => set({ creditMax: e.target.value })} className={input} />
                </label>
              </div>
              <p className="mt-1 text-[11px] text-[#94a3b8]">Duration is the average of the bond sleeve; credit covers high-yield and EM debt.</p>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Sector weights (% of portfolio, blank = no limit)</p>
              <div className="mt-2 grid grid-cols-[1fr_72px_72px] gap-x-2 gap-y-1.5">
                <span /><span className="text-[11px] text-[#94a3b8]">min</span><span className="text-[11px] text-[#94a3b8]">max</span>
                {GICS.map((g) => (
                  <Fragment key={g}>
                    <span className="self-center truncate text-sm text-[#334155]">{g}</span>
                    <input aria-label={`${g} minimum`} type="number" min="0" max="100" value={v.sectors[g]?.[0] ?? ''} onChange={(e) => setSector(g, 0, e.target.value)} className="rounded-lg border border-[#d7e0eb] px-2 py-1 text-sm tabular-nums" />
                    <input aria-label={`${g} maximum`} type="number" min="0" max="100" value={v.sectors[g]?.[1] ?? ''} onChange={(e) => setSector(g, 1, e.target.value)} className="rounded-lg border border-[#d7e0eb] px-2 py-1 text-sm tabular-nums" />
                  </Fragment>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-[#94a3b8]">Applies to stocks and sector ETFs together.</p>
            </div>
          </div>
          <button type="button" onClick={() => onChange({ ...defaultSettings(state), regime: v.regime, custom: true })} className="text-xs font-medium text-[#1d5fae] hover:underline">Reset to the research values</button>
        </div>
      )}
    </div>
  );
}
