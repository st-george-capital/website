/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  experimental: {
    // The Regime Allocation report and its data are served only through members-only API routes.
    outputFileTracingIncludes: {
      '/api/portfolio-lab/report': ['./reports/regime-allocation/report.pdf'],
      '/api/portfolio-lab/regime': ['./reports/regime-allocation/dashboard.json'],
      '/api/portfolio-lab/optimize': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json'],
      '/api/portfolio-lab/universe': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json'],
      '/api/portfolio-lab/analyze': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json'],
      '/api/portfolio-lab/compare': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json'],
      '/api/portfolio-lab/search': ['./reports/portfolio-lab/symbols.json'],
      '/api/portfolio-lab/run-model': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json', './reports/portfolio-lab/symbols.json'],
      '/api/portfolio-lab/stock/[ticker]': ['./reports/portfolio-lab/sp500-universe.json', './reports/portfolio-lab/symbols.json'],
      '/api/portfolio-lab/rebalance': ['./reports/regime-allocation/dashboard.json', './reports/portfolio-lab/sp500-universe.json', './reports/portfolio-lab/symbols.json'],
    },
  },
};

export default nextConfig;
