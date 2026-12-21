import { describe, expect, test, beforeEach, afterEach, spyOn } from 'bun:test';
import { prowlarrClient } from '../../src/server/integrations/prowlarr/ProwlarrClient';
import { settingsService } from '../../src/server/services/SettingsService';
import { semanticSearchService } from '../../src/server/services/SemanticSearchService';
import { indexerService } from '../../src/server/services/IndexerService';
import { stripEditionSuffix } from '../../src/server/utils/searchQuery';
import { matchTitle, normalizeTitleForMatch } from '../../src/server/utils/titleMatch';
import { RssSync } from '../../src/server/jobs/RssSync';
import type { Game } from '../../src/server/db/schema';

describe('stripEditionSuffix', () => {
  test.each([
    ["Sid Meier's Civilization VI: Digital Deluxe Edition", "Sid Meier's Civilization VI"],
    ['Fallout 4: Game of the Year Edition', 'Fallout 4'],
    ['Fallout 4 Game of the Year Edition', 'Fallout 4'],
    ['The Witcher 3: Wild Hunt - Complete Edition', 'The Witcher 3: Wild Hunt'],
    ['The Witcher 3: Wild Hunt – Game of the Year Edition', 'The Witcher 3: Wild Hunt'],
    ["Deus Ex: Human Revolution - Director's Cut", 'Deus Ex: Human Revolution'],
    ['Borderlands 2 GOTY', 'Borderlands 2'],
    ['Batman: Arkham City (GOTY Edition)', 'Batman: Arkham City'],
    ['Divinity: Original Sin 2 - Definitive Edition', 'Divinity: Original Sin 2'],
    ['The Elder Scrolls V: Skyrim Special Edition', 'The Elder Scrolls V: Skyrim'],
    ['Red Dead Redemption 2: Ultimate Edition', 'Red Dead Redemption 2'],
    ['Grand Theft Auto: The Trilogy – The Definitive Edition', 'Grand Theft Auto: The Trilogy'],
    ["Assassin's Creed IV Black Flag - The Gold Edition", "Assassin's Creed IV Black Flag"],
  ])('%s -> %s', (input, expected) => {
    expect(stripEditionSuffix(input)).toBe(expected);
  });

  test.each([
    'Hades',
    'Dark Souls Remastered',
    'Halo: The Master Chief Collection',
    'Mass Effect Legendary Edition Remastered Trilogy Thing',
    'Spider-Man: Miles Morales',
    'Half-Life 2',
    'Edition',
    'Gold Rush: The Game',
    'Complete Darkness',
  ])('leaves %s unchanged', (title) => {
    expect(stripEditionSuffix(title)).toBe(title);
  });
});

describe('IndexerService edition-suffixed games', () => {
  let captured: { query?: string } | undefined;
  let releases: any[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    captured = undefined;
    releases = [];
    spies.push(
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(prowlarrClient, 'searchReleases').mockImplementation((async (params: any) => {
        captured = params;
        return releases;
      }) as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
      spyOn(semanticSearchService, 'scoreReleaseSimilarity').mockResolvedValue(0.9),
    );
  });

  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  const makeGame = (title: string): Game =>
    ({
      id: 1,
      igdbId: 1,
      title,
      year: 2016,
      platform: 'PC',
      monitored: true,
      status: 'wanted',
    }) as unknown as Game;

  const makeRelease = (title: string) => ({
    guid: title,
    title,
    indexer: 'Test',
    size: 20 * 1024 * 1024 * 1024,
    seeders: 50,
    downloadUrl: 'magnet:?xt=test',
    publishedAt: new Date(),
  });

  test('query drops the edition suffix', async () => {
    await indexerService.searchForGame(makeGame("Sid Meier's Civilization VI: Digital Deluxe Edition"));
    expect(captured?.query).toBe('Sid Meiers Civilization 6');
  });

  test('releases without the edition suffix still score as confident matches', async () => {
    releases = [makeRelease('Sid.Meiers.Civilization.VI-CODEX')];
    const results = await indexerService.searchForGame(
      makeGame("Sid Meier's Civilization VI: Digital Deluxe Edition"),
    );
    expect(results).toHaveLength(1);
    expect(results[0].matchConfidence).toBe('high');
  });

  test('a sequel does not count as a full-title match', async () => {
    releases = [makeRelease('Sid.Meiers.Civilization.VI-CODEX')];
    const results = await indexerService.searchForGame(makeGame("Sid Meier's Civilization V"));
    const civ6 = results.find((r) => r.title.includes('VI'));
    // Partial word match only (+25), never the +50 full-title bonus
    expect(civ6?.score ?? 0).toBeLessThan(
      (await indexerService.searchForGame(makeGame("Sid Meier's Civilization VI")))[0].score,
    );
  });
});

