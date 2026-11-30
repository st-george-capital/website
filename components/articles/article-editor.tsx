'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/card';
import { Upload, Save, Eye, X, Image as ImageIcon, Copy, Send, Undo2 } from 'lucide-react';
import { uploadArticleImage } from '@/lib/articles/upload-image';

export interface ArticleFormData {
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  coverImage: string;
  author: string;
  division: string;
  tags: string;
  publishDate: string;
  featured: boolean;
  published: boolean;
  submitted: boolean;
}

export const emptyArticle = (author = ''): ArticleFormData => ({
  title: '',
  slug: '',
  excerpt: '',
  content: '',
  coverImage: '',
  author,
  division: 'Quant Research',
  tags: '',
  publishDate: new Date().toISOString().split('T')[0],
  featured: false,
  published: false,
  submitted: false,
});

const DIVISIONS = ['Quant Trading', 'Quant Research', 'Equity & Macro', 'Technology'];
const inputClass = 'w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary';
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

type Action = 'draft' | 'submit' | 'withdraw' | 'publish' | 'update';

/**
 * Create or edit an Our Take article. Members save drafts and submit them for review.
 * Admins can also publish, feature and set the publish date.
 */
export function ArticleEditor({ articleId, initial, isAdmin }: { articleId?: string; initial: ArticleFormData; isAdmin: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState<ArticleFormData>(initial);
  const [saving, setSaving] = useState<Action | null>(null);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingContent, setUploadingContent] = useState(false);
  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const set = (patch: Partial<ArticleFormData>) => setForm((prev) => ({ ...prev, ...patch }));

  const onImage = async (e: React.ChangeEvent<HTMLInputElement>, target: 'cover' | 'content') => {
    const file = e.target.files?.[0];
    e.target.value = ''; // let the same file be chosen again after an error
    if (!file) return;
    const setBusy = target === 'cover' ? setUploadingCover : setUploadingContent;
    setBusy(true);
    setMessage(null);
    try {
      const url = await uploadArticleImage(file);
      if (target === 'cover') set({ coverImage: url });
      else setUploadedImages((prev) => [...prev, url]);
    } catch (error: any) {
      setMessage({ kind: 'error', text: `Image upload failed: ${error?.message || 'unknown error'}` });
    } finally {
      setBusy(false);
    }
  };

  const insertImage = (url: string) => {
    const markdown = `\n![Image description](${url})\n`;
    set({ content: form.content + markdown });
    navigator.clipboard?.writeText(markdown.trim()).catch(() => undefined);
    setMessage({ kind: 'info', text: 'Image added to the end of the content. Move the line where you want the image.' });
  };

  const save = async (action: Action) => {
    if (!form.title || !form.slug || !form.excerpt || !form.content || !form.author) {
      setMessage({ kind: 'error', text: 'Fill in the title, URL slug, excerpt, author and content first.' });
      return;
    }
    setSaving(action);
    setMessage(null);
    const body: Record<string, unknown> = {
      title: form.title,
      slug: form.slug,
      excerpt: form.excerpt,
      content: form.content,
      coverImage: form.coverImage,
      author: form.author,
      division: form.division,
      tags: form.tags,
    };
    if (action === 'submit') body.submit = true;
    if (action === 'withdraw') body.submit = false;
    if (isAdmin) {
      body.featured = form.featured;
      if (action === 'publish' || action === 'update') {
        body.published = true;
        body.publishedAt = form.publishDate ? new Date(form.publishDate).toISOString() : undefined;
      } else if (action === 'draft') {
        body.published = false;
      }
      body.publishDate = form.publishDate;
    }
    try {
      const res = await fetch(articleId ? `/api/articles/${articleId}` : '/api/articles', {
        method: articleId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(articleId ? body : { ...body, published: isAdmin && action === 'publish' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      router.push('/dashboard/articles');
      router.refresh();
    } catch (error: any) {
      setMessage({ kind: 'error', text: `Could not save the article: ${error?.message || 'unknown error'}` });
      setSaving(null);
    }
  };

  const busy = saving !== null;

  return (
    <div className="space-y-6">
      {!isAdmin && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          {form.submitted
            ? 'This draft is with the admins for review. You can keep editing it, or withdraw it, until it is published.'
            : 'Save your article as a draft and submit it when it is ready. An admin reviews it and publishes it to Our Take.'}
        </div>
      )}
      {message && (
        <div role={message.kind === 'error' ? 'alert' : 'status'} className={`rounded-lg border px-4 py-3 text-sm ${message.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-green-200 bg-green-50 text-green-800'}`}>
          {message.text}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Article details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div>
            <label htmlFor="article-title" className="block text-sm font-medium mb-2">Title *</label>
            <input id="article-title" type="text" value={form.title} className={inputClass} placeholder="Enter article title"
              onChange={(e) => set({ title: e.target.value, ...(articleId ? {} : { slug: slugify(e.target.value) }) })} />
          </div>

          <div>
            <label htmlFor="article-slug" className="block text-sm font-medium mb-2">URL slug *</label>
            <input id="article-slug" type="text" value={form.slug} className={inputClass} placeholder="url-friendly-slug"
              onChange={(e) => set({ slug: e.target.value })} />
            <p className="text-sm text-gray-500 mt-1">Will appear in the URL: /research/{form.slug || 'your-slug'}</p>
          </div>

          <div>
            <label htmlFor="article-excerpt" className="block text-sm font-medium mb-2">Excerpt *</label>
            <textarea id="article-excerpt" value={form.excerpt} rows={3} className={`${inputClass} resize-none`} placeholder="Brief summary (1-2 sentences)"
              onChange={(e) => set({ excerpt: e.target.value })} />
          </div>

          <div>
            <span className="block text-sm font-medium mb-2">Cover image</span>
            {form.coverImage && (
              <div className="relative mb-3 w-full max-w-md">
                <img src={form.coverImage} alt="Cover" className="h-48 w-full object-cover rounded-lg border border-gray-200" />
                <button type="button" aria-label="Remove cover image" onClick={() => set({ coverImage: '' })}
                  className="absolute top-2 right-2 bg-red-500 text-white p-2 rounded-full hover:bg-red-600">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <input id="cover-image" type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only"
              disabled={uploadingCover} onChange={(e) => onImage(e, 'cover')} />
            <label htmlFor="cover-image" className={`inline-flex cursor-pointer items-center px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors ${uploadingCover ? 'pointer-events-none opacity-50' : ''}`}>
              <Upload className="w-4 h-4 mr-2" />
              {uploadingCover ? 'Uploading...' : form.coverImage ? 'Replace cover image' : 'Upload cover image'}
            </label>
            <p className="text-xs text-gray-500 mt-1">JPG, PNG, WebP or GIF, up to 10 MB.</p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="article-author" className="block text-sm font-medium mb-2">Author *</label>
              <input id="article-author" type="text" value={form.author} className={inputClass} onChange={(e) => set({ author: e.target.value })} />
            </div>
            <div>
              <label htmlFor="article-division" className="block text-sm font-medium mb-2">Division *</label>
              <select id="article-division" value={form.division} className={inputClass} onChange={(e) => set({ division: e.target.value })}>
                {(DIVISIONS.includes(form.division) ? DIVISIONS : [form.division, ...DIVISIONS]).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
          </div>

          {isAdmin && (
            <div>
              <label htmlFor="article-date" className="block text-sm font-medium mb-2">Publish date</label>
              <input id="article-date" type="date" value={form.publishDate} className={inputClass} onChange={(e) => set({ publishDate: e.target.value })} />
              <p className="text-sm text-gray-500 mt-1">Leave blank to use the date it is published.</p>
            </div>
          )}

          <div>
            <label htmlFor="article-tags" className="block text-sm font-medium mb-2">Tags</label>
            <input id="article-tags" type="text" value={form.tags} className={inputClass} placeholder="Rates, Inflation, Equities (comma separated)"
              onChange={(e) => set({ tags: e.target.value })} />
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label htmlFor="article-content" className="block text-sm font-medium">Content * (Markdown supported)</label>
              <input id="content-image" type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only"
                disabled={uploadingContent} onChange={(e) => onImage(e, 'content')} />
              <label htmlFor="content-image" className={`inline-flex cursor-pointer items-center px-3 py-1 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors ${uploadingContent ? 'pointer-events-none opacity-50' : ''}`}>
                <ImageIcon className="w-4 h-4 mr-2" />
                {uploadingContent ? 'Uploading...' : 'Upload image for content'}
              </label>
            </div>
            {uploadedImages.length > 0 && (
              <div className="mb-3 p-3 border border-gray-200 rounded-lg bg-gray-50">
                <p className="text-xs font-medium text-gray-700 mb-2">Uploaded images. Click one to add it to the content.</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {uploadedImages.map((url, idx) => (
                    <button key={url} type="button" onClick={() => insertImage(url)} className="relative group" aria-label={`Add uploaded image ${idx + 1} to the content`}>
                      <img src={url} alt="" className="w-full h-20 object-cover rounded border border-gray-200 group-hover:opacity-75" />
                      <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/50 rounded">
                        <Copy className="w-5 h-5 text-white" />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <textarea id="article-content" value={form.content} rows={16} className={`${inputClass} resize-y font-mono text-sm`}
              placeholder={'Write the article in Markdown.\n\nTo add an image: click "Upload image for content", then click the uploaded image to add it here.'}
              onChange={(e) => set({ content: e.target.value })} />
          </div>

          {isAdmin && (
            <label className="flex items-center space-x-2 cursor-pointer">
              <input type="checkbox" checked={form.featured} className="w-4 h-4" onChange={(e) => set({ featured: e.target.checked })} />
              <span className="text-sm">Featured article</span>
            </label>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/dashboard/articles">
          <Button type="button" variant="outline" disabled={busy}>Cancel</Button>
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          {isAdmin ? (
            form.published ? (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={() => save('draft')}>
                  <Undo2 className="w-4 h-4 mr-2" />{saving === 'draft' ? 'Saving...' : 'Unpublish'}
                </Button>
                <Button type="button" disabled={busy} onClick={() => save('update')}>
                  <Save className="w-4 h-4 mr-2" />{saving === 'update' ? 'Saving...' : 'Update article'}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={() => save('draft')}>
                  <Save className="w-4 h-4 mr-2" />{saving === 'draft' ? 'Saving...' : 'Save draft'}
                </Button>
                <Button type="button" disabled={busy} onClick={() => save('publish')}>
                  <Eye className="w-4 h-4 mr-2" />{saving === 'publish' ? 'Publishing...' : 'Publish'}
                </Button>
              </>
            )
          ) : (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => save('draft')}>
                <Save className="w-4 h-4 mr-2" />{saving === 'draft' ? 'Saving...' : 'Save draft'}
              </Button>
              {form.submitted ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => save('withdraw')}>
                  <Undo2 className="w-4 h-4 mr-2" />{saving === 'withdraw' ? 'Saving...' : 'Withdraw from review'}
                </Button>
              ) : (
                <Button type="button" disabled={busy} onClick={() => save('submit')}>
                  <Send className="w-4 h-4 mr-2" />{saving === 'submit' ? 'Submitting...' : 'Submit for review'}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
