'use client';

import { upload } from '@vercel/blob/client';
import { ARTICLE_IMAGE_MAX_BYTES, ARTICLE_IMAGE_TYPES } from './image-rules';

/**
 * Uploads an article image (cover or in-text) from the browser straight to Vercel Blob and returns its public URL.
 * Throws an Error whose message can be shown to the user.
 */
export async function uploadArticleImage(file: File): Promise<string> {
  if (!ARTICLE_IMAGE_TYPES.includes(file.type)) {
    throw new Error('Use a JPG, PNG, WebP or GIF image. (iPhone HEIC photos must be exported as JPG first.)');
  }
  if (file.size > ARTICLE_IMAGE_MAX_BYTES) {
    throw new Error(`This image is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${ARTICLE_IMAGE_MAX_BYTES / 1024 / 1024} MB.`);
  }
  const ready = await fetch('/api/articles/upload-image', { credentials: 'include' });
  if (!ready.ok) {
    const body = await ready.json().catch(() => null);
    throw new Error(body?.error || `Image upload is unavailable (HTTP ${ready.status}).`);
  }
  const name = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
  const blob = await upload(`articles/${name}`, file, {
    access: 'public',
    handleUploadUrl: '/api/articles/upload-image',
    contentType: file.type,
  });
  return blob.url;
}
