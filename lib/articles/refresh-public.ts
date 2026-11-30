import { revalidatePath } from 'next/cache';

/**
 * Clears the cached public pages that show Our Take articles, so a save, publish or delete appears on the
 * website at once. Production reads the database over HTTP, and Next.js would otherwise keep serving old results.
 */
export function refreshPublicArticlePages(...slugs: (string | null | undefined)[]) {
  revalidatePath('/');
  revalidatePath('/research');
  for (const slug of slugs) if (slug) revalidatePath(`/research/${slug}`);
}
