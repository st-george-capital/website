import type { Prisma } from '@prisma/client';

/**
 * Our Take articles: members write drafts and submit them; only admins publish.
 * Drafts are private to their author and admins. Published articles are public.
 */

export interface ArticleViewer {
  userId: string;
  role?: string | null;
}

interface ArticleAccessFields {
  published: boolean;
  createdById: string | null;
}

const MEMBER_ROLES = new Set(['user', 'editor', 'admin']);

export const isArticleAdmin = (viewer: ArticleViewer | null) => viewer?.role === 'admin';
export const isArticleMember = (viewer: ArticleViewer | null) => !!viewer && MEMBER_ROLES.has(viewer.role ?? '');

/**
 * Which articles a viewer may list: everything for admins, published plus their own drafts for members,
 * published only otherwise. ownIds are the articles the viewer wrote (from lib/articles/draft-meta).
 */
export function articleVisibilityWhere(viewer: ArticleViewer | null, ownIds: string[] = []): Prisma.ArticleWhereInput {
  if (isArticleAdmin(viewer)) return {};
  if (viewer && isArticleMember(viewer) && ownIds.length) return { OR: [{ published: true }, { id: { in: ownIds } }] };
  return { published: true };
}

export function canViewArticle(article: ArticleAccessFields, viewer: ArticleViewer | null) {
  return article.published || isArticleAdmin(viewer) || (!!viewer && article.createdById === viewer.userId);
}

/** Admins edit anything. A member edits only their own article, and only until it is published. */
export function canEditArticle(article: ArticleAccessFields, viewer: ArticleViewer | null) {
  if (isArticleAdmin(viewer)) return true;
  return !!viewer && isArticleMember(viewer) && !article.published && article.createdById === viewer.userId;
}
