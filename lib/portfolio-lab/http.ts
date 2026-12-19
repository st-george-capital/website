import { NextResponse } from 'next/server';
import { InputError, TickerDataError } from './analyze';

/** Maps Portfolio Lab errors to responses: bad tickers (422, with the list), input errors (400), else 500. */
export function labErrorResponse(error: unknown, fallback: string, logLabel: string) {
  if (error instanceof TickerDataError) {
    return NextResponse.json({ error: error.message, badTickers: error.tickers }, { status: 422 });
  }
  if (error instanceof InputError || (error instanceof Error && /valid ticker|supported|weight/i.test(error.message))) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
  console.error(`${logLabel}:`, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}
