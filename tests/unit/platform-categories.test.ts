import { describe, expect, test } from 'bun:test';
import { resolvePlatformCategories, hasDedicatedCategory } from '../../src/server/utils/platformCategories';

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
  test('unknown console falls back to 1000', () =>
    expect(resolvePlatformCategories('Sega Saturn', {}, PC)).toEqual([1000]));
  test('falls back when map missing', () =>
    expect(resolvePlatformCategories('Xbox One', null, PC)).toEqual([1140]));
});

describe('hasDedicatedCategory', () => {
  test('1000 alone is not dedicated', () => expect(hasDedicatedCategory([1000])).toBe(false));
  test('1180 is dedicated', () => expect(hasDedicatedCategory([1000, 1180])).toBe(true));
});
