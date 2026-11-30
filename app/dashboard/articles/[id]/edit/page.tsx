'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/button';
import { Card, CardHeader, CardTitle } from '@/components/card';
import { ArticleEditor, type ArticleFormData } from '@/components/articles/article-editor';

export default function EditArticlePage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const articleId = useParams().id as string;
  const [initial, setInitial] = useState<ArticleFormData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login');
  }, [status, router]);

  useEffect(() => {
    if (status !== 'authenticated' || !articleId) return;
    (async () => {
      try {
        const res = await fetch(`/api/articles/${articleId}`);
        if (!res.ok) throw new Error(res.status === 404 ? 'Article not found.' : 'Failed to load the article.');
        const a = await res.json();
        if (!a.canEdit) throw new Error('Published articles can only be edited by an admin.');
        setInitial({
          title: a.title || '',
          slug: a.slug || '',
          excerpt: a.excerpt || '',
          content: a.content || '',
          coverImage: a.coverImage || '',
          author: a.author || '',
          division: a.division || 'Quant Research',
          tags: a.tags || '',
          publishDate: a.publishedAt ? new Date(a.publishedAt).toISOString().split('T')[0] : '',
          featured: !!a.featured,
          published: !!a.published,
          submitted: !!a.submittedAt,
        });
      } catch (e: any) {
        setError(e.message);
      }
    })();
  }, [status, articleId]);

  if (error) {
    return (
      <div className="p-8">
        <Card>
          <CardHeader>
            <CardTitle>Cannot edit this article</CardTitle>
            <p className="text-gray-600">{error}</p>
            <Link href="/dashboard/articles" className="mt-4 inline-block"><Button variant="outline">Back to articles</Button></Link>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (status !== 'authenticated' || !initial) {
    return <div className="flex items-center justify-center min-h-screen text-lg">Loading...</div>;
  }

  return (
    <div className="p-8 max-w-5xl mx-auto">
      <Link href="/dashboard/articles">
        <Button variant="ghost" className="mb-6 inline-flex items-center text-gray-700 hover:text-gray-900">
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back to articles
        </Button>
      </Link>
      <h1 className="text-3xl font-bold mb-6">Edit article</h1>
      <ArticleEditor articleId={articleId} initial={initial} isAdmin={session.user.role === 'admin'} />
    </div>
  );
}
