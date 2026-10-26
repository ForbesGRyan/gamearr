// Platform helpers shared by server and web. Keep dependency-free.

export type PlatformFamily = 'pc' | 'playstation' | 'xbox' | 'nintendo' | 'other';

/** IGDB platform names offered by pickers */
export const KNOWN_PLATFORMS: readonly string[] = [
  'PC (Microsoft Windows)',
  'Mac',
  'Linux',
  'Nintendo Switch 2',
  'Nintendo Switch',
  'Wii U',
  'Nintendo 3DS',
  'PlayStation 5',
  'PlayStation 4',
  'PlayStation 3',
  'PlayStation Vita',
  'Xbox Series X|S',
  'Xbox One',
  'Xbox 360',
];

const MAX_LABEL_LENGTH = 14;

const SHORT_LABELS: Record<string, string> = {
  'nintendo switch 2': 'Switch 2',
  'nintendo switch': 'Switch',
  'playstation 4': 'PS4',
  'playstation 5': 'PS5',
  'xbox series x|s': 'Series X|S',
};

function isPcFamily(lower: string): boolean {
  return (
    lower === 'pc' ||
    lower.startsWith('pc (') ||
    lower.startsWith('pc(') ||
    ['windows', 'microsoft windows', 'mac', 'macos', 'linux'].includes(lower)
  );
}

/**
 * Canonical comparison key for a platform name.
 * All PC-family names (PC, Windows, Mac, Linux...) collapse to 'pc'.
 */
export function platformKey(platform: string | null | undefined): string {
  const lower = (platform ?? '').trim().toLowerCase();
  if (!lower) return '';
  return isPcFamily(lower) ? 'pc' : lower;
}

export function isSamePlatform(a: string, b: string): boolean {
  return platformKey(a) === platformKey(b);
}

export function platformFamily(platform: string): PlatformFamily {
  const key = platformKey(platform);
  if (key === 'pc') return 'pc';
  if (/playstation|\bps\d|\bpsvr\b|\bpsp\b|\bpsx\b/.test(key)) return 'playstation';
  if (/xbox|\bxb1\b|\bxsx\b|\bxss\b/.test(key)) return 'xbox';
  if (/\b(nintendo|switch|nsw|wii|3ds|ds)\b/.test(key)) return 'nintendo';
  return 'other';
}

/**
 * Library platform filter. Values are platform keys; a "!" prefix excludes.
 * Same semantics as the other chip filters: any exclude match rejects,
 * no includes accepts, otherwise any include must match.
 */
export function matchesPlatformFilter(gamePlatform: string, filterValue: string[]): boolean {
  if (!filterValue?.length) return true;
  const key = platformKey(gamePlatform);
  const includes: string[] = [];
  const excludes: string[] = [];
  for (const v of filterValue) {
    if (v.startsWith('!')) excludes.push(v.slice(1));
    else includes.push(v);
  }
  if (excludes.includes(key)) return false;
  if (includes.length === 0) return true;
  return includes.includes(key);
}

/** Short display label for badges */
export function platformLabel(platform: string): string {
  const key = platformKey(platform);
  if (key === 'pc') {
    const lower = platform.trim().toLowerCase();
    if (lower === 'mac' || lower === 'macos') return 'Mac';
    if (lower === 'linux') return 'Linux';
    return 'PC';
  }
  const short = SHORT_LABELS[key];
  if (short) return short;
  const name = platform.trim();
  return name.length > MAX_LABEL_LENGTH ? name.slice(0, MAX_LABEL_LENGTH) + '…' : name;
}

/**
 * URL slug for a platform, shared by server lookup and web links.
 * Windows PC spellings (PC, Windows, "PC (Microsoft Windows)") collapse to "pc";
 * Mac and Linux keep their own slugs; everything else is a plain slug of the name
 * ("Wii U" -> "wii-u", "PlayStation 5" -> "playstation-5").
 */
