import { describe, expect, test } from 'bun:test';
import { resolvePlatformCategories, hasDedicatedCategory } from '../../src/server/utils/platformCategories';

import { SettingsService, SETTINGS_KEYS } from '../../src/server/services/SettingsService';

const PC = [4050];
describe('resolvePlatformCategories', () => {
  test('PC spellings use global', () => {
    expect(resolvePlatformCategories('PC', null, PC)).toEqual([4050]);
    expect(resolvePlatformCategories('PC (Microsoft Windows)', { PC: [1] }, PC)).toEqual([4050]);
  });
  test('defaults', () => {
    expect(resolvePlatformCategories('PlayStation 4', null, PC)).toEqual([1180]);
    expect(resolvePlatformCategories('Nintendo Switch', null, PC)).toEqual([1000]);
  });
  test('override wins, matched by key', () =>
    expect(resolvePlatformCategories('Nintendo Switch', { 'nintendo switch': [1000, 100030] }, PC)).toEqual([1000, 100030]));
  test('empty override array means no override', () => {
    expect(resolvePlatformCategories('PlayStation 4', { 'PlayStation 4': [] }, PC)).toEqual([1180]);
    expect(resolvePlatformCategories('Sega Saturn', { 'Sega Saturn': [] }, PC)).toEqual([1000]);
  });
  test('unknown console falls back to 1000', () =>
    expect(resolvePlatformCategories('Sega Saturn', {}, PC)).toEqual([1000]));
  test('falls back when map missing', () =>
    expect(resolvePlatformCategories('Xbox One', null, PC)).toEqual([1140]));
});

describe('hasDedicatedCategory', () => {
  test('1000 alone is not dedicated', () => expect(hasDedicatedCategory([1000])).toBe(false));
  test('1180 is dedicated', () => expect(hasDedicatedCategory([1000, 1180])).toBe(true));
});

describe('SettingsService platform categories', () => {
  // Stub the private cache read on a fresh instance; no module mocking, so nothing leaks
  function makeService(raw: Record<string, string | null>) {
    const svc = new SettingsService();
    (svc as any).getCached = async (key: string) => raw[key] ?? null;
    return svc;
  }
  const KEY = SETTINGS_KEYS.PROWLARR_PLATFORM_CATEGORIES;

  test('overrides: missing setting gives {}', async () =>
    expect(await makeService({}).getPlatformCategoryOverrides()).toEqual({}));
  test('overrides: invalid JSON gives {}', async () =>
    expect(await makeService({ [KEY]: '{nope' }).getPlatformCategoryOverrides()).toEqual({}));
  test('overrides: non-object values give {}', async () => {
    expect(await makeService({ [KEY]: '[1,2]' }).getPlatformCategoryOverrides()).toEqual({});
    expect(await makeService({ [KEY]: '"foo"' }).getPlatformCategoryOverrides()).toEqual({});
    expect(await makeService({ [KEY]: '5' }).getPlatformCategoryOverrides()).toEqual({});
  });
  test('overrides: entries that are not integer arrays are dropped', async () =>
    expect(
      await makeService({ [KEY]: '{"X":"foo","Y":[1,"a"],"Z":[1.5],"Wii U":[1130]}' }).getPlatformCategoryOverrides()
    ).toEqual({ 'Wii U': [1130] }));

  test('platforms: empty input falls back to global list', async () =>
    expect(
      await makeService({ prowlarr_categories: '[4050,4020]' }).getProwlarrCategoriesForPlatforms([])
    ).toEqual([4050, 4020]));
  test('platforms: union is deduped and sorted', async () =>
    expect(
      await makeService({
        prowlarr_categories: '[4050]',
        [KEY]: '{"Xbox One":[1140,1000]}',
      }).getProwlarrCategoriesForPlatforms(['PlayStation 4', 'Xbox One', 'Nintendo Switch', 'PC'])
    ).toEqual([1000, 1140, 1180, 4050]));
  test('platforms: empty PC list uses default PC categories in a mixed union', async () =>
    expect(
      await makeService({ prowlarr_categories: '[]' }).getProwlarrCategoriesForPlatforms(['PlayStation 4', 'PC'])
    ).toEqual([1180, 4050]));
  test('platforms: empty PC list alone stays unfiltered', async () =>
    expect(
      await makeService({ prowlarr_categories: '[]' }).getProwlarrCategoriesForPlatforms(['PC', 'PC (Microsoft Windows)'])
    ).toEqual([]));
});
