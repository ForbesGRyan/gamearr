import { describe, expect, test, afterEach, spyOn } from 'bun:test';
import { updateService } from '../../src/server/services/UpdateService';
import { indexerService } from '../../src/server/services/IndexerService';
import { gameRepository } from '../../src/server/repositories/GameRepository';
import { gameUpdateRepository } from '../../src/server/repositories/GameUpdateRepository';

describe('UpdateService ignores other games in the series', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('Hitman 3 is not recorded as an update of Hitman GOTY', async () => {
    const created: unknown[][] = [];
    const release = (title: string, matchConfidence: 'high' | 'medium' | 'low') => ({
      guid: title, title, indexer: 'T', size: 1024 ** 3, seeders: 50, downloadUrl: `magnet:?${title}`,
      publishedAt: new Date(), score: 150, matchConfidence, releaseType: 'full',
    });
    spies.push(
      spyOn(gameRepository, 'findById').mockResolvedValue({
        id: 7, igdbId: 1, title: 'Hitman: Game of the Year Edition', status: 'downloaded', platform: 'PC',
        installedVersion: 'v1.0',
      } as any),
      spyOn(gameRepository, 'update').mockResolvedValue({} as any),
      spyOn(indexerService, 'searchForGame').mockResolvedValue([
        release('Hitman.3.v3.170.1-GOG', 'high'),
        release('Hitman.GOTY.v2.0-GOG', 'high'),
      ] as any),
      spyOn(gameUpdateRepository, 'findByGameId').mockResolvedValue([]),
      spyOn(gameUpdateRepository, 'createMany').mockImplementation((async (rows: unknown[]) => {
        created.push(rows);
        return [];
      }) as any),
    );

    await updateService.checkGameForUpdates(7);
    const titles = (created[0] ?? []).map((r: any) => r.title);
    expect(titles).not.toContain('Hitman.3.v3.170.1-GOG');
  });

  const setup = (gameTitle: string, releases: Array<{ title: string; score: number; matchConfidence: string }>) => {
    const created: any[] = [];
    spies.push(
      spyOn(gameRepository, 'findById').mockResolvedValue({
        id: 8, igdbId: 1, title: gameTitle, status: 'downloaded', platform: 'PC', installedVersion: 'v1.0',
      } as any),
      spyOn(gameRepository, 'update').mockResolvedValue({} as any),
      spyOn(indexerService, 'searchForGame').mockResolvedValue(
        releases.map((r) => ({ guid: r.title, indexer: 'T', size: 1024 ** 3, seeders: 15, downloadUrl: `magnet:?${r.title}`, publishedAt: new Date(), releaseType: 'update', ...r })) as any,
      ),
      spyOn(gameUpdateRepository, 'findByGameId').mockResolvedValue([]),
      spyOn(gameUpdateRepository, 'createMany').mockImplementation((async (rows: any[]) => {
        created.push(...rows);
        return [];
      }) as any),
    );
    return created;
  };

  test('a low-confidence update release is still recorded', async () => {
    const created = setup("Sid Meier's Civilization VI: Digital Deluxe Edition", [
      { title: 'Sid.Meiers.Civilization.VI.Update.v1.2-CODEX', score: 60, matchConfidence: 'low' },
    ]);
    await updateService.checkGameForUpdates(8);
    expect(created.map((r) => r.title)).toEqual(['Sid.Meiers.Civilization.VI.Update.v1.2-CODEX']);
    expect(created[0].updateType).toBe('version');
  });

  test("the game's own edition release is not DLC of itself", async () => {
    const created = setup("Sid Meier's Civilization VI: Digital Deluxe Edition", [
      { title: 'Sid.Meiers.Civilization.VI.Digital.Deluxe.Edition-CODEX', score: 160, matchConfidence: 'high' },
    ]);
    await updateService.checkGameForUpdates(8);
    expect(created.filter((r) => r.updateType === 'dlc')).toEqual([]);
  });

  test('a spin-off of the shortened title is not an update', async () => {
    const created = setup('Hitman: Game of the Year Edition', [
      { title: 'Hitman.Absolution.v1.0.447-GOG', score: 120, matchConfidence: 'medium' },
    ]);
    await updateService.checkGameForUpdates(8);
    expect(created).toEqual([]);
  });

  test('a GOTY release of an owned Game of the Year Edition is not DLC', async () => {
    const created = setup('Hitman: Game of the Year Edition', [
      { title: 'Hitman.GOTY.v2.0-GOG', score: 150, matchConfidence: 'high' },
    ]);
    await updateService.checkGameForUpdates(8);
    expect(created.map((r) => r.updateType)).toEqual(['version']);
  });

  test('DLC words in dot-separated names are detected', () => {
    expect(updateService.isDLC('Hades.Deluxe.Edition-GOG', 'Hades')).toBe(true);
    expect(updateService.isDLC('Hades.Deluxe.Edition-GOG', 'Hades: Deluxe Edition')).toBe(false);
  });

  test('a versioned edition release is a version update, not DLC', () => {
    expect(updateService.isDLC('Hitman.Deluxe.Edition.v2.1-CODEX', 'Hitman')).toBe(false);
    expect(updateService.isDLC('Hitman.DLC.Pack.v2.1-CODEX', 'Hitman')).toBe(true);
  });

  test('an expansion of the full title is still recorded as DLC', async () => {
    const created = setup("Sid Meier's Civilization VI", [
      { title: 'Sid Meiers Civilization VI - Gathering Storm', score: 120, matchConfidence: 'medium' },
    ]);
    await updateService.checkGameForUpdates(8);
    expect(created.map((r) => r.updateType)).toEqual(['dlc']);
  });

  test('another game that starts with the title is not an update', async () => {
    const created = setup('DOOM', [{ title: 'DOOM.Eternal.v1.0-CODEX', score: 120, matchConfidence: 'medium' }]);
    await updateService.checkGameForUpdates(8);
    expect(created).toEqual([]);
  });

  test("another game's Deluxe Edition is not DLC of the owned game", async () => {
    const created = setup('DOOM', [{ title: 'DOOM.Eternal.Deluxe.Edition-GOG', score: 120, matchConfidence: 'medium' }]);
    await updateService.checkGameForUpdates(8);
    expect(created).toEqual([]);
  });
});