describe('normalizeTitleForMatch', () => {
  test('keeps non-Latin letters and folds accents', () => {
    expect(normalizeTitleForMatch('Pokémon Legends: Arceus')).toBe('pokemon legends arceus');
    expect(normalizeTitleForMatch('Сталкер 2')).toBe('сталкер 2');
    expect(normalizeTitleForMatch('ゼルダの伝説')).not.toBe('');
  });
});

describe('matchTitle', () => {
  test('a different numeral in the series is never a match', () => {
    expect(matchTitle('Fallout.4-CODEX', 'Fallout 3')).toEqual({ kind: 'sequel' });
    expect(matchTitle('Sid.Meiers.Civilization.VI-CODEX', "Sid Meier's Civilization V")).toEqual({ kind: 'sequel' });
  });

  test('roman and arabic numerals are equal', () => {
    expect(matchTitle('Sid Meiers Civilization 6 Repack', "Sid Meier's Civilization VI").kind).toBe('full');
  });

  test('base title is whole-word: Civ VII is not Civ VI', () => {
    const m = matchTitle('Sid.Meiers.Civilization.VII-RUNE', "Sid Meier's Civilization VI: Digital Deluxe Edition");
    expect(m.kind).toBe('sequel');
  });

  test('full title beats base title', () => {
    const game = 'The Elder Scrolls V: Skyrim Special Edition';
    expect(matchTitle('The.Elder.Scrolls.V.Skyrim.Special.Edition-CODEX', game).kind).toBe('full');
    // The 2011 Legendary Edition is another product than the wanted Special Edition
    expect(matchTitle('The.Elder.Scrolls.V.Skyrim.Legendary.Edition', game).kind).toBe('other');
  });

  test('non-Latin titles can match', () => {
    expect(matchTitle('Сталкер 2 [Repack]', 'Сталкер 2').kind).toBe('full');
  });
});

describe('RssSync title scoring', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    spies.push(
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  const game = (title: string) =>
    ({ id: 1, igdbId: 1, title, year: 2016, platform: 'PC', monitored: true, status: 'wanted' }) as unknown as Game;
  const release = (title: string) => ({
    guid: title,
    title,
    indexer: 'Test',
    size: 20 * 1024 * 1024 * 1024,
    seeders: 50,
    downloadUrl: 'magnet:?xt=test',
    publishedAt: new Date(),
  });
  const score = (r: string, g: string) => (new RssSync() as any).scoreReleaseForGame(release(r), game(g));

  test('next sequel of an edition-suffixed game is a low-confidence mismatch', async () => {
    const s = await score('Sid.Meiers.Civilization.VII-RUNE', "Sid Meier's Civilization VI: Digital Deluxe Edition");
    expect(s.matchConfidence).toBe('low');
  });

  test('a different numbered game is a low-confidence mismatch', async () => {
    const s = await score('Fallout.4-CODEX', 'Fallout 3');
    expect(s.matchConfidence).toBe('low');
  });

  test('release without the edition suffix still matches', async () => {
    // findBestMatch accepts any match that is not low confidence
    const s = await score('Sid.Meiers.Civilization.VI-CODEX', "Sid Meier's Civilization VI: Digital Deluxe Edition");
    expect(s.matchConfidence).not.toBe('low');
    expect(s.score).toBeGreaterThanOrEqual(130);
  });
});

