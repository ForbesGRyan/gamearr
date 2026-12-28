import { describe, test, expect, spyOn, afterEach, beforeEach } from 'bun:test';
import { gameService } from '../../src/server/services/GameService';
import { libraryService } from '../../src/server/services/LibraryService';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import { gameStoreRepository } from '../../src/server/repositories/GameStoreRepository';
import { ConflictError } from '../../src/server/utils/errors';
import { platformSlug, platformKey, pickPreferredPlatform, pickPlatformForLibrary, bestLibraryPlatformMatch } from '../../src/shared/platform';

const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore();
});

describe('platformSlug', () => {
  test('PC spellings collapse to pc; Mac/Linux keep their own slug', () => {
    expect(platformSlug('PC')).toBe('pc');
    expect(platformSlug('PC (Microsoft Windows)')).toBe('pc');
    expect(platformSlug('Windows')).toBe('pc');
    expect(platformSlug('Mac')).toBe('mac');
    expect(platformSlug('Linux')).toBe('linux');
    expect(platformSlug('PC Engine')).toBe('pc-engine');
    expect(platformSlug('Wii U')).toBe('wii-u');
    expect(platformSlug('PlayStation 5')).toBe('playstation-5');
  });
});

describe('platformKey Windows spellings', () => {
  test('Microsoft Windows is pc; Windows Phone / Mixed Reality are not', () => {
    expect(platformKey('Microsoft Windows')).toBe('pc');
    expect(platformKey('Windows')).toBe('pc');
    expect(platformKey('Windows Phone')).not.toBe('pc');
    expect(platformKey('Windows Mixed Reality')).not.toBe('pc');
    expect(platformKey('PC Engine')).not.toBe('pc');
  });
});

describe('pickPreferredPlatform (shared)', () => {
  test('prefers Windows PC, not PC Engine / Windows Phone / Linux', () => {
    expect(pickPreferredPlatform(['PC Engine', 'Linux', 'PC (Microsoft Windows)'])).toBe('PC (Microsoft Windows)');
    expect(pickPreferredPlatform(['Windows Phone', 'Mac'])).toBe('Windows Phone');
    expect(pickPreferredPlatform(['Microsoft Windows', 'Linux'])).toBe('Microsoft Windows');
    expect(pickPreferredPlatform([])).toBeUndefined();
  });
});

describe('pickPlatformForLibrary / bestLibraryPlatformMatch (shared)', () => {
  const platforms = ['PC (Microsoft Windows)', 'PlayStation 3', 'Nintendo 3DS'];
  test('library match wins, including short names', () => {
    expect(pickPlatformForLibrary('PS3', platforms)).toBe('PlayStation 3');
    expect(pickPlatformForLibrary('Nintendo', platforms)).toBe('Nintendo 3DS');
  });
  test('falls back to PC first when nothing matches', () => {
    expect(pickPlatformForLibrary('Xbox One', platforms)).toBe('PC (Microsoft Windows)');
    expect(pickPlatformForLibrary(null, platforms)).toBe('PC (Microsoft Windows)');
    expect(bestLibraryPlatformMatch('Xbox One', platforms)).toBeUndefined();
  });
});

describe('resolveLibraryMatchPlatform', () => {
  const igdb = ['PlayStation 4', 'PC (Microsoft Windows)', 'Xbox One'];

  test('explicit single platform wins', async () => {
    expect(await gameService.resolveLibraryMatchPlatform(['Xbox One'], { libraryId: 1 })).toBe('Xbox One');
    expect(await gameService.resolveLibraryMatchPlatform([{ name: 'Wii U' }])).toBe('Wii U');
  });

  test('PC library picks the PC platform even when PS4 is listed first', async () => {
    spies.push(spyOn(libraryService, 'getLibrary').mockResolvedValue({ id: 1, platform: 'PC' } as any));
    expect(await gameService.resolveLibraryMatchPlatform(igdb, { libraryId: 1 })).toBe('PC (Microsoft Windows)');
  });

  test('console library picks the best matching platform', async () => {
    spies.push(spyOn(libraryService, 'getLibrary').mockResolvedValue({ id: 2, platform: 'Xbox One' } as any));
    expect(await gameService.resolveLibraryMatchPlatform(igdb, { libraryId: 2 })).toBe('Xbox One');
  });

  test('library found by folder path when no libraryId', async () => {
    spies.push(spyOn(libraryService, 'getLibraryForPath').mockResolvedValue({ id: 3, platform: 'PlayStation 4' } as any));
    expect(await gameService.resolveLibraryMatchPlatform(igdb, { folderPath: '/lib/ps4/Game' })).toBe('PlayStation 4');
  });

  test('no library platform match falls back to PC-first, then PC', async () => {
    spies.push(spyOn(libraryService, 'getLibrary').mockResolvedValue({ id: 4, platform: null } as any));
    expect(await gameService.resolveLibraryMatchPlatform(igdb, { libraryId: 4 })).toBe('PC (Microsoft Windows)');
    expect(await gameService.resolveLibraryMatchPlatform(undefined, {})).toBe('PC');
    expect(await gameService.resolveLibraryMatchPlatform(['Wii U', 'Mac'], {})).toBe('Wii U');
  });
});

