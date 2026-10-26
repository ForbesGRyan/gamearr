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
