'use client';

/**
 * Shared building blocks for the Portfolio Lab, Regime Allocation and Holdings analysis pages:
 * ticker logos, stat tiles, segmented controls, notices and table cells, in the site's navy/slate style.
 */
import { useState } from 'react';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Info, Minus } from 'lucide-react';
import manifest from '@/lib/portfolio-lab/logo-manifest.json';
import { useStockDetail } from '@/components/portfolio-lab/stock-detail-context';

const LOGOS = new Set(manifest as string[]);

export const INK = { strong: '#172f50', body: '#334155', muted: '#63768e', line: '#d7e0eb', hair: '#eef2f6', surface: '#f7f9fc', accent: '#214a79' };

/** Display form of a ticker: Alpha Vantage's TSX suffix (.TRT) is shown as .TO. */
export function displayTicker(t: string): string {
  return t.toUpperCase().replace(/\.TRT$/, '.TO').replace(/\.TRV$/, '.V');
}

const BADGE_TONES = ['#214a79', '#2f6f73', '#6b4f9e', '#8a5a2b', '#2b6a4a', '#7a3b52', '#3f5d8a', '#5b6472'];

export function TickerLogo({ ticker, size = 28, className = '' }: { ticker: string; size?: number; className?: string }) {
  const t = displayTicker(ticker);
  const [failed, setFailed] = useState(false);
  const box = { width: size, height: size, minWidth: size };
  if (LOGOS.has(t) && !failed) {
    return (
      <span className={`inline-flex items-center justify-center overflow-hidden rounded-full bg-white ring-1 ring-[#e3e9f1] ${className}`} style={box}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/logos/${encodeURIComponent(t)}.png`} alt="" width={size} height={size} loading="lazy" onError={() => setFailed(true)}
          className="h-full w-full object-contain p-[3px]" />
      </span>
    );
  }
  const base = t.replace(/\.(TO|V)$/, '');
  let h = 0;
  for (const ch of base) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span aria-hidden className={`inline-flex items-center justify-center rounded-full font-semibold text-white ${className}`}
      style={{ ...box, background: BADGE_TONES[h % BADGE_TONES.length], fontSize: Math.max(9, size * 0.36) }}>
      {base.slice(0, base.length > 3 ? 2 : 3)}
    </span>
  );
}

/** Logo, ticker and (optionally) the company name, as used in every table. */
export function TickerCell({ ticker, name, sub, size = 28 }: { ticker: string; name?: string | null; sub?: React.ReactNode; size?: number }) {
  const open = useStockDetail();
  const inner = (
    <>
      <TickerLogo ticker={ticker} size={size} />
      <span className="min-w-0">
        <span className="tk block text-sm font-semibold leading-tight text-[#172f50]">{displayTicker(ticker)}</span>
        {(name || sub) && <span className="block truncate text-xs leading-tight text-[#63768e]">{name}{name && sub ? ' · ' : ''}{sub}</span>}
      </span>
    </>
  );
  if (open && !/^(CASH|\$)/i.test(ticker)) {
    return (
      <button type="button" onClick={(e) => { e.stopPropagation(); open(displayTicker(ticker)); }} title={`Details for ${displayTicker(ticker)}`}
        className="group flex min-w-0 items-center gap-2.5 rounded-md text-left [&_.tk]:text-[#1d5fae] hover:[&_.tk]:underline">
        {inner}
      </button>
    );
  }
  return <span className="flex min-w-0 items-center gap-2.5">{inner}</span>;
}

export function Stat({ label, value, sub, delta, deltaGood, hint }: {
  label: string;
  value: string;
  sub?: string;
  /** Difference vs a comparator, already formatted, e.g. "+2.1 pts vs S&P". */
  delta?: string;
  /** Whether the delta is favourable; drives the arrow and colour (text always carries the sign). */
  deltaGood?: boolean | null;
  hint?: string;
}) {
  const Icon = deltaGood === null || deltaGood === undefined ? Minus : deltaGood ? ArrowUpRight : ArrowDownRight;
  return (
    <div className="rounded-xl border border-[#e3e9f1] bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(23,47,80,0.04)]" title={hint}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">{label}</p>
      <p className="mt-1.5 text-[22px] font-semibold leading-none tracking-tight text-[#172f50] tabular-nums">{value}</p>
      {delta && (
        <p className={`mt-2 inline-flex items-center gap-1 text-xs font-medium tabular-nums ${deltaGood === null || deltaGood === undefined ? 'text-[#63768e]' : deltaGood ? 'text-[#1f7a4d]' : 'text-[#b42318]'}`}>
          <Icon size={13} aria-hidden /> {delta}
        </p>
      )}
      {sub && <p className="mt-1 text-xs text-[#63768e] tabular-nums">{sub}</p>}
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label, size = 'md' }: {
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, React.ReactNode])[];
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-0.5 rounded-lg border border-[#e3e9f1] bg-[#f4f7fb] p-0.5">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`rounded-md font-medium transition-colors ${size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm'} ${value === v ? 'bg-white text-[#172f50] shadow-[0_1px_2px_rgba(23,47,80,0.12)]' : 'text-[#63768e] hover:text-[#172f50]'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Notice({ tone = 'info', children, title }: { tone?: 'info' | 'warn' | 'error'; children: React.ReactNode; title?: string }) {
  const styles = {
    info: 'border-[#d7e0eb] bg-[#f7f9fc] text-[#334155]',
    warn: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-800',
  }[tone];
  const Icon = tone === 'info' ? Info : AlertTriangle;
  return (
    <div className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm ${styles}`} role={tone === 'error' ? 'alert' : undefined}>
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">{title && <p className="font-semibold">{title}</p>}{children}</div>
    </div>
  );
}

export function Th({ children, right, className = '' }: { children?: React.ReactNode; right?: boolean; className?: string }) {
  return <th className={`bg-[#f7f9fc] px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] first:rounded-l-md last:rounded-r-md ${right ? 'text-right' : 'text-left'} ${className}`}>{children}</th>;
}
export function Td({ children, right, strong, className = '' }: { children?: React.ReactNode; right?: boolean; strong?: boolean; className?: string }) {
  return <td className={`px-3 py-2.5 text-sm tabular-nums ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-[#172f50]' : 'text-[#334155]'} ${className}`}>{children}</td>;
}
export function Tr({ children, onClick, active }: { children: React.ReactNode; onClick?: () => void; active?: boolean }) {
  return <tr onClick={onClick} className={`border-b border-[#eef2f6] last:border-0 ${onClick ? 'cursor-pointer' : ''} ${active ? 'bg-[#f2f7fd]' : onClick ? 'hover:bg-[#f9fbfd]' : ''}`}>{children}</tr>;
}

/** A horizontal weight bar for tables (one hue, recessive track). */
export function WeightBar({ value, max = 1, color = '#257de0' }: { value: number; max?: number; color?: string }) {
  const w = Math.max(0, Math.min(1, value / (max || 1)));
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-[#eef2f6]" aria-hidden>
      <span className="block h-full rounded-full" style={{ width: `${w * 100}%`, background: color }} />
    </span>
  );
}

export function SectionTitle({ eyebrow, title, description, action }: { eyebrow?: string; title: string; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow && <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#257de0]">{eyebrow}</p>}
        <h2 className="text-lg font-semibold tracking-tight text-[#172f50]">{title}</h2>
        {description && <p className="mt-0.5 max-w-3xl text-sm text-[#63768e]">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function Chip({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'accent' | 'good' | 'warn' }) {
  const s = { neutral: 'bg-[#eef2f6] text-[#334155]', accent: 'bg-[#e6f0fc] text-[#1d5fae]', good: 'bg-[#e7f5ee] text-[#1f7a4d]', warn: 'bg-amber-50 text-amber-800' }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${s}`}>{children}</span>;
}

/** Probability as a labelled bar (regime confidence and similar). */
export function ProbabilityBar({ label, value, color, emphasis }: { label: string; value: number; color: string; emphasis?: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,150px)_1fr_52px] items-center gap-3">
      <span className={`truncate text-sm ${emphasis ? 'font-semibold text-[#172f50]' : 'text-[#334155]'}`}>{label}</span>
      <span className="block h-2.5 overflow-hidden rounded-full bg-[#eef2f6]">
        <span className="block h-full rounded-full" style={{ width: `${Math.max(value * 100, value > 0 ? 1 : 0)}%`, background: color }} />
      </span>
      <span className="text-right text-sm font-medium tabular-nums text-[#172f50]">{value < 0.005 ? '<1%' : `${Math.round(value * 100)}%`}</span>
    </div>
  );
}

/** Blue tab styling for the portfolio tools (Stock Screen, Portfolio Lab, Regime-Aware Optimizer). */
export const PORTFOLIO_TABS_LIST = 'h-auto flex-wrap gap-1 rounded-xl border border-[#cfe1f7] bg-[#eef5fd] p-1';
export const PORTFOLIO_TABS_TRIGGER = 'rounded-lg px-3.5 py-1.5 text-[#1d5fae] hover:bg-white/70 data-[state=active]:bg-[#214a79] data-[state=active]:text-white data-[state=active]:shadow-sm';
