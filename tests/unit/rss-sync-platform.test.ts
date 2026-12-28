import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { RssSync } from '../../src/server/jobs/RssSync';
import { prowlarrClient } from '../../src/server/integrations/prowlarr/ProwlarrClient';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import { indexerService } from '../../src/server/services/IndexerService';
import { downloadService } from '../../src/server/services/DownloadService';
import { settingsService } from '../../src/server/services/SettingsService';

const spies: Array<{ mockRestore: () => void }> = [];

function makeGame(id: number, title: string, platform: string): any {
  return { id, igdbId: id * 10, title, year: 2024, platform, status: 'wanted', monitored: true };
}

function makeRelease(guid: string, title: string, categories: number[]): any {
  return {
    guid,
    title,
    indexer: 'test',
    size: 5 * 1024 * 1024 * 1024,
    seeders: 50,
    leechers: 1,
    downloadUrl: 'http://x/' + guid,
    publishedAt: new Date(),
    categories,
  };
}

let grabSpy: ReturnType<typeof spyOn>;

function setup(releases: any[]) {
  const games = [makeGame(1, 'Hades II', 'PC (Microsoft Windows)'), makeGame(2, 'Zelda Tears', 'Nintendo Switch')];
  spies.push(
    spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
    spyOn(prowlarrClient, 'getRssReleases').mockResolvedValue(releases),
    spyOn(gameRepository, 'findMonitored').mockResolvedValue(games),
    spyOn(settingsService, 'getDryRun').mockResolvedValue(false),
    spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('none' as any),
    spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0),
    spyOn(settingsService, 'getProwlarrCategoriesForPlatforms').mockResolvedValue([1000, 4000]),
    spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockImplementation(async (p: string) =>
      p.startsWith('PC') ? [4000] : [1000],
    ),
    spyOn(indexerService, 'shouldAutoGrab').mockResolvedValue(true),
  );
  grabSpy = spyOn(downloadService, 'grabRelease').mockResolvedValue(undefined as any);
  spies.push(grabSpy);
}

beforeEach(() => {
  spies.length = 0;
});
afterEach(() => {
  for (const s of spies) s.mockRestore();
});

describe('RssSync platform category isolation', () => {
  test('untagged console [1000] release does not match or grab for a PC game', async () => {
    setup([makeRelease('g1', 'Hades II [NSP]', [1000])]);
    await (new RssSync() as any).sync();
    expect(grabSpy).not.toHaveBeenCalled();
  });

  test('PC-category release still matches the PC game', async () => {
    setup([makeRelease('g2', 'Hades II GOG', [4050])]);
    await (new RssSync() as any).sync();
    expect(grabSpy).toHaveBeenCalledTimes(1);
    expect(grabSpy.mock.calls[0][0]).toBe(1);
  });
});
