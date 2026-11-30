import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { articleVisibilityWhere, isArticleAdmin, isArticleMember, type ArticleViewer } from '@/lib/articles/access';
import { ownedArticleIds, readDraftMeta, updateDraftMeta, withMeta } from '@/lib/articles/draft-meta';
import { refreshPublicArticlePages } from '@/lib/articles/refresh-public';

// Force dynamic rendering and Node.js runtime to prevent static generation issues
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function getViewer(): Promise<ArticleViewer | null> {
  const session = await getSession();
  return session?.user?.id ? { userId: session.user.id, role: session.user.role } : null;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// GET /api/articles - published articles for everyone, plus own drafts for members and every draft for admins
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const viewer = await getViewer();

    const meta = viewer ? await readDraftMeta() : {};
    const filters: Prisma.ArticleWhereInput[] = [articleVisibilityWhere(viewer, viewer ? ownedArticleIds(meta, viewer.userId) : [])];
    if (searchParams.get('published') === 'true') filters.push({ published: true });
    const division = searchParams.get('division');
    if (division) filters.push({ division });
    if (searchParams.get('featured') === 'true') filters.push({ featured: true });

    const articles = await prisma.article.findMany({
      where: { AND: filters },
      orderBy: [{ publishedAt: { sort: 'desc', nulls: 'first' } }, { updatedAt: 'desc' }],
    });

    return NextResponse.json(viewer ? articles.map((a) => withMeta(a, meta)) : articles);
  } catch (error) {
    console.error('Error fetching articles:', error);
    return NextResponse.json({ error: 'Failed to fetch articles' }, { status: 500 });
  }
}

// POST /api/articles - members create drafts; only admins may publish or feature
export async function POST(req: NextRequest) {
  try {
    const viewer = await getViewer();
    if (!viewer || !isArticleMember(viewer)) {
      return NextResponse.json({ error: 'Sign in as a member to write articles.' }, { status: 403 });
    }
    const admin = isArticleAdmin(viewer);
    const data = await req.json();

    if (!data.title || !data.excerpt || !data.content || !data.author || !data.division) {
      return NextResponse.json({ error: 'Title, excerpt, content, author and division are required.' }, { status: 400 });
    }

    const publish = admin && !!data.published;
    const article = await prisma.article.create({
      data: {
        title: data.title,
        slug: slugify(data.slug || data.title),
        excerpt: data.excerpt,
        content: data.content,
        coverImage: data.coverImage || null,
        author: data.author,
        division: data.division,
        tags: data.tags || '',
        featured: admin ? !!data.featured : false,
        published: publish,
        publishedAt: publish ? (data.publishDate ? new Date(data.publishDate) : new Date()) : null,
      },
    });
    const meta = { createdById: viewer.userId, submittedAt: !publish && data.submit ? new Date().toISOString() : null };
    await updateDraftMeta(article.id, meta);
    refreshPublicArticlePages(article.slug);

    return NextResponse.json({ ...article, ...meta }, { status: 201 });
  } catch (error: any) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'Another article already uses this URL slug. Change the slug and try again.' }, { status: 409 });
    }
    console.error('Error creating article:', error);
    return NextResponse.json({ error: 'Failed to create article' }, { status: 500 });
  }
}
