import { describe, expect, test } from 'bun:test';
import { platformKey, isSamePlatform, platformFamily, platformLabel, detectReleasePlatform, isPlatformMatch, libraryPlatformMatchRank, matchesPlatformFilter } from '../../src/shared/platform';

describe('platformKey', () => {
  test('collapses PC spellings', () => {
    for (const p of ['PC', 'pc', 'PC (Microsoft Windows)', 'PC (Windows)', 'Windows', 'macOS', 'Mac', 'Linux']) expect(platformKey(p)).toBe('pc');
  });
  test('does not collapse PC Engine into pc', () => {
    expect(platformKey('PC Engine')).toBe('pc engine');
    expect(platformKey('PC Engine SuperGrafx')).toBe('pc engine supergrafx');
    expect(platformFamily('PC Engine')).toBe('other');
    expect(platformKey('PC (Windows)')).toBe('pc');
    expect(platformKey('PC (Microsoft Windows)')).toBe('pc');
  });
  test('lowercases others',() => expect(platformKey(' Nintendo Switch ')).toBe('nintendo switch'));
  test('empty', () => { expect(platformKey(undefined)).toBe(''); expect(platformKey('')).toBe(''); });
  test('isSamePlatform', () => {
    expect(isSamePlatform('PC', 'PC (Microsoft Windows)')).toBe(true);
    expect(isSamePlatform('PlayStation 4', 'PlayStation 5')).toBe(false);
  });
});

describe('platformFamily / platformLabel', () => {
  test.each([
    ['PC (Microsoft Windows)', 'pc', 'PC'], ['Nintendo Switch', 'nintendo', 'Switch'],
    ['Nintendo Switch 2', 'nintendo', 'Switch 2'],
    ['Wii U', 'nintendo', 'Wii U'], ['PlayStation 4', 'playstation', 'PS4'],
    ['PlayStation 5', 'playstation', 'PS5'], ['Xbox Series X|S', 'xbox', 'Series X|S'],
    ['Xbox One', 'xbox', 'Xbox One'], ['Sega Saturn', 'other', 'Sega Saturn'],
  ])('%s', (name, family, label) => {
    expect(platformFamily(name)).toBe(family as any);
    expect(platformLabel(name)).toBe(label);
  });
  test('Mac and Linux labels', () => {
    expect(platformLabel('Mac')).toBe('Mac');
    expect(platformLabel('macOS')).toBe('Mac');
    expect(platformLabel('Linux')).toBe('Linux');
    expect(platformFamily('Mac')).toBe('pc');
    expect(platformFamily('Linux')).toBe('pc');
  });
  test('trims label input', () => {
    expect(platformLabel('  Sega Saturn  ')).toBe('Sega Saturn');
    expect(platformLabel('  Super Long Platform Name Here')).toBe('Super Long Pla…');
  });
  test('truncates long unknown names', () => expect(platformLabel('Super Long Platform Name Here')).toBe('Super Long Pla…'));
});

describe('detectReleasePlatform / isPlatformMatch (moved, unchanged)', () => {
  test('detects Switch 2 separately from Switch', () => {
    expect(detectReleasePlatform('Mario Kart World Switch 2-VENOM')).toBe('Nintendo Switch 2');
    expect(detectReleasePlatform('Mario Kart World NSW2-VENOM')).toBe('Nintendo Switch 2');
    expect(detectReleasePlatform('Mario Kart World Nintendo Switch2')).toBe('Nintendo Switch 2');
    expect(detectReleasePlatform('Hades Switch 20th Anniversary')).toBe('Nintendo Switch');
  });
  test('Switch version numbers and bundles are not Switch 2', () => {
    expect(detectReleasePlatform('Hades Switch 2.0.1 Update NSW-VENOM')).toBe('Nintendo Switch');
    expect(detectReleasePlatform('Hades Switch 2-in-1 Bundle')).toBe('Nintendo Switch');
  });
  test('Switch and Switch 2 are not a family match', () => {
    expect(isPlatformMatch('Nintendo Switch', 'Nintendo Switch 2')).toBe(false);
    expect(isPlatformMatch('Nintendo Switch 2', 'Nintendo Switch')).toBe(false);
    expect(isPlatformMatch('Nintendo Switch 2', 'Nintendo Switch 2')).toBe(true);
    expect(isPlatformMatch('Nintendo Switch', 'Nintendo Switch')).toBe(true);
  });
  test('detects', () => {
    expect(detectReleasePlatform('Hades NSW-VENOM')).toBe('Nintendo Switch');
    expect(detectReleasePlatform('Bloodborne PS4-DUPLEX')).toBe('PlayStation 4');
    expect(detectReleasePlatform('Hades-RUNE')).toBeNull();
  });
  test('family match', () => {
    expect(isPlatformMatch('PC (Microsoft Windows)', 'PC')).toBe(true);
    expect(isPlatformMatch('Nintendo Switch', 'PC')).toBe(false);
  });
});

