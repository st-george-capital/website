import type { Article } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * Who wrote each member draft and when it was submitted for review. Kept in one row of the existing
 * Settings table, so the Article table keeps its original columns. The key starts with "internal:"
 * so the public settings API never returns it.
 */
export const DRAFT_META_KEY = 'internal:article-drafts';

export interface DraftMeta {
  createdById: string | null;
  submittedAt: string | null;
}
type MetaMap = Record<string, DraftMeta>;

export type ArticleWithMeta = Article & { createdById: string | null; submittedAt: string | null };

const parse = (value: string | null | undefined): MetaMap => {
  try {
    const v = JSON.parse(value || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};

export async function readDraftMeta(): Promise<MetaMap> {
  const row = await prisma.settings.findUnique({ where: { key: DRAFT_META_KEY } });
  return parse(row?.value);
}

/** Changes the metadata of one article inside a transaction that locks the row, so two saves cannot overwrite each other. */
export async function updateDraftMeta(articleId: string, change: Partial<DraftMeta> | null) {
  await prisma.$transaction(async (tx) => {
    await tx.settings.upsert({
      where: { key: DRAFT_META_KEY },
      update: {},
      create: { key: DRAFT_META_KEY, value: '{}', description: 'Our Take member drafts: author and review status per article (managed by the app)' },
    });
    const rows = await tx.$queryRaw<{ value: string }[]>`SELECT value FROM "Settings" WHERE key = ${DRAFT_META_KEY} FOR UPDATE`;
    const meta = parse(rows[0]?.value);
    if (change === null) delete meta[articleId];
    else meta[articleId] = { ...(meta[articleId] ?? { createdById: null, submittedAt: null }), ...change };
    await tx.settings.update({ where: { key: DRAFT_META_KEY }, data: { value: JSON.stringify(meta) } });
  });
}

export function withMeta(article: Article, meta: MetaMap): ArticleWithMeta {
  const m = meta[article.id];
  return { ...article, createdById: m?.createdById ?? null, submittedAt: m?.submittedAt ?? null };
}

/** Ids of the articles a member wrote. */
export function ownedArticleIds(meta: MetaMap, userId: string): string[] {
  return Object.entries(meta).filter(([, m]) => m.createdById === userId).map(([id]) => id);
}
