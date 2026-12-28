import { describe, test, expect, afterEach, spyOn } from 'bun:test';
import { RssSync } from '../../src/server/jobs/RssSync';
import { prowlarrClient } from '../../src/server/integrations/prowlarr/ProwlarrClient';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import { indexerService } from '../../src/server/services/IndexerService';
import { downloadService } from '../../src/server/services/DownloadService';
import { settingsService } from '../../src/server/services/SettingsService';

const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore();
});

function makeRelease(guid: string, categories: number[]): any {
  return {
    guid,
    title: 'Hades II GOG',
    indexer: 'test',
    size: 5 * 1024 * 1024 * 1024,
    seeders: 50,
    leechers: 1,
    downloadUrl: 'http://x/' + guid,
    publishedAt: new Date(),
    categories,
  };
}

async function run(pcCats: number[], relCats: number[]): Promise<number> {
  const games: any[] = [
    { id: 1, igdbId: 10, title: 'Hades II', year: 2024, platform: 'PC (Microsoft Windows)', status: 'wanted', monitored: true },
  ];
  const perPlatform = spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue(pcCats);
  const grab = spyOn(downloadService, 'grabRelease').mockResolvedValue(undefined as any);
  spies.push(
    perPlatform,
    grab,
    spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
    spyOn(prowlarrClient, 'getRssReleases').mockResolvedValue([makeRelease('g' + relCats.join('-'), relCats)]),
    spyOn(gameRepository, 'findMonitored').mockResolvedValue(games),
    spyOn(settingsService, 'getDryRun').mockResolvedValue(false),
    spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('none' as any),
    spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0),
    spyOn(indexerService, 'shouldAutoGrab').mockResolvedValue(true),
  );
  await (new RssSync() as any).sync();
  return grab.mock.calls.length;
}

describe('RssSync PC category leniency', () => {
  test('PC game with [4050] matches a generic [4000] release', async () => {
    expect(await run([4050], [4000])).toBe(1);
  });
  test('PC game with [4050] matches an indexer custom id [100010]', async () => {
    expect(await run([4050], [100010])).toBe(1);
  });
  test('PC game with [4050] matches [4050]', async () => {
    expect(await run([4050], [4050])).toBe(1);
  });
  test('PC game with an empty list matches [4050]', async () => {
    expect(await run([], [4050])).toBe(1);
  });
  test('PC game does not match an untagged console [1000] release', async () => {
    expect(await run([], [1000])).toBe(0);
  });
  test('console id with an indexer custom id [1000, 100030] does not match a PC game', async () => {
    expect(await run([4050], [1000, 100030])).toBe(0);
  });
  test('PC id with a custom id [4050, 100030] matches', async () => {
    expect(await run([4050], [4050, 100030])).toBe(1);
  });
  test('custom-id-only release [100030] matches', async () => {
    expect(await run([4050], [100030])).toBe(1);
  });
  test('empty PC list makes the feed fetch unfiltered even with console games wanted', async () => {
    const games: any[] = [
      { id: 1, igdbId: 10, title: 'A', year: 2024, platform: 'PC', status: 'wanted', monitored: true },
      { id: 2, igdbId: 20, title: 'B', year: 2024, platform: 'Nintendo Switch', status: 'wanted', monitored: true },
    ];
    const perPlatform = spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockImplementation(
      async (p: string) => (p === 'PC' ? [] : [1000]),
    );
    const feed = spyOn(prowlarrClient, 'getRssReleases').mockResolvedValue([]);
    spies.push(
      perPlatform,
      feed,
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findMonitored').mockResolvedValue(games),
      spyOn(settingsService, 'getDryRun').mockResolvedValue(false),
    );
    await (new RssSync() as any).sync();
    expect(feed.mock.calls[0][0].categories).toEqual([]);
  });
  test('categories resolve once per distinct platform key', async () => {
    const games: any[] = [
      { id: 1, igdbId: 10, title: 'A', year: 2024, platform: 'PC', status: 'wanted', monitored: true },
      { id: 2, igdbId: 20, title: 'B', year: 2024, platform: 'PC (Microsoft Windows)', status: 'wanted', monitored: true },
    ];
    const perPlatform = spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]);
    const feed = spyOn(prowlarrClient, 'getRssReleases').mockResolvedValue([]);
    spies.push(
      perPlatform,
      feed,
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findMonitored').mockResolvedValue(games),
      spyOn(settingsService, 'getDryRun').mockResolvedValue(false),
    );
    await (new RssSync() as any).sync();
    expect(perPlatform).toHaveBeenCalledTimes(1);
    expect(feed.mock.calls[0][0].categories).toEqual([4050]);
  });
});
