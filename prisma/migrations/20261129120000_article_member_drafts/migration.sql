-- Member drafts for Our Take articles: who wrote the draft, and when it was sent to an admin for review.
-- Additive and idempotent. Existing articles keep createdById = NULL and stay admin-managed.
ALTER TABLE "Article"
ADD COLUMN IF NOT EXISTS "createdById" TEXT,
ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Article_createdById_idx" ON "Article"("createdById");
