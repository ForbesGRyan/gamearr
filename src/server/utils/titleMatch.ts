/**
 * Release-title vs game-title matching, shared by IndexerService, RssSync and UpdateService.
 *
 * The game title is located in the release first; only the text after it is then cleaned
 * of release clutter (version, year, scene group, edition words, language or quality tags,
 * "+ 5 DLCs"). If anything is left, the release names another game: a numeral is a sequel
 * ("Hitman 3"), other words are a spin-off, port or expansion ("Hitman Absolution").
 */
import { stripEditionSuffix } from './searchQuery';

/**
 * Lowercase, drop accents and apostrophes, and turn punctuation into spaces, so
 * "Sid.Meiers.Civilization.VI" equals "Sid Meier's Civilization VI" and "Pokémon"
 * equals "Pokemon". Letters and digits of any script are kept.
 */
export function normalizeTitleForMatch(title: string): string {
  return foldCase(title)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercase, drop accents and apostrophes; punctuation is kept. */
function foldCase(title: string): string {
  // ™ ℠ ® © first: NFKD would turn "Eternal™" into "eternaltm"
  return title.replace(/[™℠®©]/g, ' ').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '');
}

/** Remove bracketed and parenthesized parts ("[FitGirl Repack]", "(2016)"). */
function stripBracketed(title: string): string {
  return title.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
}

/**
 * Normalize a game title: thousands separators are joined ("40,000" is one number) and
 * bracketed parts dropped, unless the title is nothing but brackets ("[PROTOTYPE]").
 */
function normalizeGameTitle(title: string): string {
  const unbracketed = stripBracketed(title);
  const source = normalizeTitleForMatch(unbracketed) ? unbracketed : title;
  return normalizeTitleForMatch(source.replace(/(\d)[,.](?=\d{3}\b)/g, '$1'));
}

const ROMAN = /^(?=[ivx]+$)x{0,3}(?:ix|iv|v?i{0,3})$/;
const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10 };

