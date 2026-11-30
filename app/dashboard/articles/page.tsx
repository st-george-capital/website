'use client';

import { DashboardLoadError } from '@/components/dashboard-load-error';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/button';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/card';
import { Plus, Edit, Trash2, Eye, EyeOff, Megaphone, Send, Undo2, ExternalLink } from 'lucide-react';

interface Article {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  author: string;
  division: string;
  published: boolean;
  featured: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string | null;
  submittedAt: string | null;
}

type Filter = 'all' | 'review' | 'drafts' | 'published';
const MEMBER_ROLES = ['user', 'editor', 'admin'];

export default function ArticlesPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const isAdmin = session?.user?.role === 'admin';
  const canWrite = MEMBER_ROLES.includes(session?.user?.role ?? '');
  const userId = session?.user?.id;

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login');
  }, [status, router]);

  useEffect(() => {
    if (status === 'authenticated') fetchArticles();
  }, [status]);

  const fetchArticles = async () => {
    setLoadError(false);
    try {
      const res = await fetch('/api/articles');
      if (!res.ok) throw new Error('Request failed');
      setArticles(await res.json());
    } catch (error) {
      setLoadError(true);
      console.error('Error fetching articles:', error);
    } finally {
      setLoading(false);
    }
  };

  const act = async (article: Article, method: 'PATCH' | 'DELETE', body?: Record<string, unknown>) => {
    if (method === 'DELETE' && !confirm(`Delete "${article.title}"? This cannot be undone.`)) return;
    setBusyId(article.id);
    try {
      const res = await fetch(`/api/articles/${article.id}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setArticles((prev) => (method === 'DELETE' ? prev.filter((a) => a.id !== article.id) : prev.map((a) => (a.id === article.id ? data : a))));
    } catch (error: any) {
      alert(`Could not update the article: ${error?.message || 'unknown error'}`);
    } finally {
      setBusyId(null);
    }
  };

  if (status === 'loading' || loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-lg">Loading...</div>
      </div>
    );
  }

  if (loadError) return <DashboardLoadError onRetry={() => fetchArticles()} />;

  const inReview = articles.filter((a) => !a.published && a.submittedAt);
  const shown = articles.filter((a) =>
    filter === 'review' ? !a.published && a.submittedAt : filter === 'drafts' ? !a.published && !a.submittedAt : filter === 'published' ? a.published : true,
  );

  return (
    <div className="p-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold mb-2">Our Take articles</h1>
          <p className="text-gray-600">
            {isAdmin
              ? 'Review member drafts and publish articles to Our Take.'
              : 'Read published articles, and write drafts for the admins to review and publish.'}
          </p>
        </div>
        {canWrite && (
          <Link href="/dashboard/articles/new">
            <Button className="inline-flex items-center">
              <Plus className="w-4 h-4 mr-2" />
              {isAdmin ? 'New article' : 'Write a draft'}
            </Button>
          </Link>
        )}
      </div>

      {isAdmin && inReview.length > 0 && (
        <button type="button" onClick={() => setFilter('review')}
          className="mb-4 w-full rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900 hover:bg-amber-100">
          {inReview.length} draft{inReview.length === 1 ? ' is' : 's are'} waiting for review. Show them.
        </button>
      )}

      <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Filter articles">
        {([['all', 'All'], ['review', 'In review'], ['drafts', 'Drafts'], ['published', 'Published']] as [Filter, string][]).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
            className={`rounded-full border px-3 py-1 text-sm ${filter === k ? 'border-slate-800 bg-slate-800 text-white' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
            {label}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <Card>
          <CardHeader className="text-center py-12">
            <CardTitle>No articles here</CardTitle>
            <CardDescription>
              {filter === 'all'
                ? canWrite ? 'Write the first article to get started.' : 'No articles have been published yet.'
                : 'Nothing matches this filter.'}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="space-y-4">
          {shown.map((article) => {
            const own = !!userId && article.createdById === userId;
            const canEdit = isAdmin || (own && !article.published);
            const busy = busyId === article.id;
            return (
              <Card key={article.id}>
                <CardHeader>
                  <div className="flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-3 flex-wrap">
                        <CardTitle className="text-xl">{article.title}</CardTitle>
                        {article.featured && <span className="px-2 py-1 bg-yellow-100 text-yellow-800 text-xs rounded">Featured</span>}
                        {article.published ? (
                          <span className="px-2 py-1 bg-green-100 text-green-800 text-xs rounded">Published</span>
                        ) : article.submittedAt ? (
                          <span className="px-2 py-1 bg-amber-100 text-amber-800 text-xs rounded">In review</span>
                        ) : (
                          <span className="px-2 py-1 bg-gray-100 text-gray-800 text-xs rounded">Draft</span>
                        )}
                        {own && !isAdmin && <span className="px-2 py-1 bg-blue-50 text-blue-800 text-xs rounded">Yours</span>}
                      </div>
                      <CardDescription className="mb-4 line-clamp-2">{article.excerpt}</CardDescription>
                      <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
                        <span>By {article.author}</span>
                        <span>•</span>
                        <span>{article.division}</span>
                        <span>•</span>
                        <span>
                          {article.published && article.publishedAt
                            ? `Published ${new Date(article.publishedAt).toLocaleDateString()}`
                            : article.submittedAt
                              ? `Submitted ${new Date(article.submittedAt).toLocaleDateString()}`
                              : `Edited ${new Date(article.updatedAt).toLocaleDateString()}`}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                      <Button variant="ghost" size="sm" title="Preview" onClick={() => router.push(`/dashboard/articles/${article.id}/preview`)}>
                        <Eye className="w-4 h-4 text-green-600" />
                      </Button>
                      {article.published && (
                        <Button variant="ghost" size="sm" title="View on the website" onClick={() => window.open(`/research/${article.slug}`, '_blank')}>
                          <ExternalLink className="w-4 h-4 text-purple-600" />
                        </Button>
                      )}
                      {canEdit && (
                        <Button variant="ghost" size="sm" title="Edit" onClick={() => router.push(`/dashboard/articles/${article.id}/edit`)}>
                          <Edit className="w-4 h-4 text-blue-600" />
                        </Button>
                      )}
                      {own && !isAdmin && !article.published && (
                        article.submittedAt ? (
                          <Button variant="ghost" size="sm" disabled={busy} title="Withdraw from review" onClick={() => act(article, 'PATCH', { submit: false })}>
                            <Undo2 className="w-4 h-4 text-amber-600" />
                          </Button>
                        ) : (
                          <Button variant="ghost" size="sm" disabled={busy} title="Submit for review" onClick={() => act(article, 'PATCH', { submit: true })}>
                            <Send className="w-4 h-4 text-amber-600" />
                          </Button>
                        )
                      )}
                      {isAdmin && (
                        <>
                          <Button variant="ghost" size="sm" title="Generate marketing"
                            onClick={() => router.push(`/dashboard/tools/marketing?sourceType=article&sourceId=${article.id}`)}>
                            <Megaphone className="w-4 h-4 text-indigo-600" />
                          </Button>
                          <Button variant="ghost" size="sm" disabled={busy} title={article.published ? 'Unpublish' : 'Publish'}
                            onClick={() => act(article, 'PATCH', { published: !article.published })}>
                            {article.published ? <EyeOff className="w-4 h-4 text-orange-600" /> : <Send className="w-4 h-4 text-green-600" />}
                          </Button>
                        </>
                      )}
                      {canEdit && (
                        <Button variant="ghost" size="sm" disabled={busy} title="Delete" onClick={() => act(article, 'DELETE')}>
                          <Trash2 className="w-4 h-4 text-red-600" />
                        </Button>
                      )}
                    </div>
                  </div>
                </CardHeader>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
