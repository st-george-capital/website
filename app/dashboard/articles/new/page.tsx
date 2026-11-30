'use client';

import { useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Card, CardHeader, CardTitle } from '@/components/card';
import { ArticleEditor, emptyArticle } from '@/components/articles/article-editor';

const MEMBER_ROLES = ['user', 'editor', 'admin'];

export default function NewArticlePage() {
  const { data: session, status } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login');
  }, [status, router]);

  if (status !== 'authenticated') {
    return <div className="flex items-center justify-center min-h-screen text-lg">Loading...</div>;
  }

  if (!MEMBER_ROLES.includes(session.user.role)) {
    return (
      <div className="p-8">
        <Card>
          <CardHeader>
            <CardTitle>Members only</CardTitle>
            <p className="text-gray-600">Only club members can write Our Take articles.</p>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const isAdmin = session.user.role === 'admin';
  return (
    <div className="p-8 max-w-4xl">
      <div className="mb-8">
        <h1 className="text-3xl font-bold mb-2">{isAdmin ? 'New article' : 'New article draft'}</h1>
        <p className="text-gray-600">
          {isAdmin ? 'Write and publish an Our Take article.' : 'Write an Our Take article and submit it to the admins for review.'}
        </p>
      </div>
      <ArticleEditor initial={emptyArticle(session.user.name || '')} isAdmin={isAdmin} />
    </div>
  );
}
