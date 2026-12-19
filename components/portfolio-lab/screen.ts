/**
 * Regime screen for single stocks (research section "Regime-aware screening"): each signal is z-scored
 * across the S&P 500 (winsorised at ±3) and combined with the current regime's information-coefficient
 * weights: score = Σ_s w_s z_s. The research learned the weights on sector, style and country ETFs, so
 * applying them to single stocks is an extrapolation.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;

const F = { MKT: 0, SMB: 1, HML: 2, RMW: 3, CMA: 4, MOM: 5 } as const;
export const loadingOf = (r: Row, f: keyof typeof F) => (r.loadings ? r.loadings[F[f]] : null);

export const SIGNAL_OF: Record<string, (r: Row) => number | null | undefined> = {
  mom12_1: (r) => r.mom12_1,
  mom6_1: (r) => r.mom6_1,
  lowvol: (r) => (r.vol1y == null ? null : -r.vol1y),
  trend: (r) => r.trend10m,
  regime_mu: (r) => r.expectedReturn,
  value: (r) => loadingOf(r, 'HML'),
  quality: (r) => loadingOf(r, 'RMW'),
};

export const SIGNAL_NAMES: Record<string, string> = {
  mom12_1: '12-month momentum', mom6_1: '6-month momentum', lowvol: 'Low volatility', trend: 'Price trend',
  regime_mu: 'Regime expected return', value: 'Value', quality: 'Quality (profitability)',
};

/** What a high score on each signal means, in words (for explanations). */
export const SIGNAL_PHRASE: Record<string, string> = {
  mom12_1: 'strong 12-month momentum', mom6_1: 'strong 6-month momentum', lowvol: 'low volatility', trend: 'price above its 10-month average',
  regime_mu: 'high expected return in this regime', value: 'value tilt', quality: 'high profitability',
};

export interface ScreenResult { score: number; contributions: Record<string, number> }

export function screenScores(rows: Row[], weights: Record<string, number> | undefined): Map<string, ScreenResult> {
  const out = new Map<string, ScreenResult>();
  if (!weights) return out;
  const z: Record<string, Map<string, number>> = {};
  for (const [s, fn] of Object.entries(SIGNAL_OF)) {
    const vals = rows.map((r) => [r.ticker, fn(r)] as const).filter(([, v]) => v !== null && v !== undefined && Number.isFinite(v)) as [string, number][];
    const m = vals.reduce((a, [, v]) => a + v, 0) / Math.max(vals.length, 1);
    const sd = Math.sqrt(vals.reduce((a, [, v]) => a + (v - m) ** 2, 0) / Math.max(vals.length - 1, 1));
    z[s] = new Map(vals.map(([t, v]) => [t, sd > 0 ? Math.max(-3, Math.min(3, (v - m) / sd)) : 0]));
  }
  for (const r of rows) {
    if (!r.loadings) continue;
    let score = 0;
    const contributions: Record<string, number> = {};
    for (const [s, w] of Object.entries(weights)) {
      const c = w * (z[s]?.get(r.ticker) ?? 0);
      contributions[s] = c;
      score += c;
    }
    out.set(r.ticker, { score, contributions });
  }
  return out;
}

/** The two signals that add most to a stock's score, in words. */
export function topReasons(contributions: Record<string, number>, n = 2): string[] {
  return Object.entries(contributions).filter(([, c]) => c > 0.02).sort((a, b) => b[1] - a[1]).slice(0, n).map(([s]) => SIGNAL_PHRASE[s] ?? s);
}
