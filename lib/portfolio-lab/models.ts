/**
 * Portfolio models available across the Stock Screen, Portfolio Lab and Regime-Aware Optimizer.
 * Each saved portfolio and exported CSV records the model id, its settings and the data version, so a
 * result can be re-run and compared with another model later. Add new models here.
 */
export type ModelKind = 'screen' | 'optimizer' | 'benchmark' | 'manual';

export interface PortfolioModel {
  id: string;
  name: string;
  kind: ModelKind;
  description: string;
  /** Where the model runs in the dashboard. */
  tool: 'stock-screen' | 'portfolio-lab' | 'regime-optimizer';
  /** Whether the Lab's Optimizer tab can run it on a list of tickers. */
  runnable: boolean;
}

export const PORTFOLIO_MODELS: PortfolioModel[] = [
  {
    id: 'regime-optimizer', name: 'Regime-aware optimizer', kind: 'optimizer', tool: 'regime-optimizer', runnable: true,
    description: 'The optimizer and constraints the research selected for the current macro regime (or custom settings), with the fixed-income and alternatives sleeve.',
  },
  {
    id: 'equal-weight', name: 'Equal weight', kind: 'optimizer', tool: 'portfolio-lab', runnable: true,
    description: 'Every holding gets the same weight. A simple, hard-to-beat baseline.',
  },
  {
    id: 'inverse-vol', name: 'Inverse volatility', kind: 'optimizer', tool: 'portfolio-lab', runnable: true,
    description: 'Weights proportional to 1 / one-year volatility, so calmer holdings get more weight.',
  },
  {
    id: 'regime-stock-screen', name: 'Regime stock screen (research)', kind: 'screen', tool: 'stock-screen', runnable: false,
    description: 'The point-in-time S&P 500 screen backtested in the research: largest stocks by market cap, ranked on the factor profile for the current regime.',
  },
  {
    id: 'stock-screen', name: 'Stock screen (custom filters)', kind: 'screen', tool: 'stock-screen', runnable: false,
    description: 'S&P 500 stocks matching the filters chosen in the Stock Screen.',
  },
  {
    id: 'benchmark-8020', name: '80/20 benchmark', kind: 'benchmark', tool: 'portfolio-lab', runnable: false,
    description: '80% SPY and 20% IEF, rebalanced monthly: the fund mandate the models are measured against.',
  },
  {
    id: 'manual', name: 'Manual basket', kind: 'manual', tool: 'portfolio-lab', runnable: false,
    description: 'Holdings and weights entered by hand.',
  },
];

export const modelById = (id: string) => PORTFOLIO_MODELS.find((m) => m.id === id);

export const BENCHMARK_8020 = [
  { ticker: 'SPY', weight: 0.8 },
  { ticker: 'IEF', weight: 0.2 },
];
