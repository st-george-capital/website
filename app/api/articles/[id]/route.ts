import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { canEditArticle, canViewArticle, isArticleAdmin, type ArticleViewer } from '@/lib/articles/access';
import { readDraftMeta, updateDraftMeta, withMeta, type DraftMeta } from '@/lib/articles/draft-meta';
import { refreshPublicArticlePages } from '@/lib/articles/refresh-public';

// Force dynamic rendering to prevent static generation issues
export const dynamic = 'force-dynamic';

type Params = { params: { id: string } };

async function getViewer(): Promise<ArticleViewer | null> {
  const session = await getSession();
  return session?.user?.id ? { userId: session.user.id, role: session.user.role } : null;
}

/** The article with its draft author and review status, or null if it does not exist. */
async function load(id: string) {
  const article = await prisma.article.findUnique({ where: { id } });
  return article ? withMeta(article, await readDraftMeta()) : null;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const notFound = () => NextResponse.json({ error: 'Article not found' }, { status: 404 });

function saveError(error: any, action: string) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return NextResponse.json({ error: 'Another article already uses this URL slug. Change the slug and try again.' }, { status: 409 });
  }
  console.error(`Error ${action} article:`, error);
  return NextResponse.json({ error: `Failed to ${action} article` }, { status: 500 });
}

/** Publication fields only an admin may set. Publishing keeps an existing date, or uses the chosen or current date. */
function publication(data: any, current: { published: boolean; publishedAt: Date | null }) {
  const out: Prisma.ArticleUpdateInput = {};
  if (typeof data.featured === 'boolean') out.featured = data.featured;
  if (typeof data.published === 'boolean') {
    out.published = data.published;
    out.publishedAt = data.published
      ? (data.publishedAt ? new Date(data.publishedAt) : current.published && current.publishedAt ? current.publishedAt : new Date())
      : null;
  }
  return out;
}

/** Saves the article and its review status, and returns the article as the dashboard expects it. */
async function save(id: string, update: Prisma.ArticleUpdateInput, metaChange: Partial<DraftMeta> | null, current: { slug: string; createdById: string | null; submittedAt: string | null }) {
  const article = await prisma.article.update({ where: { id }, data: update });
  if (metaChange) await updateDraftMeta(id, metaChange);
  refreshPublicArticlePages(current.slug, article.slug);
  return { ...article, createdById: current.createdById, submittedAt: current.submittedAt, ...(metaChange ?? {}) };
}

// GET /api/articles/[id] - drafts are visible only to their author and admins (404 for everyone else)
export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const viewer = await getViewer();
    const article = await load(params.id);
    if (!article || !canViewArticle(article, viewer)) return notFound();
    return NextResponse.json({ ...article, canEdit: canEditArticle(article, viewer) });
  } catch (error) {
    console.error('Error fetching article:', error);
    return NextResponse.json({ error: 'Failed to fetch article' }, { status: 500 });
  }
}

// PUT /api/articles/[id] - full edit. Members edit their own unpublished drafts; admins edit anything and publish.
export async function PUT(req: NextRequest, { params }: Params) {
  try {
    const viewer = await getViewer();
    const current = await load(params.id);
    if (!current || !canViewArticle(current, viewer)) return notFound();
    if (!canEditArticle(current, viewer)) {
      return NextResponse.json({ error: 'Only admins can edit a published article.' }, { status: 403 });
    }
    const data = await req.json();
    const update: Prisma.ArticleUpdateInput = {
      title: data.title,
      slug: data.slug ? slugify(data.slug) : undefined,
      excerpt: data.excerpt,
      content: data.content,
      coverImage: data.coverImage || null,
      author: data.author,
      division: data.division,
      tags: data.tags,
    };
    let metaChange: Partial<DraftMeta> | null = null;
    if (typeof data.submit === 'boolean' && !current.published) metaChange = { submittedAt: data.submit ? new Date().toISOString() : null };
    if (isArticleAdmin(viewer)) {
      Object.assign(update, publication(data, current));
      if (data.published === true && current.submittedAt) metaChange = { submittedAt: null };
    }
    return NextResponse.json(await save(params.id, update, metaChange, current));
  } catch (error: any) {
    return saveError(error, 'update');
  }
}

// PATCH /api/articles/[id] - quick actions: admins publish, unpublish or feature; authors submit or withdraw a draft.
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const viewer = await getViewer();
    const current = await load(params.id);
    if (!current || !canViewArticle(current, viewer)) return notFound();
    const data = await req.json();

    const update: Prisma.ArticleUpdateInput = {};
    let metaChange: Partial<DraftMeta> | null = null;
    if (typeof data.submit === 'boolean') {
      if (!canEditArticle(current, viewer) || current.published) {
        return NextResponse.json({ error: 'This article cannot be submitted.' }, { status: 403 });
      }
      metaChange = { submittedAt: data.submit ? new Date().toISOString() : null };
    }
    if (typeof data.published === 'boolean' || typeof data.featured === 'boolean') {
      if (!isArticleAdmin(viewer)) {
        return NextResponse.json({ error: 'Only admins can publish or feature articles.' }, { status: 403 });
      }
      Object.assign(update, publication(data, current));
      if (data.published === true && current.submittedAt) metaChange = { submittedAt: null };
    }
    if (!Object.keys(update).length && !metaChange) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });

    return NextResponse.json(await save(params.id, update, metaChange, current));
  } catch (error: any) {
    return saveError(error, 'update');
  }
}

// DELETE /api/articles/[id] - admins delete anything; authors delete their own unpublished drafts
export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    const viewer = await getViewer();
    const current = await load(params.id);
    if (!current || !canViewArticle(current, viewer)) return notFound();
    if (!canEditArticle(current, viewer)) {
      return NextResponse.json({ error: 'Only admins can delete a published article.' }, { status: 403 });
    }
    await prisma.article.delete({ where: { id: params.id } });
    await updateDraftMeta(params.id, null);
    refreshPublicArticlePages(current.slug);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting article:', error);
    return NextResponse.json({ error: 'Failed to delete article' }, { status: 500 });
  }
}