describe('IndexerService title scoring', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  let releases: any[] = [];
  beforeEach(() => {
    spies.push(
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(prowlarrClient, 'searchReleases').mockImplementation((async () => releases) as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
      spyOn(semanticSearchService, 'scoreReleaseSimilarity').mockResolvedValue(0),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  const game = (title: string) =>
    ({ id: 1, igdbId: 1, title, year: 2016, platform: 'PC', monitored: true, status: 'wanted' }) as unknown as Game;
  const release = (title: string) => ({
    guid: title,
    title,
    indexer: 'Test',
    size: 20 * 1024 * 1024 * 1024,
    seeders: 50,
    downloadUrl: 'magnet:?xt=test',
    publishedAt: new Date(),
  });

  test('a different numbered game is filtered or ranked low', async () => {
    releases = [release('Fallout.4-CODEX')];
    const results = await indexerService.searchForGame(game('Fallout 3'));
    expect(results.every((r) => r.matchConfidence === 'low')).toBe(true);
  });

  test('the edition release outranks the original game', async () => {
    releases = [
      release('The.Elder.Scrolls.V.Skyrim.Legendary.Edition'),
      release('The.Elder.Scrolls.V.Skyrim.Special.Edition-CODEX'),
    ];
    const results = await indexerService.searchForGame(game('The Elder Scrolls V: Skyrim Special Edition'));
    expect(results[0].title).toContain('Special');
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });
});

describe('matchTitle: series numerals', () => {
  test('a numeral right after a shortened title is another game', () => {
    expect(matchTitle('Hitman.3-GOG', 'Hitman: Game of the Year Edition')).toEqual({ kind: 'sequel' });
    expect(matchTitle('Mass.Effect.2-GOG', 'Mass Effect Legendary Edition')).toEqual({ kind: 'sequel' });
    expect(matchTitle('Fallout.4-CODEX', 'Fallout')).toEqual({ kind: 'sequel' });
  });

  test('a year or version after the title is not another game', () => {
    expect(matchTitle('Hitman.2016-GOG', 'Hitman: Game of the Year Edition').kind).toBe('base');
    expect(matchTitle('Hades.1.0.2-GOG', 'Hades').kind).toBe('full');
    expect(matchTitle('Hades.v1.38-GOG', 'Hades').kind).toBe('full');
  });

  test('version digits do not stand in for the series number', () => {
    expect(matchTitle('Fallout.4.v1.3-GOG', 'Fallout 3')).toEqual({ kind: 'sequel' });
    expect(matchTitle('Fallout.4.Build.3-GOG', 'Fallout 3')).toEqual({ kind: 'sequel' });
  });

  test('thousands separators and K shorthand', () => {
    const game = 'Warhammer 40,000: Space Marine 2';
    expect(matchTitle('Warhammer.40000.Space.Marine.2-RUNE', game).kind).toBe('full');
    expect(matchTitle('Warhammer 40K Space Marine 2 Repack', game).kind).toBe('full');
    expect(matchTitle('Warhammer.40.000.Space.Marine.2-RUNE', game).kind).toBe('full');
  });
});

describe('RssSync: shortened-title matches are not confident', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    spies.push(
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('original game for a wanted edition ranks below the edition', async () => {
    const rss = new RssSync() as any;
    const game = { id: 1, igdbId: 1, title: 'The Elder Scrolls V: Skyrim Special Edition', year: 2016, platform: 'PC' } as unknown as Game;
    const rel = (title: string) => ({ guid: title, title, indexer: 'T', size: 10 * 1024 ** 3, seeders: 50, downloadUrl: 'magnet:?', publishedAt: new Date() });
    const le = await rss.scoreReleaseForGame(rel('The.Elder.Scrolls.V.Skyrim.Legendary.Edition'), game);
    const se = await rss.scoreReleaseForGame(rel('The.Elder.Scrolls.V.Skyrim.Special.Edition'), game);
    expect(se.score).toBeGreaterThan(le.score);
  });
});

describe('IndexerService: similarity never rescues another game in the series', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    spies.push(
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(prowlarrClient, 'searchReleases').mockResolvedValue([
        { guid: 'h3', title: 'Hitman.3-GOG', indexer: 'T', size: 60 * 1024 ** 3, seeders: 50, downloadUrl: 'magnet:?', publishedAt: new Date(), quality: 'GOG' },
      ] as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
      spyOn(semanticSearchService, 'scoreReleaseSimilarity').mockResolvedValue(0.95),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('Hitman 3 stays low confidence for Hitman GOTY', async () => {
    const game = { id: 1, igdbId: 1, title: 'Hitman: Game of the Year Edition', year: 2016, platform: 'PC' } as unknown as Game;
    const results = await indexerService.searchForGame(game);
    expect(results.every((r) => r.matchConfidence === 'low')).toBe(true);
  });
});

describe('matchTitle: what follows the title', () => {
  test.each([
    ['Hitman.Absolution-GOG', 'Hitman: Game of the Year Edition', { kind: 'extra', of: 'base' }],
    ['Minecraft.Dungeons-CODEX', 'Minecraft: Java Edition', { kind: 'extra', of: 'base' }],
    ['The.Elder.Scrolls.V.Skyrim.VR-CODEX', 'The Elder Scrolls V: Skyrim Special Edition', { kind: 'extra', of: 'base' }],
    ['Hades.v1.38-I_KnoW', 'Hades', { kind: 'full' }],
    ['Stardew.Valley.1.6-GOG', 'Stardew Valley', { kind: 'full' }],
    ['Stardew Valley 1.6.15 [FitGirl Repack]', 'Stardew Valley', { kind: 'full' }],
    ["Marvel's.Spider-Man", "Marvel's Spider-Man", { kind: 'full' }],
    ['Hades.MULTi9.REPACK-KaOs', 'Hades', { kind: 'full' }],
    ['Hades.4K-RUNE', 'Hades', { kind: 'full' }],
    ['Sid.Meiers.Civilization.VI.Update.v1.2-CODEX', "Sid Meier's Civilization VI: Digital Deluxe Edition", { kind: 'base', remaster: false }],
    ['Sid.Meiers.Civilization.VI.Rise.and.Fall-CODEX', "Sid Meier's Civilization VI", { kind: 'extra', of: 'full' }],
    ['Hades.II-RUNE', 'Hades', { kind: 'sequel' }],
  ])('%s for %s', (release, game, expected) => {
    expect(matchTitle(release, game)).toEqual(expected as any);
  });
});

describe('shouldAutoGrab', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    spies.push(
      spyOn(settingsService, 'getAutoGrabMinScore').mockResolvedValue(100 as any),
      spyOn(settingsService, 'getAutoGrabMinSeeders').mockResolvedValue(5 as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });
  const game = { id: 1, title: 'Hitman: Game of the Year Edition', platform: 'PC' } as unknown as Game;
  const scored = (title: string, matchConfidence: 'high' | 'medium' | 'low') =>
    ({ guid: title, title, indexer: 'T', size: 1, seeders: 50, downloadUrl: 'x', publishedAt: new Date(), score: 200, matchConfidence, releaseType: 'full', categories: [4050] }) as any;

  test('refuses another game in the series even with a high score', async () => {
    expect(await indexerService.shouldAutoGrab(scored('Hitman.3-GOG', 'high'), game)).toBe(false);
    expect(await indexerService.shouldAutoGrab(scored('Hitman.Absolution-GOG', 'high'), game)).toBe(false);
  });

  test('low confidence from the score alone does not override the min score', async () => {
    // The min score setting decides on score; the title here is the game itself
    expect(await indexerService.shouldAutoGrab(scored('Hitman.GOTY-GOG', 'low'), game)).toBe(true);
  });

  test('refuses the original for a remake even when confidence was raised', async () => {
    const remake = { id: 2, title: 'Final Fantasy VII Remake Intergrade', year: 2021, platform: 'PC' } as unknown as Game;
    expect(await indexerService.shouldAutoGrab(scored('Final.Fantasy.VII-GOG', 'high'), remake)).toBe(false);
  });

  test('accepts a confident match of the game', async () => {
    expect(await indexerService.shouldAutoGrab(scored('Hitman.Game.of.the.Year.Edition-GOG', 'high'), game)).toBe(true);
  });
});

describe('matchTitle: round 4', () => {
  test.each([
    ['Elden Ring – v1.02.3 + 5 DLCs [FitGirl Repack]', 'Elden Ring', { kind: 'full' }],
    ['Cyberpunk.2077.2.1-GOG', 'Cyberpunk 2077', { kind: 'full' }],
    ['Baldurs.Gate.3.4.1.1-GOG', "Baldur's Gate 3", { kind: 'full' }],
    ['Hitman.3.170-GOG', 'Hitman 3', { kind: 'full' }],
    ['Hitman.3.170-GOG', 'Hitman', { kind: 'sequel' }],
    ['Hitman PC GOG', 'Hitman: Game of the Year Edition', { kind: 'base', remaster: false }],
    ['Hitman.READ.NFO-RUNE', 'Hitman: Game of the Year Edition', { kind: 'base', remaster: false }],
    ['Mass.Effect-GOG', 'Mass Effect Legendary Edition', { kind: 'base', remaster: true }],
    ['The.Elder.Scrolls.V.Skyrim.Legendary.Edition', 'The Elder Scrolls V: Skyrim Special Edition', { kind: 'other' }],
  ])('%s for %s', (release, game, expected) => {
    expect(matchTitle(release, game)).toEqual(expected as any);
  });

  test('stopwords do not lift a different subtitle above the threshold', () => {
    const m = matchTitle('A.Plague.Tale.Requiem-RUNE', 'A Plague Tale: Innocence');
    expect(m.kind === 'partial' && m.ratio).toBeLessThan(0.75);
  });
});

describe('shouldAutoGrab: remaster originals', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    spies.push(
      spyOn(settingsService, 'getAutoGrabMinScore').mockResolvedValue(100 as any),
      spyOn(settingsService, 'getAutoGrabMinSeeders').mockResolvedValue(5 as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('the 2007 game is not grabbed for Mass Effect Legendary Edition', async () => {
    const game = { id: 1, title: 'Mass Effect Legendary Edition', platform: 'PC' } as unknown as Game;
    const release = { guid: 'm', title: 'Mass.Effect-GOG', indexer: 'T', size: 1, seeders: 50, downloadUrl: 'x', publishedAt: new Date(), score: 190, matchConfidence: 'medium', releaseType: 'full', categories: [4050] } as any;
    expect(await indexerService.shouldAutoGrab(release, game)).toBe(false);
  });
});

describe('matchTitle: round 5', () => {
  test.each([
    ['Skyrim.Special.Edition-CODEX', 'The Elder Scrolls V: Skyrim Special Edition', undefined, { kind: 'full' }],
    ['Mass Effect - Andromeda [FitGirl Repack]', 'Mass Effect', undefined, { kind: 'extra', of: 'full' }],
    ['Fallout - 4', 'Fallout', undefined, { kind: 'sequel' }],
    ['Hitman-Absolution', 'Hitman: Game of the Year Edition', undefined, { kind: 'extra', of: 'base' }],
    ['Hades-RAZOR1911', 'Hades', undefined, { kind: 'full' }],
    ['Hades-DOGE', 'Hades', undefined, { kind: 'full' }],
    ['Borderlands.Pre.Sequel-RELOADED', 'Borderlands', undefined, { kind: 'extra', of: 'full' }],
    ['Hitman Gold Rush', 'Hitman', undefined, { kind: 'extra', of: 'full' }],
    ['Hitman.Free.Trial', 'Hitman', undefined, { kind: 'extra', of: 'full' }],
    ['Hitman.Game.of.the.Year.Edition-GOG', 'Hitman', undefined, { kind: 'full' }],
    ['Doom.1993-GOG', 'Doom', 2016, { kind: 'sequel' }],
    ['Persona.5.Royal.2022-RUNE', 'Persona 5 Royal', 2019, { kind: 'full' }],
    ['Hitman.2016-GOG', 'Hitman', 2016, { kind: 'full' }],
    ['Death Stranding', 'Death Stranding Director’s Cut', undefined, { kind: 'base', remaster: true }],
    ['Death Stranding', "Death Stranding Director's Cut", undefined, { kind: 'base', remaster: true }],
    ['Elden.Ring.incl.5.DLCs-RUNE', 'Elden Ring', undefined, { kind: 'full' }],
  ])('%s for %s (%s)', (release, game, year, expected) => {
    expect(matchTitle(release, game, year as number | undefined)).toEqual(expected as any);
  });

  test('a release with no series number is not a sequel', () => {
    expect(matchTitle('Skyrim.Legendary.Edition', 'The Elder Scrolls V: Skyrim Special Edition').kind).toBe('partial');
  });

  test('a short subtitle is not enough to match', () => {
    expect(matchTitle('Bioshock.Infinite-CODEX', 'Halo: Infinite').kind).toBe('partial');
  });
});

describe('matchTitle: round 6', () => {
  test.each([
    ['Hogwarts.Legacy.Digital.Deluxe.Edition-RUNE', "Sid Meier's Civilization VI: Digital Deluxe Edition", 'partial'],
    ['Some.Game.Game.of.the.Year.Edition-RUNE', 'Fallout 4: Game of the Year Edition', 'partial'],
    ['Hitman.PS4-DUPLEX', 'Hitman: Game of the Year Edition', 'base'],
    ['Hades.NSW-VENOM', 'Hades', 'full'],
    ['Ghost.Recon.Breakpoint-CODEX', "Tom Clancy's Ghost Recon Breakpoint", 'full'],
    ['Civilization.VI.v1.0.12-GOG', "Sid Meier's Civilization VI", 'full'],
    ['Civilization.VI-CODEX', "Sid Meier's Civilization VI: Digital Deluxe Edition", 'base'],
    ['Hades-II', 'Hades', 'sequel'],
    ['Skyrim.Special.Edition-CODEX', 'The Elder Scrolls V: Skyrim Special Edition', 'full'],
  ])('%s for %s', (release, game, kind) => {
    expect(matchTitle(release, game).kind).toBe(kind as any);
  });

  test('a non-store edition marks the shorter title as another product', () => {
    expect(matchTitle('Doom.3-GOG', 'Doom 3: BFG Edition')).toEqual({ kind: 'base', remaster: true });
    expect(matchTitle('Hitman-GOG', 'Hitman: Game of the Year Edition')).toEqual({ kind: 'base', remaster: false });
  });
});

describe('IndexerService query keeps remaster qualifiers', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  let captured: any;
  beforeEach(() => {
    spies.push(
      spyOn(prowlarrClient, 'isConfigured').mockReturnValue(true),
      spyOn(prowlarrClient, 'searchReleases').mockImplementation((async (p: any) => {
        captured = p;
        return [];
      }) as any),
      spyOn(settingsService, 'getProwlarrCategoriesForPlatform').mockResolvedValue([4050]),
      spyOn(settingsService, 'getUpdatePatchHandling').mockResolvedValue('warn_only' as any),
      spyOn(settingsService, 'getUpdatePatchPenalty').mockResolvedValue(0 as any),
    );
  });
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });
  const g = (title: string) => ({ id: 1, title, year: 2021, platform: 'PC' }) as unknown as Game;

  test.each([
    ['Mass Effect Legendary Edition', 'Mass Effect Legendary Edition'],
    ['Doom 3: BFG Edition', 'Doom 3: BFG Edition'],
    ["Sid Meier's Civilization VI: Digital Deluxe Edition", 'Sid Meiers Civilization 6'],
  ])('%s searches %s', async (title, query) => {
    await indexerService.searchForGame(g(title));
    expect(captured.query).toBe(query);
  });
});

describe('matchTitle: round 7', () => {
  test.each([
    ['Iron.Man.2-GOG', "Marvel's Spider-Man 2", undefined, 'partial'],
    ['Call.of.Duty.Modern.Warfare.2', 'Plants vs. Zombies: Garden Warfare 2', undefined, 'partial'],
    ['Tomb.Raider.GOTY-GOG', 'Rise of the Tomb Raider', undefined, 'partial'],
    ['[FitGirl] Ghost Recon Breakpoint', "Tom Clancy's Ghost Recon Breakpoint", undefined, 'full'],
    ['Doom (1993) [GOG]', 'Doom', 2016, 'sequel'],
    ['Resident Evil 4 (2005) [FitGirl Repack]', 'Resident Evil 4', 2023, 'sequel'],
    ['Resident.Evil.4.2005-GOG', 'Resident Evil 4', 2023, 'sequel'],
    ['Resident.Evil.4.v1.2005-GOG', 'Resident Evil 4', 2023, 'full'],
    ['Cyberpunk.2077.Incl.All.DLCs-RUNE', 'Cyberpunk 2077: Ultimate Edition', 2020, 'base'],
    ['Cyberpunk.2077.Ultimate.Edition.v2.12.Incl.All.DLCs-RUNE', 'Cyberpunk 2077: Ultimate Edition', 2020, 'full'],
    ['Hitman.MULTi11.Language.Pack-GOG', 'Hitman: Game of the Year Edition', 2016, 'base'],
    ['Hitman.GOTY.Edition.Unlocked-GOG', 'Hitman: Game of the Year Edition', 2016, 'base'],
    ['Football.Manager.2025-RUNE', 'Football Manager 2024', 2023, 'sequel'],
    ['Football.Manager.2024-RUNE', 'Football Manager 2024', 2023, 'full'],
    ['Prototype-GOG', '[PROTOTYPE]', 2009, 'full'],
  ])('%s for %s (%s)', (release, game, year, kind) => {
    expect(matchTitle(release, game, year as number | undefined).kind).toBe(kind as any);
  });

  test('a two-word subtitle is not taken with the edition word', () => {
    expect(stripEditionSuffix('Monster Hunter: World - Iceborne Master Edition')).toBe(
      'Monster Hunter: World - Iceborne Master Edition',
    );
  });
});

describe('matchTitle: round 8', () => {
  test.each([
    ['Cyberpunk 2077 (2020) [FitGirl Repack]', 'Cyberpunk 2077', 2020, 'full'],
    ['Cyberpunk.2077.2020-GOG', 'Cyberpunk 2077', 2020, 'full'],
    ['Battlefield.2042.2021-EMPRESS', 'Battlefield 2042', 2021, 'full'],
    ['Mass.Effect.Legendary-FLT', 'Mass Effect Legendary Edition', 2021, 'full'],
    ['Divinity.Original.Sin.2.Definitive-GOG', 'Divinity: Original Sin 2 - Definitive Edition', 2018, 'full'],
    ['The.Elder.Scrolls.V.Skyrim.Special-CODEX', 'The Elder Scrolls V: Skyrim Special Edition', 2016, 'full'],
    ['Doom.3.BFG-GOG', 'Doom 3: BFG Edition', 2012, 'full'],
    ['Rise.of.the.Tomb.Raider-CODEX', 'Tomb Raider: Game of the Year Edition', 2013, 'other'],
    ['Rise.of.the.Tomb.Raider-CODEX', 'Tomb Raider', 2013, 'other'],
    ['Final.Doom-GOG', 'Doom', 2016, 'other'],
    ['[FitGirl Repack] Hades', 'Hades', 2020, 'full'],
  ])('%s for %s (%s)', (release, game, year, kind) => {
    expect(matchTitle(release, game, year).kind).toBe(kind as any);
  });

  test('the original is not a partial match for its remake', () => {
    expect(matchTitle('Final.Fantasy.VII-GOG', 'Final Fantasy VII Remake', 2020)).toEqual({ kind: 'partial', ratio: 0 });
    expect(matchTitle('Final.Fantasy.VIII-GOG', 'Final Fantasy VIII Remastered', 2019)).toEqual({ kind: 'partial', ratio: 0 });
  });
});