/** Value of a numeral token ("3", "iii", "vi", "40k"), or null when the token is a word. */
export function numeralValue(token: string): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  if (/^\d+k$/.test(token)) return Number(token.slice(0, -1)) * 1000;
  // A lone "x" is a word ("Mega Man X" is not "Mega Man 10"); "v" and "i" stay numerals
  if (token === 'x' || !ROMAN.test(token)) return null;
  let total = 0;
  for (let i = 0; i < token.length; i++) {
    const value = ROMAN_VALUES[token[i]];
    const next = ROMAN_VALUES[token[i + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
}

function toRoman(value: number): string | null {
  if (value < 1 || value > 39) return null;
  const tens = 'x'.repeat(Math.floor(value / 10));
  const ones = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix'][value % 10];
  return tens + ones;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex source matching a title token in a release: numerals in any common spelling. */
function tokenPattern(token: string): string {
  const value = numeralValue(token);
  if (value === null) return escapeRegex(token);
  const forms = new Set<string>([String(value)]);
  const roman = toRoman(value);
  // Not a lone "x": "Mega Man 10" is not "Mega Man X"
  if (roman && roman !== 'x') forms.add(roman);
  if (value >= 1000) {
    // "40000", "40,000", "40.000", "40k"
    forms.add(String(value).replace(/\B(?=(\d{3})+$)/g, '[,.]'));
    if (value % 1000 === 0) forms.add(`${value / 1000}k`);
  }
  return `(?:${[...forms].map((f) => (f.includes('[,.]') ? f : escapeRegex(f))).join('|')})`;
}

const SEP = '[^\\p{L}\\p{N}]+';

/**
 * Find the title in the folded release; returns the text after it, or null. anchored: the
 * release must start with the title (leading punctuation aside). Unanchored, words before
 * the title other than clutter mean another game ("Rise.of.the.Tomb.Raider" for "Tomb
 * Raider", "Final.Doom" for "Doom"): PREFIXED is returned.
 */
const PREFIXED = Symbol('prefixed');
function findTitle(releaseFolded: string, titleNorm: string, anchored = false): string | typeof PREFIXED | null {
  const words = titleNorm ? titleNorm.split(' ') : [];
  if (words.length === 0) return null;
  const start = anchored ? '^[^\\p{L}\\p{N}]*' : '(?<![\\p{L}\\p{N}])';
  const re = new RegExp(`${start}${words.map(tokenPattern).join(SEP)}(?![\\p{L}\\p{N}])`, 'u');
  const m = re.exec(releaseFolded);
  if (!m) return null;
  if (!anchored && !isHarmlessPrefix(releaseFolded.slice(0, m.index))) return PREFIXED;
  return releaseFolded.slice(m.index + m[0].length);
}

// Publisher or creator prefixes releases add to a title ("Tom.Clancys.Rainbow.Six.Siege")
const PUBLISHER_PREFIXES = new Set([
  'tom clancys', 'sid meiers', 'marvels', 'disneys', 'disney pixars', 'peter jacksons',
  'james camerons', 'clive barkers', 'american mcgees', 'tim burtons', 'hideo kojimas',
  'dreamworks',
]);

// Clutter words that can also start another game's title ("The Ultimate Doom", "Gold Rush:
// The Game", "Ultimate Mortal Kombat 3"), so they never make a prefix harmless
const PLAIN_WORDS = new Set([
  'edition', 'goty', 'game', 'of', 'the', 'year', 'deluxe', 'complete', 'definitive', 'ultimate',
  'gold', 'premium', 'special', 'limited', 'collectors', 'standard', 'enhanced', 'legendary',
  'anniversary', 'digital', 'directors', 'cut', 'royal', 'platinum', 'bundle', 'and', 'with', 'by',
  'incl', 'including', 'bonus', 'content', 'soundtrack', 'ost', 'online', 'fix', 'all', 'unlocked',
  'language', 'languages', 'pack', 'download', 'fixed', 'setup', 'installer', 'offline', 'free',
  'early', 'access', 'pre', 'installed', 'read', 'update', 'build', 'patch', 'hotfix', 'crack',
  'cracked', 'region', 'switch', 'origin', 'epic',
]);

/**
 * Whether text before a matched title leaves the title naming the same game: release tags
 * (groups, platforms, languages; not plain words like "The" or "Ultimate"), a
 * name in another script or language before a separator ("Ведьмак 3 / The Witcher 3",
 * "R.G. Mechanics - Hitman"), or a publisher prefix. Other words make a longer title of
 * another game ("Rise of the Tomb Raider", "Final Doom").
 */
function isHarmlessPrefix(before: string): boolean {
  // Anything up to the last " / ", " | " or " - " separator is another name or a group tag
  const parts = stripBracketed(before).split(/\s[\/|\-–—]\s/);
  const last = parts[parts.length - 1];
  const words = tokens(normalizeTitleForMatch(last))
    // Words in another script (no Latin letter or digit) are a translated name
    .filter((w) => /[a-z0-9]/.test(w))
    .filter((w) => !(CLUTTER.has(w) && !PLAIN_WORDS.has(w)));
  return words.length === 0 || PUBLISHER_PREFIXES.has(words.join(' '));
}

const isYear = (value: number) => value >= 1980 && value <= 2099;

// Words that follow a game title in a release name without naming another game
const CLUTTER = new Set([
  // edition words
  'edition', 'goty', 'game', 'deluxe', 'complete', 'definitive', 'ultimate', 'gold', 'premium',
  'special', 'limited', 'collectors', 'standard', 'enhanced', 'legendary', 'anniversary',
  'digital', 'directors', 'royal', 'platinum', 'bundle', 'incl', 'including', 'with', 'dlc', 'dlcs',
  // release kinds and tags
  'repack', 'rip', 'proper', 'internal', 'cracked', 'crack', 'portable', 'multi', 'multilanguage',
  'multilang', 'update', 'build', 'patch', 'hotfix', 'gog', 'drm', 'free', 'drmfree', 'steam',
  'scene', 'iso', 'by', 'pc', 'read', 'nfo', 'readnfo', 'early', 'access', 'pre', 'preinstalled',
  'installed', 'rev', 'retail', 'dvd', 'x64', 'x86', 'win', 'win64', 'windows', 'linux', 'mac', 'macos',
  'eng', 'english', 'rus', 'ru', 'ger', 'fra', '4k', '1080p', '1440p', '2160p', 'uhd', 'hdr',
  'of', 'the', 'year', 'and', 'bonus', 'content', 'soundtrack', 'ost', 'fix',
  'all', 'unlocked', 'language', 'languages', 'pack', 'download', 'steamrip', 'crackfix', 'fixed',
  'egs', 'epic', 'origin', 'uplay', 'ubisoft', 'setup', 'installer', 'offline', 'updates',
  'native', 'only', 'repacked', 'dx11', 'dx12', 'vulkan',
  'en', 'de', 'fr', 'es', 'it', 'pl', 'pt', 'br', 'cn', 'kr', 'tw', 'nl', 'sv', 'cz', 'tr',
  // platforms, file formats and regions (console releases tag them)
  'ps1', 'ps2', 'ps3', 'ps4', 'ps5', 'psp', 'vita', 'psv', 'nsw', 'ns', 'switch', 'nsp', 'xci',
  'nintendo', 'playstation', 'nsw2', 'xb1', 'xbsx', 'psvr', 'psvr2',
  'xbox', 'x360', 'xbox360', 'xone', 'xbone', 'xsx', 'wii', 'wiiu', '3ds', 'nds', 'gba', 'gbc',
  'n64', 'ngc', 'usa', 'eur', 'eu', 'jpn', 'jp', 'pal', 'ntsc', 'region', 'free',
  // languages
  'german', 'spanish', 'french', 'italian', 'japanese', 'chinese', 'korean', 'polish',
  'portuguese', 'russian', 'esp', 'ita', 'jap', 'chs', 'cht', 'kor', 'pol', 'por', 'multisub', 'subs',
  // scene and repack groups
  'codex', 'skidrow', 'plaza', 'reloaded', 'prophet', 'cpy', 'hoodlum', 'steampunks', 'goldberg',
  'flt', 'razor1911', 'tenoke', 'darksiders', 'rune', 'dodi', 'fitgirl', 'elamigos', 'chronos',
  'tinyiso', 'simplex', 'dinobytes', 'anomaly', 'empress', 'kaos', 'p2p', 'xatab',
]);

/** What a year-like number in a release can mean for this game. */
interface YearRule {
  /** The game's release year, when known */
  gameYear?: number | null;
  /** The game title itself has a year ("Football Manager 2024"): an annual series */
  titleHasYear: boolean;
  /** Year-like numbers in the game title */
  titleYears?: number[];
}

/**
 * A year-like number is a release-year tag unless it is before the game's own year, which
 * names an older game ("Doom.1993" for the 2016 Doom). Later years are allowed: ports and
 * re-releases are tagged with their own year ("Persona.5.Royal.2022"). In an annual series
 * (a year in the game title) any year but the entry's own names another entry.
 */
function isReleaseYear(token: string, years: YearRule): boolean {
  if (!/^\d{4}$/.test(token) || !isYear(Number(token))) return false;
  // Annual series: only the entry's own years are tags ("F1 2021 (2021)", FM 2024 tagged 2023)
  if (years.titleHasYear) {
    const value = Number(token);
    return value === years.gameYear || !!years.titleYears?.includes(value);
  }
  return !years.gameYear || Number(token) >= years.gameYear - 1;
}

function isClutter(token: string, years: YearRule): boolean {
  return CLUTTER.has(token) || /^multi\d+$/.test(token) || isReleaseYear(token, years);
}

// A standalone year, not part of a dotted version ("v1.2005")
const YEAR_IN_TEXT = /(?<![\p{L}\p{N}]|\d\.)((?:19[89]|20\d)\d)(?![\p{N}]|\.\d)/gu;

const VSEP = '[\\s._\\-–—]';

/**
 * Remove version strings: "v1.3", "Build 123", and bare dotted versions that cannot be a
 * series number ("1.0.2", "1.6", "0.9"). A bare "N.M" with N > 1 is ambiguous ("Hitman.3.170")
 * and is left alone unless the caller knows it follows a title ending in a number.
 */
function stripVersions(text: string, afterNumber = false): string {
  let t = text;
  if (afterNumber) {
    // "Cyberpunk 2077" + ".2.1", "Hitman 3" + ".170": a version continues the title's number
    t = t.replace(new RegExp(`^${VSEP}*\\d+(?:\\.\\d+)*(?=$|[^\\p{L}\\p{N}])`, 'u'), ' ');
  }
  return t
    .replace(new RegExp(`(^|${VSEP})v\\d+(?:[._]\\d+)*(?![\\p{L}\\p{N}])`, 'gu'), '$1 ')
    .replace(new RegExp(`(^|${VSEP})\\d+(?:\\.\\d+){2,}(?![\\p{L}\\p{N}])`, 'gu'), '$1 ')
    .replace(new RegExp(`(^|${VSEP})[01]\\.\\d+(?![\\p{L}\\p{N}])`, 'gu'), '$1 ')
    .replace(/\b(?:build|update|patch|hotfix)[\s._-]*\d+\b/g, ' ');
}

/** Remove a "+ 5 DLCs" / "+ Bonus" tail. */
const stripPlusTail = (text: string) => text.replace(/\s*\+.*$/, '');

// Not after "_" ("Title_-_Gathering_Storm" is a subtitle) and not starting with "_"
const GROUP_SUFFIX = /(?<=[^\s_])-([A-Za-z0-9][A-Za-z0-9_]*)\s*$/;

/**
 * Remove a trailing scene group ("-CODEX", "-I_KnoW", "-RAZOR1911") from the raw release.
 * Only a dash with no space before it counts, and the suffix must look like a group: a known
 * name, or several capitals, a digit or an underscore. "Hitman-Absolution", "Spider-Man" and
 * "Mass Effect - Andromeda" keep their last word.
 */
function stripGroupSuffix(raw: string, gameLastWord = ''): string {
  const m = GROUP_SUFFIX.exec(raw);
  if (!m) return raw;
  const group = m[1];
  // "SPIDER-MAN", "F-ZERO": the suffix is the end of the game's own title
  if (group.toLowerCase() === gameLastWord) return raw;
  // "-II", "-IV" are sequel numbers, not groups
  if (numeralValue(group.toLowerCase()) !== null) return raw;
  const looksLikeGroup =
    CLUTTER.has(group.toLowerCase()) ||
    (/[a-z]/i.test(group) && (/[A-Z].*[A-Z]/.test(group) || /\d/.test(group) || group.includes('_')));
  return looksLikeGroup ? raw.slice(0, m.index) : raw;
}

// tagged: the only other words come after release tags ("Game.GOG.SomeTag"): most likely an
// unknown tag, not another game's name
type Containment = 'clean' | 'sequel' | 'extra' | 'dlc' | 'tagged' | 'remaster';

// Qualifiers that, after a title, name its remaster or re-release ("Age of Empires II
// Definitive Edition" when "Age of Empires II" is wanted). Store-bundle words are not here.
const REMASTER_WORDS = new Set(['remastered', 'remaster', 'definitive', 'legendary', 'enhanced', 'redux', 'special', 'directors']);

/** Words that mark the leftover as content for the game ("Patient Zero DLC", "Gathering Storm Expansion"). */
function hasDlcMarker(words: string[]): boolean {
  return (
    words.some((w) => ['dlc', 'dlcs', 'expansion', 'addon', 'addons'].includes(w)) ||
    (words.includes('add') && words.includes('on')) ||
    (words.includes('season') && words.includes('pass'))
  );
}

/**
 * Classify the text after a matched title: clean when every word is clutter, a sequel when
 * the first other word is a numeral, else extra words (expansion, spin-off, port).
 */
function classifyRemainder(remainderText: string, titleNorm: string, years: YearRule): Containment {
  let remainder = remainderText;
  const titleWords = new Set(tokens(titleNorm));
  remainder = remainder
    // Build/update numbers and sizes are not years ("Build.2010", "2005 MB")
    .replace(/\b(?:build|update|patch|hotfix)[\s._-]*\d+(?:[._]\d+)*/gi, ' ')
    .replace(/\bv\d+(?:[._]\d+)*/gi, ' ')
    // Spelled-out platforms with their number are tags, not sequels ("Switch.2", "PlayStation 5")
    .replace(/\b(?:nintendo[\s._-]*)?switch[\s._-]*2\b/gi, ' switch ')
    .replace(/\bplaystation[\s._-]*[1-5]\b/gi, ' playstation ')
    .replace(/\bxbox[\s._-]*(?:one|360|series[\s._-]*[xs])\b/gi, ' xbox ')
    .replace(/\d+(?:[.,]\d+)?\s*(?:mb|gb)\b/gi, ' ');
  // Years first, before brackets ("Doom (1993)") and versions ("RE4.2005") are stripped
  for (const m of remainder.matchAll(YEAR_IN_TEXT)) {
    if (!isReleaseYear(m[1], years)) return 'sequel';
  }
  const lastWord = titleNorm.split(' ').pop() ?? '';
  const afterNumber = numeralValue(lastWord) !== null;
  const rest = stripVersions(stripPlusTail(stripBracketed(remainder)), afterNumber);
  const words = normalizeTitleForMatch(rest).split(' ').filter(Boolean);
  // A remaster qualifier the wanted title lacks: the release is the remaster, another product
  if (words.some((w) => REMASTER_WORDS.has(w) && !titleWords.has(w))) return 'remaster';
  // "Persona 5 Royal" is an expanded re-release; "Royal Edition" is a store bundle
  const royal = words.indexOf('royal');
  if (royal >= 0 && !titleWords.has('royal') && words[royal + 1] !== 'edition') return 'remaster';
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (isClutter(word, years) || (/^\d{4}$/.test(word) && isYear(Number(word)))) continue;
    // "incl 5 DLCs", "3 bonus"
    if (/^\d+$/.test(word) && ['dlc', 'dlcs', 'bonus'].includes(words[i + 1])) {
      i++;
      continue;
    }
    if (numeralValue(word) !== null) return 'sequel';
    if (hasDlcMarker(words)) return 'dlc';
    // After a real release tag ("GOG", "x64", "Linux"), not a plain word ("Pre", "Gold"),
    // an unknown word is more likely another tag than part of another game's name
    const afterTag = words.slice(0, i).some((w) => CLUTTER.has(w) && !PLAIN_WORDS.has(w));
    return afterTag ? 'tagged' : 'extra';
  }
  return 'clean';
}

function tokens(norm: string): string[] {
  return norm ? norm.split(' ') : [];
}

function numeralSet(norm: string): Set<number> {
  const set = new Set<number>();
  for (const token of tokens(norm)) {
    const value = numeralValue(token);
    if (value !== null) set.add(value);
  }
  return set;
}

/**
 * Whether the release carries a different series number than the game ("Fallout 3" vs
 * "Fallout.4"). A release with no number at all ("Skyrim.Special.Edition" for "The Elder
 * Scrolls V: Skyrim Special Edition") is not counted. "VI" and "6" are equal; release years
 * are ignored.
 */
export function conflictingNumeral(gameNorm: string, releaseNorm: string, years: YearRule): boolean {
  const words = tokens(releaseNorm);
  const releaseNumerals = new Set(
    words
      // clutter ("4k", the release year) and DLC counts ("5 DLCs") are not series numbers
      .filter((t, i) => !isClutter(t, years) && !['dlc', 'dlcs', 'bonus'].includes(words[i + 1]))
      .map(numeralValue)
      .filter((v): v is number => v !== null),
  );
  if (releaseNumerals.size === 0) return false;
  const gameNumerals = numeralSet(gameNorm);
  return [...gameNumerals].some((v) => !releaseNumerals.has(v)) || [...releaseNumerals].some((v) => !gameNumerals.has(v));
}

const STOPWORDS = new Set(['a', 'an', 'the', 'of', 'and', 'to', 'in', 'on', 'for', 'at', 'by']);

/**
 * Share of the game title's significant words found in the release. Stopwords and other
 * 1-2 letter words are ignored; numerals always count. Words must match a whole release word.
 */
export function wordMatchRatio(gameNorm: string, releaseNorm: string): number {
  const words = significantWords(gameNorm);
  if (words.length === 0) return 0;
  const releaseTokens = new Set(tokens(releaseNorm));
  const releaseNumerals = numeralSet(releaseNorm);
  const matched = words.filter((word) => {
    const value = numeralValue(word);
    if (value !== null) return releaseNumerals.has(value);
    // Whole words only: "doom" must not match inside "Doomsday", "prey" inside "Osprey"
    return releaseTokens.has(word);
  });
  return matched.length / words.length;
}

// Edition suffixes that only name a store bundle of the same game. Any other suffix
// ("Special Edition", "BFG Edition", "Director's Cut", "Legendary Edition") is treated as
// a remaster or re-release: a separate product from the shorter title.
const STORE_EDITION =
  /^(?:the )?(?:(?:(?:game of the year|goty|digital deluxe|super deluxe|deluxe|complete|ultimate|gold|premium|standard|collectors|limited|launch|platinum|digital) )+edition|goty|game of the year)$/;

/** Whether an edition suffix stripped from a title names a remaster rather than a store edition. */
export function isRemasterSuffix(suffix: string): boolean {
  const norm = normalizeTitleForMatch(suffix);
  return norm.length > 0 && !STORE_EDITION.test(norm);
}

export type TitleMatch =
  /** Full game title followed only by clutter */
  | { kind: 'full' }
  /**
   * Title without its edition suffix followed only by clutter. remaster: the suffix names
   * a remaster, so the shorter title is most likely the original, a different product.
   */
  | { kind: 'base'; remaster: boolean }
  /**
   * Title followed by other words: an expansion, spin-off or port of that title. dlc: the
   * words are marked as content for the game ("DLC", "Expansion"), not another game.
   * unsure: the words follow a release tag ("Game.GOG.Something"), so they may be an
   * unknown tag or an expansion name: not another game, but never downloaded on its own.
   */
  | { kind: 'extra'; of: 'full' | 'base'; dlc?: true; unsure?: true }
  /** Another numbered game in the series */
  | { kind: 'sequel' }
  /** Other words before the title: a different game ("Rise of the Tomb Raider") */
  | { kind: 'other' }
  /** Title not found; share of its significant words in the release */
  | { kind: 'partial'; ratio: number };

/**
 * Whether the match names a different game than the wanted one. An expansion of the
 * full title ("Civilization VI Rise and Fall") is not counted: it may be the game's own DLC.
 */
export function isOtherGame(match: TitleMatch): boolean {
  return (
    match.kind === 'sequel' ||
    match.kind === 'other' ||
    (match.kind === 'extra' && match.of === 'base' && !match.dlc && !match.unsure) ||
    (match.kind === 'base' && match.remaster)
  );
}

/**
 * Whether the title match is good enough to download on: the game itself (with or without
 * its store-edition suffix, or with expansion words), or most of its words. Score and
 * confidence are separate; this only judges the title.
 */
export function isAcceptableTitle(match: TitleMatch): boolean {
  if (isOtherGame(match)) return false;
  // Title plus other words is an expansion, DLC or another game that starts with the title
  // ("DOOM Eternal" for "DOOM"): left to manual search
  if (match.kind === 'extra') return false;
  // Word overlap alone only when every word is there: "Jedi Fallen Order" shares 3 of 4
  // words with "Jedi Survivor"
  if (match.kind === 'partial') return match.ratio === 1;
  return true;
}

/** Significant (non-stopword, 3+ letter or numeral) words of a normalized title. */
function significantWords(norm: string): string[] {
  return tokens(norm).filter((w) => numeralValue(w) !== null || (w.length > 2 && !STOPWORDS.has(w)));
}

const EDITION_WORDS = new Set([
  'edition', 'goty', 'game', 'of', 'the', 'year', 'deluxe', 'complete', 'definitive', 'ultimate',
  'gold', 'premium', 'special', 'limited', 'collectors', 'standard', 'enhanced', 'legendary',
  'anniversary', 'digital', 'directors', 'cut', 'royal', 'platinum', 'super', 'launch',
]);

/**
 * Tails of a title, longest first, cut only after a possessive or a colon: releases often
 * drop a publisher or series prefix ("Ghost.Recon.Breakpoint" for "Tom Clancy's Ghost Recon
 * Breakpoint", "Skyrim.Special.Edition" for "The Elder Scrolls V: Skyrim Special Edition"),
 * but "Tomb Raider" never stands for "Rise of the Tomb Raider". A tail needs 2+ significant
 * words, one of them not an edition word, so "Halo: Infinite" never matches on "infinite"
 * and "Civilization VI: Digital Deluxe Edition" never matches on "digital deluxe edition".
 */
function titleTails(rawTitle: string): string[] {
  const tails: string[] = [];
  for (const m of rawTitle.matchAll(/\p{L}['’]s?(?=\s)|:/gu)) {
    // A possessive cut only after a publisher prefix ("Tom Clancy's"), not "Baldur's"
    if (m[0] !== ':' && !PUBLISHER_PREFIXES.has(normalizeTitleForMatch(rawTitle.slice(0, m.index + m[0].length)))) {
      continue;
    }
    const norm = normalizeGameTitle(rawTitle.slice(m.index + m[0].length));
    const significant = significantWords(norm);
    if (significant.length < 2 || !significant.some((w) => !EDITION_WORDS.has(w))) continue;
    tails.push(norm);
  }
  return tails;
}

/**
 * How a game whose title has an edition suffix relates to the shorter title, from IGDB:
 * - edition: an edition of a base game (IGDB version_parent: "Digital Deluxe Edition",
 *   "Royal Edition"), so a release of the shorter title is the same game.
 * - separate: a remake, remaster, expanded game or port (IGDB game_type 8-11:
 *   "Gears of War: Ultimate Edition", "Mass Effect Legendary Edition"), so a release of
 *   the shorter title is the original, another game.
 * - unknown: no IGDB data (not fetched yet, or a main game IGDB links to nothing); the
 *   suffix wording decides (isRemasterSuffix).
 */
export type EditionRelation = 'edition' | 'separate' | 'unknown';

// Remake, remaster, expanded game, port. Bundles (3) are left to the suffix wording: a
// "Game of the Year" bundle contains the base game rather than replacing it.
const SEPARATE_GAME_TYPES = new Set([8, 9, 10, 11]);

export function editionRelation(game: {
  igdbGameType?: number | null;
  igdbVersionParent?: number | null;
}): EditionRelation {
  // A remaster IGDB also links to the original is still a separate product
  if (game.igdbGameType != null && SEPARATE_GAME_TYPES.has(game.igdbGameType)) return 'separate';
  if (game.igdbVersionParent) return 'edition';
  return 'unknown';
}

/** Whether the shorter title (edition suffix stripped) names a different product. */
function shorterTitleIsOtherProduct(suffix: string, relation: EditionRelation): boolean {
  if (relation === 'edition') return false;
  if (relation === 'separate') return true;
  return isRemasterSuffix(suffix);
}

type MatchableGame = {
  title: string;
  year?: number | null;
  igdbGameType?: number | null;
  igdbVersionParent?: number | null;
};

/** matchTitle for a stored game, using its year and IGDB edition info. */
export function matchGame(releaseTitle: string, game: MatchableGame): TitleMatch {
  return matchTitle(releaseTitle, game.title, game.year, editionRelation(game));
}

/**
 * The title to search indexers with: without a store-edition suffix (indexers match
 * literally, and releases rarely carry "Digital Deluxe Edition"), but with the qualifier of
 * a separate product ("Legendary Edition", "BFG Edition"), whose releases carry it and which
 * the bare series name would bury under the other games of the series.
 */
export function searchTitleForGame(game: MatchableGame): string {
  const base = stripEditionSuffix(game.title);
  const suffix = game.title.trim().slice(base.length);
  if (!suffix) return game.title;
  return shorterTitleIsOtherProduct(suffix, editionRelation(game)) ? game.title : base;
}

/**
 * Match a release title against a game. gameYear, when known, tells a release-year tag
 * ("Hitman.2016") from an older game ("Doom.1993" for the 2016 Doom). relation is the
 * game's IGDB edition info (see EditionRelation); prefer matchGame for stored games.
 */
export function matchTitle(
  releaseTitle: string,
  gameTitle: string,
  gameYear?: number | null,
  relation: EditionRelation = 'unknown',
): TitleMatch {
  const fullNorm = normalizeGameTitle(gameTitle);
  // "Online-Fix" is a tag, removed before the group strip would leave a bare "Online".
  // A lowercase "v" spaced from its number is a version ("Game.v.1.0.3" -> "v1.0.3"); an
  // uppercase "V" is left alone, as it is usually a numeral ("Grand.Theft.Auto.V.1.0.2802").
  const release = releaseTitle
    .replace(/online[\s._-]*fix/gi, ' ')
    .replace(/(?<![\p{L}\p{N}])v[\s._]+(?=\d)/gu, 'v');
  const releaseFolded = foldCase(stripGroupSuffix(release, tokens(fullNorm).pop()));
  // An annual series has its release year in the title ("Football Manager 2024", out 2023);
  // "Cyberpunk 2077" or "Anno 2070" only look like one
  const titleYears = tokens(fullNorm)
    .filter((t) => /^\d{4}$/.test(t) && isYear(Number(t)))
    .map(Number);
  const years: YearRule = {
    gameYear,
    titleHasYear: !!gameYear && titleYears.some((y) => Math.abs(y - gameYear) <= 1),
    titleYears,
  };
  const baseTitle = stripEditionSuffix(gameTitle);
  const baseNorm = normalizeGameTitle(baseTitle);
  const suffix = gameTitle.trim().slice(baseTitle.length);
  const remaster = shorterTitleIsOtherProduct(suffix, relation);
  // Distinctive words of the edition suffix ("legendary", "bfg"): a release naming the
  // edition without the word "Edition" ("Mass.Effect.Legendary") is the edition itself
  const suffixWords = tokens(normalizeTitleForMatch(suffix)).filter((w) => !['edition', 'the', 'of'].includes(w));

  const toMatch = (c: Containment, of: 'full' | 'base'): TitleMatch => {
    if (c === 'clean') return { kind: 'full' };
    if (c === 'sequel') return { kind: 'sequel' };
    if (c === 'remaster') return { kind: 'other' };
    if (c === 'dlc') return { kind: 'extra', of, dlc: true };
    if (c === 'tagged') return { kind: 'extra', of, unsure: true };
    return { kind: 'extra', of };
  };

  /** Classify what follows a base-title match. */
  const classifyBase = (rest: string, titleNorm: string): TitleMatch => {
    const restWords = tokens(normalizeTitleForMatch(rest));
    if (suffixWords.length > 0 && suffixWords.every((w) => restWords.includes(w))) {
      let stripped = rest;
      for (const w of suffixWords) stripped = stripped.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(w)}(?![\\p{L}\\p{N}])`, 'u'), ' ');
      const c = classifyRemainder(stripped, titleNorm, years);
      return toMatch(c, 'full');
    }
    const c = classifyRemainder(rest, titleNorm, years);
    if (c === 'clean') return { kind: 'base', remaster };
    return toMatch(c, 'base');
  };

  const classifyFull = (rest: string, titleNorm: string): TitleMatch => {
    const c = classifyRemainder(rest, titleNorm, years);
    return toMatch(c, 'full');
  };

  const fullRest = findTitle(releaseFolded, fullNorm);
  if (fullRest === PREFIXED) return { kind: 'other' };
  if (fullRest !== null) return classifyFull(fullRest, fullNorm);

  if (baseNorm !== fullNorm) {
    const baseRest = findTitle(releaseFolded, baseNorm);
    if (baseRest === PREFIXED) return { kind: 'other' };
    if (baseRest !== null) return classifyBase(baseRest, baseNorm);
  }

  // Tails of the title (publisher or series prefix dropped); the release must start with one
  const releaseUnbracketed = stripBracketed(releaseFolded);
  for (const tail of titleTails(gameTitle)) {
    const rest = findTitle(releaseUnbracketed, tail, true);
    if (typeof rest === 'string') return classifyFull(rest, tail);
  }
  if (baseNorm !== fullNorm) {
    for (const tail of titleTails(baseTitle)) {
      const rest = findTitle(releaseUnbracketed, tail, true);
      if (typeof rest === 'string') return classifyBase(rest, tail);
    }
  }

  const releaseNorm = normalizeTitleForMatch(stripVersions(stripPlusTail(stripBracketed(releaseFolded))));
  if (conflictingNumeral(baseNorm, releaseNorm, years)) return { kind: 'sequel' };
  const ratio = wordMatchRatio(baseNorm, releaseNorm);
  // A release that adds no words of its own but lacks some of the title's is a shorter
  // title: usually the original of a remake ("Final.Fantasy.VII" for "Final Fantasy VII Remake")
  const gameWords = new Set(significantWords(baseNorm).map((w) => String(numeralValue(w) ?? w)));
  const ownWords = significantWords(releaseNorm).filter((w) => !isClutter(w, years));
  const addsNothing = ownWords.every((w) => gameWords.has(String(numeralValue(w) ?? w)));
  if (ratio < 1 && addsNothing) {
    return { kind: 'partial', ratio: 0 };
  }
  // Every title word plus words of its own ("Sims.4.Cats.and.Dogs" for "The Sims 4"): an
  // expansion or another game, never downloaded on its own
  if (ratio === 1 && !addsNothing) return { kind: 'extra', of: 'full' };
  return { kind: 'partial', ratio };
}
