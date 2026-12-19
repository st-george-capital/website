-- Portfolio Lab (Beta): additive only. Apply with `npm run portfolio-lab:setup -- --apply`.

-- Portfolio Manager grants. Held in addition to User.role and written only by
-- scripts/portfolio-lab/grant-pm.cjs; no API route or dashboard screen writes this table.
CREATE TABLE IF NOT EXISTS "portfolio_manager_grants" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'fund',
  "grantedBy" TEXT NOT NULL,
  "note" TEXT,
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "portfolio_manager_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "portfolio_manager_grants_userId_scope_idx" ON "portfolio_manager_grants"("userId", "scope");
CREATE UNIQUE INDEX IF NOT EXISTS "portfolio_manager_grants_active_key" ON "portfolio_manager_grants"("userId", "scope") WHERE "revokedAt" IS NULL;

-- Append-only record of every trade and holding change.
CREATE TABLE IF NOT EXISTS "portfolio_audit_log" (
  "id" TEXT PRIMARY KEY,
  "actorId" TEXT,
  "actorEmail" TEXT,
  "action" TEXT NOT NULL,
  "entity" TEXT,
  "entityId" TEXT,
  "payload" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "portfolio_audit_log_createdAt_idx" ON "portfolio_audit_log"("createdAt");
CREATE INDEX IF NOT EXISTS "portfolio_audit_log_actorId_createdAt_idx" ON "portfolio_audit_log"("actorId", "createdAt");

-- Who booked each trade, and a client key so a double submit books once.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "bookedById" TEXT;
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_idempotencyKey_key" ON "Transaction"("idempotencyKey");

-- Daily FX (e.g. pair USDCAD = CAD per USD, FRED DEXCAUS).
CREATE TABLE IF NOT EXISTS "fx_rate_daily" (
  "pair" TEXT NOT NULL,
  "date" TIMESTAMP(3) NOT NULL,
  "rate" DOUBLE PRECISION NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'fred',
  CONSTRAINT "fx_rate_daily_pkey" PRIMARY KEY ("pair", "date")
);

-- Daily factor returns in decimals. region US = Fama-French US 5 factors + momentum
-- (+ TERM/DEF bond factors built from FRED yields); XUS = Fama-French developed ex-US.
CREATE TABLE IF NOT EXISTS "factor_returns_daily" (
  "region" TEXT NOT NULL,
  "date" TIMESTAMP(3) NOT NULL,
  "mktRf" DOUBLE PRECISION,
  "smb" DOUBLE PRECISION,
  "hml" DOUBLE PRECISION,
  "rmw" DOUBLE PRECISION,
  "cma" DOUBLE PRECISION,
  "mom" DOUBLE PRECISION,
  "rf" DOUBLE PRECISION,
  "term" DOUBLE PRECISION,
  "def" DOUBLE PRECISION,
  CONSTRAINT "factor_returns_daily_pkey" PRIMARY KEY ("region", "date")
);

-- Regime Allocation research runs and the monthly paper (forward) track.
CREATE TABLE IF NOT EXISTS "regime_allocation_runs" (
  "id" TEXT PRIMARY KEY,
  "kind" TEXT NOT NULL DEFAULT 'research',
  "status" TEXT NOT NULL DEFAULT 'completed',
  "asOfDate" TIMESTAMP(3) NOT NULL,
  "gitSha" TEXT,
  "configHash" TEXT NOT NULL,
  "summary" JSONB NOT NULL DEFAULT '{}',
  "payload" JSONB NOT NULL DEFAULT '{}',
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "regime_allocation_runs_createdAt_idx" ON "regime_allocation_runs"("createdAt");

CREATE TABLE IF NOT EXISTS "regime_allocation_paper_track" (
  "id" TEXT PRIMARY KEY,
  "runId" TEXT NOT NULL,
  "asOfDate" TIMESTAMP(3) NOT NULL,
  "regime" TEXT NOT NULL,
  "regimeProbs" JSONB NOT NULL DEFAULT '{}',
  "weights" JSONB NOT NULL DEFAULT '{}',
  "realizedReturn" DOUBLE PRECISION,
  "benchmarkReturn" DOUBLE PRECISION,
  "realizedThrough" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "regime_allocation_paper_track_asOfDate_key" ON "regime_allocation_paper_track"("asOfDate");
