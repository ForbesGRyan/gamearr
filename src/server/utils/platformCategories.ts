import { DEFAULT_PLATFORM_CATEGORIES } from '../../shared/categories';
import { platformKey } from '../../shared/platform';

const CONSOLE_ALL = 1000;

/**
 * Resolve Prowlarr categories for a platform.
 * PC family -> global PC selection; then user override; then built-in default; else 1000 (Console).
 * Override/default keys are matched by platformKey.
 */
export function resolvePlatformCategories(
  platform: string,
  overrides: Record<string, number[]> | null,
  pcGlobal: number[]
): number[] {
  const key = platformKey(platform);
  if (key === 'pc') return pcGlobal;

  const find = (map: Record<string, number[]> | null): number[] | undefined => {
    if (!map) return undefined;
    for (const [name, ids] of Object.entries(map)) {
      if (platformKey(name) === key && ids.length > 0) return ids; // empty = no override
    }
    return undefined;
  };

  return find(overrides) ?? find(DEFAULT_PLATFORM_CATEGORIES) ?? [CONSOLE_ALL];
}

/** True when any id is a console sub-category (1001-1999), i.e. not the generic 1000. */
export function hasDedicatedCategory(categories: number[]): boolean {
  return categories.some((id) => id > CONSOLE_ALL && id < 2000);
}
