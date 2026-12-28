import { platformSlug } from '../../../shared/platform';

/**
 * Generate a URL-safe slug from a title
 * "Elden Ring" -> "elden-ring"
 * "The Witcher 3: Wild Hunt" -> "the-witcher-3-wild-hunt"
 */
function generateSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/['']/g, '')           // Remove apostrophes
    .replace(/[:\-–—]/g, ' ')       // Replace colons/dashes with spaces
    .replace(/[^a-z0-9\s]/g, '')    // Remove special characters
    .trim()
    .replace(/\s+/g, '-')           // Replace spaces with hyphens
    .replace(/-+/g, '-');           // Collapse multiple hyphens
}

/**
 * Generate the path to a game detail page
 * Platform is normalized (PC variants become just "pc")
 */
export function getGameDetailPath(platform: string, title: string): string {
  const platformPart = platformSlug(platform);
  const titleSlug = generateSlug(title);
  return `/game/${platformPart}/${titleSlug}`;
}

/**
 * Return the platform + title slugs used in the detail URL.
 * Useful for prefetching the detail query keyed by those slugs.
 */
export function getGameSlugs(platform: string, title: string): { platform: string; slug: string } {
  return {
    platform: platformSlug(platform),
    slug: generateSlug(title),
  };
}
