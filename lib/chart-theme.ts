/** Shared palette for analytical figures; colour is reserved for series and direction. */
export const chartTheme = {
  primary: '#214a79', secondary: '#8fa5be', ink: '#172f50', grid: '#e5eaf1',
  positive: '#426c65', negative: '#9b6570', muted: '#63768e',
};
export const chartTooltipStyle = {
  background: '#fff', border: '1px solid #d7e0eb', borderRadius: 3,
  boxShadow: '0 4px 16px #172f5010', color: '#172f50', fontSize: 12,
};

/**
 * Series colours for comparison charts (portfolio vs benchmark), validated with the dataviz
 * palette checker: CVD ΔE 26.6, normal-vision ΔE 35.2. The benchmark orange is under 3:1 on white,
 * so charts using it always carry a legend and a table of the same numbers.
 */
export const chartSeries = {
  primary: '#257de0',
  comparison: '#f47230',
  third: '#00b894',
  fourth: '#f2a600',
  divergingNegative: '#ec4647',
  divergingMidpoint: '#efefef',
  divergingPositive: '#257de0',
};

