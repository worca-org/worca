import { slugify } from '../../src/shared/slug.mjs';

export function exportSlugPreview(rawSlug, workflowName) {
  const explicit = typeof rawSlug === 'string' && rawSlug.trim();
  const slug = explicit ? rawSlug.trim() : (slugify(workflowName).slice(0, 48) || 'workflow');
  const valid = /^[A-Za-z0-9._-]+$/.test(slug) && slug !== '.' && slug !== '..';
  return { slug, preview: `/${slug}`, valid };
}
