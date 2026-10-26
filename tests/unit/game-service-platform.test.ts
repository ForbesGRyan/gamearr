import { describe, test, expect, spyOn, afterEach, beforeEach } from 'bun:test';
import { gameService } from '../../src/server/services/GameService';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import { igdbClient } from '../../src/server/integrations/igdb/IGDBClient';
import { settingsService } from '../../src/server/services/SettingsService';

describe('GameService per-platform dedupe', () => {
  let existing: any[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    existing = [];
    spies.push(
      spyOn(gameRepository, 'findAllByIgdbId').mockImplementation(async () => existing as any),
      spyOn(gameRepository, 'findAll').mockImplementation(async () => existing as any),
      spyOn(gameRepository, 'create').mockImplementation(async (g: any) => ({ ...g, id: 1 }) as any),
      spyOn(igdbClient, 'getGame').mockImplementation(async () => ({
        igdbId: 100,
        title: 'Hades',
        platforms: ['PC (Microsoft Windows)', 'Nintendo Switch'],
      }) as any),
      spyOn(settingsService, 'getSetting').mockImplementation(async () => null as any),
    );
  });

  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('allows second platform', async () => {
    existing = [{ igdbId: 100, platform: 'PC (Microsoft Windows)' }];
    const g = await gameService.addGameFromIGDB(100, false, null, undefined, 'downloaded', 'Nintendo Switch');
    expect(g.platform).toBe('Nintendo Switch');
  });

  test('conflicts on same platform', async () => {
    existing = [{ igdbId: 100, platform: 'PC (Microsoft Windows)' }];
    await expect(
      gameService.addGameFromIGDB(100, false, null, undefined, 'downloaded', 'PC (Microsoft Windows)')
    ).rejects.toThrow(/already exists in library for PC/);
  });

  test('conflicts across PC spellings', async () => {
    existing = [{ igdbId: 100, platform: 'PC' }];
    await expect(
      gameService.addGameFromIGDB(100, false, null, undefined, 'downloaded', 'PC (Microsoft Windows)')
    ).rejects.toThrow(/already exists in library for PC/);
  });

  test('getLibraryPlatformsByIgdbId groups', async () => {
    existing = [
      { igdbId: 100, platform: 'PC (Microsoft Windows)' },
      { igdbId: 100, platform: 'Nintendo Switch' },
    ];
    const map = await gameService.getLibraryPlatformsByIgdbId();
    expect(map.get(100)).toEqual(['PC (Microsoft Windows)', 'Nintendo Switch']);
  });
});

describe('GameService edit/rematch dedupe', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  let others: any[] = [];
  let updateSpy: any;

  beforeEach(() => {
    others = [];
    updateSpy = spyOn(gameRepository, 'update').mockImplementation(async (id: number, u: any) => ({ id, ...u }) as any);
    spies.push(
      updateSpy,
      spyOn(gameRepository, 'findById').mockImplementation(
        async (id: number) => ({ id, igdbId: 100, title: 'Hades', platform: 'PC', coverUrl: null }) as any
      ),
      spyOn(gameRepository, 'findAllByIgdbId').mockImplementation(async () => others as any),
    );
  });

  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('updateGame rejects a platform already tracked', async () => {
    others = [{ id: 1, igdbId: 100, platform: 'PC' }, { id: 2, igdbId: 100, platform: 'Nintendo Switch' }];
    await expect(gameService.updateGame(1, { platform: 'Nintendo Switch' })).rejects.toThrow(
      /already exists in library for Switch/
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test('updateGame rejects PC spelling clash', async () => {
    others = [{ id: 1, igdbId: 100, platform: 'Nintendo Switch' }, { id: 2, igdbId: 100, platform: 'PC' }];
    await expect(gameService.updateGame(1, { platform: 'PC (Microsoft Windows)' })).rejects.toThrow(
      /already exists in library for PC/
    );
  });

  test('updateGame allows editing a row to its own PC spelling', async () => {
    others = [{ id: 1, igdbId: 100, platform: 'PC' }];
    await gameService.updateGame(1, { platform: 'PC (Microsoft Windows)' });
    expect(updateSpy).toHaveBeenCalled();
  });

  test('rematchGame rejects an igdbId already tracked on this platform', async () => {
    others = [{ id: 7, igdbId: 200, platform: 'PC' }];
    const igdb = spyOn(igdbClient, 'getGame').mockImplementation(async () => ({ igdbId: 200, title: 'Other' }) as any);
    spies.push(igdb);
    await expect(gameService.rematchGame(1, 200)).rejects.toThrow(/already exists in library for PC/);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