describe('libraryPlatformMatchRank', () => {
  test('exact', () => expect(libraryPlatformMatchRank('Nintendo Switch', 'Nintendo Switch')).toBe(3));
  test('pc key', () => expect(libraryPlatformMatchRank('PC', 'PC (Microsoft Windows)')).toBe(2));
  test('Mac/Linux do not match Windows PC', () => {
    expect(libraryPlatformMatchRank('Linux', 'PC')).toBe(0);
    expect(libraryPlatformMatchRank('Mac', 'PC (Microsoft Windows)')).toBe(0);
    expect(libraryPlatformMatchRank('PC (Microsoft Windows)', 'Linux')).toBe(0);
    expect(libraryPlatformMatchRank('Mac', 'Linux')).toBe(0);
    expect(libraryPlatformMatchRank('PC', 'PC (Microsoft Windows)')).toBe(2);
    expect(libraryPlatformMatchRank('Mac', 'Mac')).toBe(3);
  });
  test('matches short name by family', () => {
    expect(libraryPlatformMatchRank('Switch', 'Nintendo Switch')).toBeGreaterThanOrEqual(1);
    expect(libraryPlatformMatchRank('switch', 'Nintendo Switch')).toBeGreaterThanOrEqual(1);
  });
  test('same family generic label', () => {
    expect(libraryPlatformMatchRank('PlayStation', 'PlayStation 4')).toBe(1);
    expect(libraryPlatformMatchRank('PlayStation', 'PlayStation 5')).toBe(1);
  });
  test('no cross family', () => expect(libraryPlatformMatchRank('PlayStation 4', 'Nintendo Switch')).toBe(0));
  test('family-named libraries', () => {
    expect(libraryPlatformMatchRank('Nintendo', 'Nintendo Switch 2')).toBe(1);
    expect(libraryPlatformMatchRank('xbox', 'Xbox One')).toBe(1);
    expect(libraryPlatformMatchRank('Sony', 'PlayStation 5')).toBe(1);
    expect(libraryPlatformMatchRank('Nintendo', 'PlayStation 5')).toBe(0);
  });
  test('specific console library does not take a sibling console', () => {
    expect(libraryPlatformMatchRank('PlayStation 3', 'PlayStation 4')).toBe(0);
    expect(libraryPlatformMatchRank('PS3', 'PlayStation 4')).toBe(0);
    expect(libraryPlatformMatchRank('Switch', 'Nintendo Switch 2')).toBe(0);
    expect(libraryPlatformMatchRank('Switch 2', 'Nintendo Switch 2')).toBe(2);
  });
  test('short console names match their own console', () => {
    expect(libraryPlatformMatchRank('PS3', 'PlayStation 3')).toBe(2);
    expect(libraryPlatformMatchRank('ps2', 'PlayStation 2')).toBe(2);
    expect(libraryPlatformMatchRank('3DS', 'Nintendo 3DS')).toBe(2);
    expect(libraryPlatformMatchRank('Vita', 'PlayStation Vita')).toBe(2);
    expect(libraryPlatformMatchRank('X360', 'Xbox 360')).toBe(2);
    expect(libraryPlatformMatchRank('Series X', 'Xbox Series X|S')).toBe(2);
    expect(libraryPlatformMatchRank('XSX', 'Xbox Series X|S')).toBe(2);
    expect(libraryPlatformMatchRank('X360', 'Xbox One')).toBe(0);
    expect(libraryPlatformMatchRank('3DS', 'Nintendo DS')).toBe(0);
  });
  test('empty', () => {
    expect(libraryPlatformMatchRank(null, 'PC')).toBe(0);
    expect(libraryPlatformMatchRank('  ', 'PC')).toBe(0);
  });
});

describe('matchesPlatformFilter', () => {
  test('include groups PC spellings', () => {
    expect(matchesPlatformFilter('PC (Microsoft Windows)', ['pc'])).toBe(true);
  });
  test('exclude', () => {
    expect(matchesPlatformFilter('Nintendo Switch', ['!nintendo switch'])).toBe(false);
  });
  test('empty', () => {
    expect(matchesPlatformFilter('PC', [])).toBe(true);
  });
  test('include miss', () => {
    expect(matchesPlatformFilter('PlayStation 4', ['pc'])).toBe(false);
  });
});
