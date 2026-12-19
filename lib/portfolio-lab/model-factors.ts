/** The ten factors of the Regime Allocation factor model, in research order. */
export const MODEL_FACTORS = ['MKT', 'SMB', 'HML', 'RMW', 'CMA', 'MOM', 'TERM', 'DEF', 'XUS', 'CAD'] as const;
export const K = MODEL_FACTORS.length;

/**
 * Factors each asset is regressed on (research v2, config.factor_set). Equity: Fama-French 5 + momentum,
 * plus the international market for non-US equity and the Canadian dollar for Canadian equity or CAD
 * listings. Fixed income: duration (TERM) and credit (DEF), plus CAD for CAD listings. Alternatives:
 * equity market, international market, duration and credit. Loadings on other factors are zero.
 */
export function factorSet(assetClass: string, region?: string | null, cad = false): number[] {
  const idx = (names: string[]) => names.map((f) => MODEL_FACTORS.indexOf(f as (typeof MODEL_FACTORS)[number]));
  if (assetClass === 'equity') {
    const out = ['MKT', 'SMB', 'HML', 'RMW', 'CMA', 'MOM'];
    if (region && region !== 'US') out.push('XUS');
    if (cad || region === 'Canada') out.push('CAD');
    return idx(out);
  }
  if (assetClass === 'fi') return idx(['TERM', 'DEF', ...(cad ? ['CAD'] : [])]);
  return idx(['MKT', 'XUS', 'TERM', 'DEF', ...(cad ? ['CAD'] : [])]);
}
