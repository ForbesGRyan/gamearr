import { describe, expect, test } from 'bun:test';
import { platformScoreAdjustment, categoriesOverlap, passesPlatformAutoGrabGate } from '../../src/server/utils/releasePlatform';

describe('platformScoreAdjustment', () => {
  test('mismatch', () => expect(platformScoreAdjustment('Hades PS4-DUPLEX', 'PC')).toEqual({ delta: -200, mismatch: true }));
  test('match', () => expect(platformScoreAdjustment('Hades NSW', 'Nintendo Switch')).toEqual({ delta: 10, mismatch: false }));
  test('none', () => expect(platformScoreAdjustment('Hades-RUNE', 'PC')).toEqual({ delta: 0, mismatch: false }));
  test('no game platform', () => expect(platformScoreAdjustment('Hades NSW', null)).toEqual({ delta: 0, mismatch: false }));
});

describe('categoriesOverlap', () => {
  test('parent covers child', () => expect(categoriesOverlap([1180], [1000])).toBe(true));
  test('pc vs console', () => expect(categoriesOverlap([4050], [1000])).toBe(false));
  test('child vs other child', () => expect(categoriesOverlap([1140], [1180])).toBe(false));
  test('equal ids', () => expect(categoriesOverlap([1180], [1180])).toBe(true));
});

describe('passesPlatformAutoGrabGate', () => {
  test('PC always ok', () => expect(passesPlatformAutoGrabGate({ title: 'Hades-RUNE', categories: [4050] }, 'PC', [4050]).ok).toBe(true));
  test('rejects PC-category release for Switch', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW', categories: [4050] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'category' }));
  test('rejects untagged release for Switch', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades-RUNE', categories: [1000] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'title' }));
  test('rejects PS4 title for PS5 (exact platform required)', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Game PS4-X', categories: [1000] }, 'PlayStation 5', [1000]).ok).toBe(false));
  test('accepts tagged Switch release', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW-VENOM', categories: [1000] }, 'Nintendo Switch', [1000]).ok).toBe(true));
  test('dedicated category needs no title word', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX', categories: [1180] }, 'PlayStation 4', [1180]).ok).toBe(true));
  test('unknown release categories skip category check', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX' }, 'PlayStation 4', [1180]).ok).toBe(true));
});
