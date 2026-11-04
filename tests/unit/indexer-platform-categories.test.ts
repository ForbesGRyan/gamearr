import { describe, expect, test, beforeEach, afterEach, spyOn } from 'bun:test';
import { prowlarrClient } from '../../src/server/integrations/prowlarr/ProwlarrClient';
import { settingsService } from '../../src/server/services/SettingsService';
import { indexerService } from '../../src/server/services/IndexerService';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import type { Game } from '../../src/server/db/schema';

// Uses spyOn on the real singletons (restored in afterEach) instead of
// mock.module, which is process-global and would leak into other test files.
describe('IndexerService platform-aware categories', () => {
  let captured: { categories?: number[] } | undefined;
  const spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    captured = undefined;
    spies.push(
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(prowlarrClient, 'searchReleases').mockImplementation((async (params: any) => {
        captured = params;
        return [];
      }) as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockImplementation(
        (async (p: string) => (p === 'Nintendo Switch' ? [1000] : [4050])) as any,
      ),
      spyOn(settingsService, 'getProwlarrCategories').mockResolvedValue([4050]),
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('show' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
    );
  });

  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  const makeGame = (platform: string): Game =>
    ({
      id: 1,
      igdbId: 1,
      title: 'Hades',
      year: 2020,
      platform,
      monitored: true,
      status: 'wanted',
    }) as unknown as Game;

  test('searchForGame uses game platform categories', async () => {
    await indexerService.searchForGame(makeGame('Nintendo Switch'));
    expect(captured?.categories).toEqual([1000]);
  });

  test('manualSearch defaults to global', async () => {
    await indexerService.manualSearch('hades');
    expect(captured?.categories).toEqual([4050]);
  });

  test('manualSearch uses given platform', async () => {
    await indexerService.manualSearch('hades', 'Nintendo Switch');
    expect(captured?.categories).toEqual([1000]);
  });

  test('searchMonitoredPlatforms uses the union of monitored platforms', async () => {
    spies.push(
      spyOn(gameRepository, 'findMonitored').mockResolvedValue([
        makeGame('PC'),
        makeGame('Nintendo Switch'),
      ]),
    );
    await indexerService.searchMonitoredPlatforms('hades');
    expect(captured?.categories).toEqual([1000, 4050]);
  });

  test('searchMonitoredPlatforms resolves each platform once', async () => {
    spies.push(
      spyOn(gameRepository, 'findMonitored').mockResolvedValue([
        makeGame('PC'),
        makeGame('PC'),
        makeGame('Nintendo Switch'),
        makeGame('Nintendo Switch'),
      ]),
    );
    const resolve = spyOn(settingsService, 'getProwlarrCategoriesForPlatforms');
    spies.push(resolve);
    await indexerService.searchMonitoredPlatforms('hades');
    expect(resolve).toHaveBeenCalledWith(['PC', 'Nintendo Switch']);
  });
});