describe('findByPlatformAndSlug', () => {
  let rows: any[] = [];
  beforeEach(() => {
    rows = [];
    spies.push(
      spyOn(gameRepository, 'findBySlug').mockImplementation(async () => rows as any),
      spyOn(gameStoreRepository, 'getStoreInfoForGame').mockResolvedValue([] as any),
    );
  });

  test('wii does not return the Wii U entry', async () => {
    rows = [{ id: 1, title: 'X', platform: 'Wii U' }];
    expect(await gameService.findByPlatformAndSlug('wii', 'x')).toBeUndefined();
    rows = [{ id: 1, title: 'X', platform: 'Wii U' }, { id: 2, title: 'X', platform: 'Wii' }];
    expect((await gameService.findByPlatformAndSlug('wii', 'x'))?.id).toBe(2);
    expect((await gameService.findByPlatformAndSlug('wii-u', 'x'))?.id).toBe(1);
  });

  test('legacy /game/pc/<slug> links still resolve for platforms containing pc or windows', async () => {
    rows = [{ id: 5, title: 'X', platform: 'PC Engine' }];
    expect((await gameService.findByPlatformAndSlug('pc', 'x'))?.id).toBe(5);
    rows = [{ id: 6, title: 'X', platform: 'Windows Phone' }];
    expect((await gameService.findByPlatformAndSlug('pc', 'x'))?.id).toBe(6);
    rows = [{ id: 7, title: 'X', platform: 'Wii U' }];
    expect(await gameService.findByPlatformAndSlug('pc', 'x')).toBeUndefined();
  });

  test('pc slug matches any Windows PC spelling but not Mac/Linux', async () => {
    rows = [{ id: 1, title: 'X', platform: 'Mac' }, { id: 2, title: 'X', platform: 'PC (Microsoft Windows)' }];
    expect((await gameService.findByPlatformAndSlug('pc', 'x'))?.id).toBe(2);
    expect((await gameService.findByPlatformAndSlug('mac', 'x'))?.id).toBe(1);
    rows = [{ id: 3, title: 'X', platform: 'PC' }];
    expect((await gameService.findByPlatformAndSlug('pc', 'x'))?.id).toBe(3);
    expect((await gameService.findByPlatformAndSlug('windows', 'x'))?.id).toBe(3);
    rows = [{ id: 4, title: 'X', platform: 'Linux' }];
    expect(await gameService.findByPlatformAndSlug('pc', 'x')).toBeUndefined();
  });
});

describe('createGame duplicate guard', () => {
  let existing: any[] = [];
  let createSpy: any;
  beforeEach(() => {
    existing = [];
    createSpy = spyOn(gameRepository, 'create').mockImplementation(async (g: any) => ({ ...g, id: 9 }) as any);
    spies.push(
      createSpy,
      spyOn(gameRepository, 'findAllByIgdbId').mockImplementation(async () => existing as any),
      spyOn(gameRepository, 'findAll').mockImplementation(async () => existing as any),
      spyOn(gameStoreRepository, 'getStoreInfoForGame').mockResolvedValue([] as any),
    );
  });

  const data = (platform: string): any => ({ igdbId: 100, title: 'Hades', platform, status: 'downloaded' });

  test('rejects another PC spelling', async () => {
    existing = [{ id: 1, igdbId: 100, platform: 'PC' }];
    await expect(gameService.createGame(data('PC (Microsoft Windows)'))).rejects.toBeInstanceOf(ConflictError);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test('allows a different platform', async () => {
    existing = [{ id: 1, igdbId: 100, platform: 'PC' }];
    const g = await gameService.createGame(data('Nintendo Switch'));
    expect(g.platform).toBe('Nintendo Switch');
  });

  test('createGameIfAbsent returns null on conflict and the game otherwise', async () => {
    existing = [{ id: 1, igdbId: 100, platform: 'PC' }];
    expect(await gameService.createGameIfAbsent(data('PC (Microsoft Windows)'))).toBeNull();
    existing = [];
    expect((await gameService.createGameIfAbsent(data('PC')))?.id).toBe(9);
  });

  test('getPcGames excludes console and PC Engine entries', async () => {
    existing = [
      { id: 1, igdbId: 1, platform: 'PC (Microsoft Windows)' },
      { id: 2, igdbId: 2, platform: 'Nintendo Switch' },
      { id: 3, igdbId: 3, platform: 'PC Engine' },
      { id: 4, igdbId: 4, platform: 'Linux' },
    ];
    const pc = await gameService.getPcGames();
    expect(pc.map(g => g.id)).toEqual([1, 4]);
  });
});
