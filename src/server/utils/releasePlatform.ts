import { detectReleasePlatform, isPlatformMatch, platformKey } from '../../shared/platform';
import { hasDedicatedCategory } from './platformCategories';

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
 * True if any release category equals a game category, or one is a top-level
 * parent (id % 1000 === 0) and the other lies within [parent, parent + 999].
 */
export function categoriesOverlap(releaseCats: number[], gameCats: number[]): boolean {
  const within = (parent: number, id: number) => parent % 1000 === 0 && id >= parent && id <= parent + 999;
  return releaseCats.some((r) => gameCats.some((g) => r === g || within(g, r) || within(r, g)));
}

/**
 * Strict gate for auto-grab of non-PC games: a console game must never auto-grab a PC release.
 */
export function passesPlatformAutoGrabGate(
  release: { title: string; categories?: number[] },
  gamePlatform: string,
  gameCats: number[]
): { ok: boolean; reason?: string } {
  if (platformKey(gamePlatform) === 'pc') return { ok: true };

  if (release.categories && release.categories.length > 0 && !categoriesOverlap(release.categories, gameCats)) {
    return { ok: false, reason: 'category' };
  }

  if (!hasDedicatedCategory(gameCats)) {
    const detected = detectReleasePlatform(release.title);
    if (!detected || platformKey(detected) !== platformKey(gamePlatform)) {
      return { ok: false, reason: 'title' };
    }
  }

  return { ok: true };
}
