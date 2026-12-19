/** CSV helpers for moving ticker lists between the stock filter, the optimizer and spreadsheets. */

function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

const TICKER = /^[A-Z0-9][A-Z0-9.\-]{0,14}$/;

/**
 * Reads tickers from CSV text. Uses a column named ticker, symbol or code when there is a header row,
 * otherwise the first column. Returns unique, upper-cased symbols in file order.
 */
export function parseTickerCsv(text: string): { tickers: string[]; column: string | null } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { tickers: [], column: null };
  const header = splitLine(lines[0]).map((h) => h.toLowerCase());
  let col = header.findIndex((h) => ['ticker', 'symbol', 'code', 'tickers'].includes(h));
  const hasHeader = col >= 0 || !TICKER.test(splitLine(lines[0])[0]?.toUpperCase() ?? '');
  if (col < 0) col = 0;
  const seen = new Set<string>();
  for (const line of lines.slice(hasHeader ? 1 : 0)) {
    const t = (splitLine(line)[col] ?? '').toUpperCase();
    if (TICKER.test(t)) seen.add(t);
  }
  return { tickers: [...seen], column: hasHeader ? splitLine(lines[0])[col] : null };
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\n');
}

export function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const blob = new Blob([toCsv(header, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
