import { detectReleasePlatform, isPlatformMatch, platformKey } from '../../shared/platform';

/**
 * Score adjustment for a release title relative to a game's platform.
 * Shared by IndexerService and RssSync so both penalize wrong-platform releases identically.
 */
export function platformScoreAdjustment(
  releaseTitle: string,
  gamePlatform: string | null | undefined
): { delta: number; mismatch: boolean } {
  const detected = detectReleasePlatform(releaseTitle);
  if (!detected || !gamePlatform) return { delta: 0, mismatch: false };
  if (!isPlatformMatch(gamePlatform, detected)) return { delta: -200, mismatch: true };
  return { delta: 10, mismatch: false };
}

/**
 * Directional overlap: true if any release category equals a game category, or a game
 * category is a top-level parent (id % 1000 === 0) covering the release category
 * ([parent, parent + 999]). A generic release category never satisfies a specific game category.
 */
export function categoriesOverlap(releaseCats: number[], gameCats: number[]): boolean {
  return releaseCats.some((r) =>
    gameCats.some((g) => r === g || (g % 1000 === 0 && r >= g && r <= g + 999))
  );
}

/**
 * Strict gate for auto-grab of non-PC games: require positive evidence that the release is
 * for the game's platform, either a dedicated console category matching the game's categories
 * or the exact platform named in the title.
 */
export function passesPlatformAutoGrabGate(
  release: { title: string; categories?: number[] },
  gamePlatform: string,
  gameCats: number[]
): { ok: boolean; reason?: string } {
  if (platformKey(gamePlatform) === 'pc') return { ok: true };

  const relCats = release.categories ?? [];
  if (relCats.length > 0) {
    if (!categoriesOverlap(relCats, gameCats)) return { ok: false, reason: 'category' };
    // Dedicated console category equal to one of the game's own categories is positive evidence.
    // (A dedicated id merely covered by a generic game parent is not: it may be another console.)
    if (relCats.some((r) => r > 1000 && r < 2000 && gameCats.includes(r))) return { ok: true };
  }

  const detected = detectReleasePlatform(release.title);
  if (!detected || platformKey(detected) !== platformKey(gamePlatform)) {
    return { ok: false, reason: 'title' };
  }
  return { ok: true };
}
