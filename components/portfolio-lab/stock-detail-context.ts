'use client';

import { createContext, useContext } from 'react';

/** Opens the stock detail panel; null when no provider is mounted (cells then render as plain text). */
export const StockDetailContext = createContext<((ticker: string) => void) | null>(null);
export const useStockDetail = () => useContext(StockDetailContext);
