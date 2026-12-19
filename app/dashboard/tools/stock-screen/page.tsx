'use client';

import { REGIME_OPTIMIZER_HANDOFF } from '@/lib/portfolio-lab/handoff';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ToolPageHeader } from '@/components/tool-page-header';
import { BetaBadge } from '@/components/portfolio-lab/portfolio-manager-badge';
import { StockFilterPanel, type ScreenHandoff } from '@/components/portfolio-lab/stock-filter-panel';
import { StockDetailProvider } from '@/components/portfolio-lab/stock-detail-drawer';
import { LAB_OPTIMIZE_HANDOFF } from '@/components/portfolio-lab/lab-optimizer';


/* eslint-disable @typescript-eslint/no-explicit-any */
export default function StockScreenPage() {
  const router = useRouter();
  const [research, setResearch] = useState<any>(null);
  useEffect(() => {
    fetch('/api/portfolio-lab/regime').then((r) => r.json()).then((j) => setResearch(j.run ?? null)).catch(() => undefined);
  }, []);
  const toOptimizer = (h: ScreenHandoff) => {
    sessionStorage.setItem(REGIME_OPTIMIZER_HANDOFF, JSON.stringify({ tickers: h.tickers, name: h.name }));
    router.push('/dashboard/tools/regime-allocation');
  };
  const toLab = (h: ScreenHandoff) => {
    sessionStorage.setItem(LAB_OPTIMIZE_HANDOFF, JSON.stringify({ tickers: h.tickers, name: h.name }));
    router.push('/dashboard/tools/portfolio-lab?tab=optimize');
  };
  return (
    <StockDetailProvider>
      <div className="space-y-6">
        <ToolPageHeader
          category="Portfolio construction"
          title="Stock Screen"
          badge={<BetaBadge />}
          description="Filter the S&P 500 on size, valuation, quality, momentum and factor exposures, or apply the backtested regime screen. Click any stock for news and multiples; save or export the list, or send it to an optimizer."
        />
        <StockFilterPanel research={research} onOptimize={toOptimizer} onLab={toLab} />
      </div>
    </StockDetailProvider>
  );
}
