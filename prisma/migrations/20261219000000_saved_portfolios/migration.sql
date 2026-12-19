-- Saved portfolios (Portfolio Lab, Beta): screened or optimized portfolios saved with the model,
-- settings and data version that produced them, so they can be re-run and compared. Additive only.
CREATE TABLE IF NOT EXISTS "saved_portfolios" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "modelId" TEXT NOT NULL,
  "modelVersion" TEXT,
  "params" JSONB NOT NULL DEFAULT '{}',
  "holdings" JSONB NOT NULL,
  "asOfDate" TIMESTAMP(3) NOT NULL,
  "dataVersion" JSONB NOT NULL DEFAULT '{}',
  "notes" TEXT,
  "createdById" TEXT,
  "createdByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archivedAt" TIMESTAMP(3),
  CONSTRAINT "saved_portfolios_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "saved_portfolios_createdAt_idx" ON "saved_portfolios"("createdAt");
CREATE INDEX IF NOT EXISTS "saved_portfolios_modelId_idx" ON "saved_portfolios"("modelId");