export function platformSlug(platform: string): string {
  const lower = (platform ?? '').trim().toLowerCase();
  if (isWindowsPcSpelling(lower)) return 'pc';
  return lower
    .replace(/[()]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function isWindowsPcSpelling(lower: string): boolean {
  return (
    lower === 'pc' ||
    lower === 'windows' ||
    lower === 'microsoft windows' ||
    lower.startsWith('pc (') ||
    lower.startsWith('pc(')
  );
}

/**
 * Pick the preferred platform from an IGDB platform list.
 * Gamearr is PC-focused, so prefer a Windows PC entry when present
 * (Mac/Linux share the 'pc' key but are not the default PC platform);
 * otherwise fall back to the first listed platform.
 */
export function pickPreferredPlatform(platforms?: string[]): string | undefined {
  if (!platforms || platforms.length === 0) return undefined;
  const pc = platforms.find(p => platformKey(p) === 'pc' && libraryPlatformMatchRank('PC', p) >= 2);
  return pc || platforms[0];
}

// Library platform texts that name a whole family rather than one console
const FAMILY_LIBRARY_NAMES: Record<string, PlatformFamily> = {
  playstation: 'playstation',
  sony: 'playstation',
  xbox: 'xbox',
  nintendo: 'nintendo',
};

/**
 * How well a library's platform text matches a game's platform.
 * 3 exact (case-insensitive), 2 same platformKey, 1 the library names the game's
 * family ("PlayStation", "Nintendo") or is the game's short label, 0 none / empty
 * library platform. A library for one specific console never takes another console
 * of the same family (a PS4 game does not go to a "PS3" library).
 */
export function libraryPlatformMatchRank(
  libraryPlatform: string | null | undefined,
  gamePlatform: string,
): 0 | 1 | 2 | 3 {
  const lib = (libraryPlatform ?? '').trim().toLowerCase();
  const game = (gamePlatform ?? '').trim().toLowerCase();
  if (!lib || !game) return 0;
  if (lib === game) return 3;
  const libKey = platformKey(lib);
  if (libKey === platformKey(game)) {
    // Mac/Linux share the 'pc' key but must not match Windows PC (or each other)
    // except exactly (rank 3 above)
    if (libKey === 'pc') return isWindowsPcSpelling(lib) && isWindowsPcSpelling(game) ? 2 : 0;
    return 2;
  }
  const family = FAMILY_LIBRARY_NAMES[lib];
  if (family && family === platformFamily(game)) return 1;
  if (platformLabel(gamePlatform).toLowerCase() === lib) return 1;
  return 0;
}

/**
 * Platform indicators for release title detection
 */
export const PLATFORM_INDICATORS: { [key: string]: RegExp[] } = {
  // PC platforms
  'PC': [/\bPC\b/i, /\bWindows\b/i, /\bWin\b/i, /\bGOG\b/i, /\bSteam\b/i],
  'PC (Windows)': [/\bPC\b/i, /\bWindows\b/i, /\bWin\b/i, /\bGOG\b/i, /\bSteam\b/i],
  'Mac': [/\bMac\b/i, /\bmacOS\b/i, /\bOSX\b/i],
  'Linux': [/\bLinux\b/i],
  // PlayStation
  'PlayStation 4': [/\bPS4\b/i, /\bPlayStation\s*4\b/i],
  'PlayStation 5': [/\bPS5\b/i, /\bPlayStation\s*5\b/i],
  'PlayStation VR': [/\bPSVR\b/i, /\bPS\s*VR\b/i],
  'PlayStation VR2': [/\bPSVR2?\b/i, /\bPS\s*VR\s*2\b/i],
  // Xbox
  'Xbox One': [/\bXbox\s*One\b/i, /\bXB1\b/i, /\bXBOX1\b/i],
  'Xbox Series X|S': [/\bXbox\s*Series\b/i, /\bXSX\b/i, /\bXSS\b/i],
  // Nintendo (Switch 2 before Switch: "Switch 2" also contains the word Switch)
  'Nintendo Switch 2': [/\bSwitch\s*2\b/i, /\bNSW2\b/i],
  'Nintendo Switch': [/\bSwitch\b/i, /\bNSW\b/i, /\bNintendo\s*Switch\b/i],
};

/**
 * Detect platform from release title
 * Returns the detected platform or null if none found
 */
export function detectReleasePlatform(releaseTitle: string): string | null {
  for (const [platform, patterns] of Object.entries(PLATFORM_INDICATORS)) {
    for (const pattern of patterns) {
      if (pattern.test(releaseTitle)) {
        return platform;
      }
    }
  }
  return null;
}

/**
 * Check if two platforms are compatible (same platform family)
 */
export function isPlatformMatch(gamePlatform: string, releasePlatform: string): boolean {
  // Normalize platforms for comparison
  const normalize = (p: string) => p.toLowerCase().replace(/[^a-z0-9]/g, '');

  const normalizedGame = normalize(gamePlatform);
  const normalizedRelease = normalize(releasePlatform);

  // Direct match
  if (normalizedGame === normalizedRelease) {
    return true;
  }

  // PC family (PC, Windows, Mac, Linux are often bundled)
  const pcPlatforms = ['pc', 'pcwindows', 'windows', 'mac', 'linux'];
  if (pcPlatforms.some(p => normalizedGame.includes(p)) &&
      pcPlatforms.some(p => normalizedRelease.includes(p))) {
    return true;
  }

  // PlayStation family
  const psPlatforms = ['playstation', 'ps4', 'ps5', 'psvr'];
  if (psPlatforms.some(p => normalizedGame.includes(p)) &&
      psPlatforms.some(p => normalizedRelease.includes(p))) {
    return true;
  }

  // Xbox family
  const xboxPlatforms = ['xbox', 'xb1', 'xsx', 'xss'];
  if (xboxPlatforms.some(p => normalizedGame.includes(p)) &&
      xboxPlatforms.some(p => normalizedRelease.includes(p))) {
    return true;
  }

  // Nintendo family
  const nintendoPlatforms = ['switch', 'nsw', 'nintendo'];
  if (nintendoPlatforms.some(p => normalizedGame.includes(p)) &&
      nintendoPlatforms.some(p => normalizedRelease.includes(p))) {
    return true;
  }

  return false;
}
