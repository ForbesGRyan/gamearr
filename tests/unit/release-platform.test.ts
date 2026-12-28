import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { indexerService } from '../../src/server/services/IndexerService';
import { settingsService } from '../../src/server/services/SettingsService';
import { platformScoreAdjustment, categoriesOverlap, passesPlatformAutoGrabGate } from '../../src/server/utils/releasePlatform';

describe('platformScoreAdjustment', () => {
  test('mismatch', () => expect(platformScoreAdjustment('Hades PS4-DUPLEX', 'PC')).toEqual({ delta: -200, mismatch: true }));
  test('match', () => expect(platformScoreAdjustment('Hades NSW', 'Nintendo Switch')).toEqual({ delta: 10, mismatch: false }));
  test('none', () => expect(platformScoreAdjustment('Hades-RUNE', 'PC')).toEqual({ delta: 0, mismatch: false }));
  test('no game platform', () => expect(platformScoreAdjustment('Hades NSW', null)).toEqual({ delta: 0, mismatch: false }));
});

describe('platformScoreAdjustment Switch vs Switch 2', () => {
  test('Switch 2 release for a Switch game is a mismatch', () =>
    expect(platformScoreAdjustment('Mario Kart World Switch 2-VENOM', 'Nintendo Switch')).toEqual({ delta: -200, mismatch: true }));
  test('Switch release for a Switch 2 game is a mismatch', () =>
    expect(platformScoreAdjustment('Hades NSW-VENOM', 'Nintendo Switch 2')).toEqual({ delta: -200, mismatch: true }));
  test('Switch update with a version number still matches Switch', () =>
    expect(platformScoreAdjustment('Hades Switch 2.0.1 Update NSW-VENOM', 'Nintendo Switch')).toEqual({ delta: 10, mismatch: false }));
});

describe('categoriesOverlap', () => {
  test('parent covers child', () => expect(categoriesOverlap([1180], [1000])).toBe(true));
  test('pc vs console', () => expect(categoriesOverlap([4050], [1000])).toBe(false));
  test('generic release does not overlap dedicated game category', () => expect(categoriesOverlap([1000], [1180])).toBe(false));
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
  test('unknown release categories need title evidence', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX' }, 'PlayStation 4', [1180])).toEqual({ ok: false, reason: 'title' }));
  test('generic [1000] release rejected for PS4 game', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades-RUNE', categories: [1000] }, 'PlayStation 4', [1180])).toEqual({ ok: false, reason: 'category' }));
  test('[1000, 1180] release ok for PS4 game', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX', categories: [1000, 1180] }, 'PlayStation 4', [1180]).ok).toBe(true));
  test('generic release with NSW title ok for Switch', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW-VENOM', categories: [1000] }, 'Nintendo Switch', [1000]).ok).toBe(true));
  test('PS4-category release needs NSW title for Switch game with generic cats', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades-DUPLEX', categories: [1180] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'title' }));
  test('Switch game rejects Switch 2 release', () => {
    expect(passesPlatformAutoGrabGate({ title: 'Mario Kart World Switch 2-VENOM', categories: [1000] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'title' });
    expect(passesPlatformAutoGrabGate({ title: 'Mario Kart World NSW2-VENOM', categories: [1000] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'title' });
  });
  test('Switch 2 game accepts Switch 2 release', () => {
    expect(passesPlatformAutoGrabGate({ title: 'Mario Kart World Switch 2-VENOM', categories: [1000] }, 'Nintendo Switch 2', [1000]).ok).toBe(true);
    expect(passesPlatformAutoGrabGate({ title: 'Mario Kart World Switch2-VENOM', categories: [1000] }, 'Nintendo Switch 2', [1000]).ok).toBe(true);
  });
  test('Switch 2 game rejects Switch release', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW-VENOM', categories: [1000] }, 'Nintendo Switch 2', [1000])).toEqual({ ok: false, reason: 'title' }));
});

describe('indexerService.shouldAutoGrab wiring', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); });

  const release = { guid: 'g', title: 'Hades-RUNE', indexer: 'i', size: 1e9, seeders: 50, leechers: 0, downloadUrl: '', publishedAt: new Date(), categories: [4050], score: 500, matchConfidence: 'high', releaseType: 'full' } as any;

  function setup(platform: string, cats: number[]) {
    spies.push(spyOn(settingsService, 'getAutoGrabMinScore').mockResolvedValue(100));
    spies.push(spyOn(settingsService, 'getAutoGrabMinSeeders').mockResolvedValue(1));
    spies.push(spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue(cats));
    return { title: 'Hades', platform } as any;
  }

  test('Switch game rejects PC-category release', async () => {
    expect(await indexerService.shouldAutoGrab(release, setup('Nintendo Switch', [1000]))).toBe(false);
  });
  test('PC game accepts same release', async () => {
    expect(await indexerService.shouldAutoGrab(release, setup('PC', [4050]))).toBe(true);
  });
});
