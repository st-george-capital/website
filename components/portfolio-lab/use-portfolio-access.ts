'use client';

import { useEffect, useState } from 'react';

export interface PortfolioAccess {
  loading: boolean;
  isMember: boolean;
  isPortfolioManager: boolean;
}

/**
 * Asks the server what the signed-in user may do with the fund portfolio. This only decides
 * which buttons to show; every write route checks the Portfolio Manager grant again itself.
 */
export function usePortfolioAccess(): PortfolioAccess {
  const [access, setAccess] = useState<PortfolioAccess>({ loading: true, isMember: false, isPortfolioManager: false });
  useEffect(() => {
    let cancelled = false;
    fetch('/api/portfolio-lab/me', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        setAccess({ loading: false, isMember: !!data?.isMember, isPortfolioManager: !!data?.isPortfolioManager });
      })
      .catch(() => !cancelled && setAccess({ loading: false, isMember: false, isPortfolioManager: false }));
    return () => {
      cancelled = true;
    };
  }, []);
  return access;
}
