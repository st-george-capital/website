import { NextResponse } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { getSession } from '@/lib/auth';
import { isArticleMember } from '@/lib/articles/access';
import { ARTICLE_IMAGE_MAX_BYTES, ARTICLE_IMAGE_TYPES } from '@/lib/articles/image-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Why uploads cannot start for this request, or null if they can. */
async function uploadBlocker() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json(
      { error: 'Image upload is not configured: BLOB_READ_WRITE_TOKEN is missing in this environment. Connect a Vercel Blob store to the project.' },
      { status: 500 },
    );
  }
  const session = await getSession();
  const viewer = session?.user?.id ? { userId: session.user.id, role: session.user.role } : null;
  if (!viewer || !isArticleMember(viewer)) {
    return NextResponse.json({ error: 'Sign in as a member to upload article images.' }, { status: 403 });
  }
  return null;
}

/** Readiness check the editor calls before uploading, so it can show the real reason when uploads are unavailable. */
export async function GET(): Promise<NextResponse> {
  return (await uploadBlocker()) ?? NextResponse.json({ ok: true });
}

/**
 * Issues a short-lived token so the browser can upload an article image straight to Vercel Blob.
 * The file never passes through this function, so Vercel's 4.5 MB request-body limit does not apply.
 * Only signed-in members may upload, only images, and only under the articles/ folder.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const blocked = await uploadBlocker();
  if (blocked) return blocked;
  const session = await getSession();
  const viewer = { userId: session!.user.id, role: session!.user.role };

  try {
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith('articles/')) throw new Error('Invalid upload path.');
        return {
          allowedContentTypes: ARTICLE_IMAGE_TYPES,
          maximumSizeInBytes: ARTICLE_IMAGE_MAX_BYTES,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({ userId: viewer.userId }),
        };
      },
    });
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('Article image upload token error:', error);
    return NextResponse.json({ error: error?.message || 'Could not start the image upload.' }, { status: 400 });
  }
}
