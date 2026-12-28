import { describe, expect, test, afterEach, spyOn } from 'bun:test';
import {
  editionRelation,
  isOtherGame,
  matchGame,
  searchTitleForGame,
} from '../../src/server/utils/titleMatch';
import { igdbEditionFields } from '../../src/server/utils/igdbEdition';
import { metadataRefreshHandler } from '../../src/server/queue/handlers/metadataRefresh';
import { igdbClient } from '../../src/server/integrations/igdb/IGDBClient';
import { gameRepository } from '../../src/server/repositories/GameRepository';

describe('editionRelation', () => {
  test('an IGDB version parent means an edition of that game', () => {
    expect(editionRelation({ igdbGameType: 0, igdbVersionParent: 1234 })).toBe('edition');
  });
  test('a bundle (game_type 3) is left to the suffix wording', () => {
    expect(editionRelation({ igdbGameType: 3, igdbVersionParent: null })).toBe('unknown');
  });
  test.each([8, 9, 10, 11])('game_type %i is a separate product', (t) => {
    expect(editionRelation({ igdbGameType: t, igdbVersionParent: null })).toBe('separate');
  });
  test('a main game IGDB links to nothing, or no data, is unknown', () => {
    expect(editionRelation({ igdbGameType: 0, igdbVersionParent: null })).toBe('unknown');
    expect(editionRelation({ igdbGameType: -1 })).toBe('unknown');
    expect(editionRelation({})).toBe('unknown');
  });
});

describe('matchGame uses IGDB edition info over suffix wording', () => {
  test('Gears of War: Ultimate Edition (remaster) rejects the 2007 game', () => {
    const game = { title: 'Gears of War: Ultimate Edition', year: 2016, igdbGameType: 9, igdbVersionParent: null };
    const m = matchGame('Gears.of.War-RELOADED', game);
    expect(m).toEqual({ kind: 'base', remaster: true });
    expect(isOtherGame(m)).toBe(true);
  });

  test('Kingdom Come: Deliverance - Royal Edition (an edition) accepts the base game', () => {
    const game = { title: 'Kingdom Come: Deliverance - Royal Edition', year: 2019, igdbGameType: 0, igdbVersionParent: 26226 };
    const m = matchGame('Kingdom.Come.Deliverance-CODEX', game);
    expect(m).toEqual({ kind: 'base', remaster: false });
    expect(isOtherGame(m)).toBe(false);
  });

  test('Minecraft: Java Edition as an edition accepts "Minecraft"', () => {
    const game = { title: 'Minecraft: Java Edition', year: 2011, igdbGameType: 0, igdbVersionParent: 121 };
    expect(isOtherGame(matchGame('Minecraft-GOG', game))).toBe(false);
  });

  test('without IGDB data the suffix wording decides', () => {
    expect(matchGame('Gears.of.War-RELOADED', { title: 'Gears of War: Ultimate Edition', year: 2016 })).toEqual({
      kind: 'base',
      remaster: false,
    });
    expect(matchGame('Mass.Effect-GOG', { title: 'Mass Effect Legendary Edition', year: 2021 })).toEqual({
      kind: 'base',
      remaster: true,
    });
  });

  test('a release naming the edition is the game itself either way', () => {
    const game = { title: 'Gears of War: Ultimate Edition', year: 2016, igdbGameType: 9 };
    expect(matchGame('Gears.of.War.Ultimate.Edition-RELOADED', game).kind).toBe('full');
  });
});

describe('searchTitleForGame', () => {
  test.each([
    [{ title: 'Kingdom Come: Deliverance - Royal Edition', igdbVersionParent: 26226 }, 'Kingdom Come: Deliverance'],
    [{ title: 'Gears of War: Ultimate Edition', igdbGameType: 9 }, 'Gears of War: Ultimate Edition'],
    [{ title: "Sid Meier's Civilization VI: Digital Deluxe Edition" }, "Sid Meier's Civilization VI"],
    [{ title: 'Mass Effect Legendary Edition' }, 'Mass Effect Legendary Edition'],
    [{ title: 'Hades' }, 'Hades'],
  ])('%o searches %s', (game, expected) => {
    expect(searchTitleForGame(game)).toBe(expected);
  });
});

describe('igdbEditionFields', () => {
  test('keeps a missing type unfetched (null) unless fetched straight from IGDB (-1)', () => {
    expect(igdbEditionFields({})).toEqual({ igdbGameType: null, igdbVersionParent: null });
    expect(igdbEditionFields({}, true)).toEqual({ igdbGameType: -1, igdbVersionParent: null });
    expect(igdbEditionFields({ igdbGameType: 9, igdbVersionParent: 5 })).toEqual({ igdbGameType: 9, igdbVersionParent: 5 });
  });
});

describe('metadata.refresh backfills edition info', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('writes game type and version parent from IGDB', async () => {
    let updates: any;
    spies.push(
      spyOn(igdbClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findById').mockResolvedValue({ id: 3, igdbId: 99, title: 'X: Royal Edition' } as any),
      spyOn(igdbClient, 'getGame').mockResolvedValue({ igdbId: 99, title: 'X: Royal Edition', igdbGameType: 0, igdbVersionParent: 42 } as any),
      spyOn(gameRepository, 'update').mockImplementation((async (_id: number, u: any) => {
        updates = u;
        return {} as any;
      }) as any),
    );
    await metadataRefreshHandler.handler({ payload: { gameId: 3 } } as any);
    expect(updates.igdbGameType).toBe(0);
    expect(updates.igdbVersionParent).toBe(42);
  });

  test('stores -1 when IGDB has no game type, so the game is not fetched again', async () => {
    let updates: any;
    spies.push(
      spyOn(igdbClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findById').mockResolvedValue({ id: 3, igdbId: 99, title: 'X' } as any),
      spyOn(igdbClient, 'getGame').mockResolvedValue({ igdbId: 99, title: 'X' } as any),
      spyOn(gameRepository, 'update').mockImplementation((async (_id: number, u: any) => {
        updates = u;
        return {} as any;
      }) as any),
    );
    await metadataRefreshHandler.handler({ payload: { gameId: 3 } } as any);
    expect(updates.igdbGameType).toBe(-1);
  });
});

describe('MetadataRefreshJob queues games without edition info', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('enqueues a game with metadata but no IGDB game type', async () => {
    const { MetadataRefreshJob } = await import('../../src/server/jobs/MetadataRefreshJob');
    const { taskQueue } = await import('../../src/server/queue/TaskQueue');
    const enqueued: number[] = [];
    spies.push(
      spyOn(igdbClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findAll').mockResolvedValue([
        { id: 1, igdbId: 10, summary: 'has metadata', igdbGameType: null },
        { id: 2, igdbId: 11, summary: 'has metadata', igdbGameType: 0 },
        { id: 3, igdbId: 12, summary: 'has metadata', igdbGameType: -1 },
      ] as any),
      spyOn(taskQueue, 'enqueue').mockImplementation(((_k: string, p: any) => {
        enqueued.push(p.gameId);
        return { attempts: 0, status: 'pending' } as any;
      }) as any),
    );
    await (new MetadataRefreshJob() as any).scan();
    expect(enqueued).toEqual([1]);
  });
});

describe('round 9', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('a game IGDB returns nothing for is marked checked', async () => {
    let updates: any;
    spies.push(
      spyOn(igdbClient, 'isConfigured').mockReturnValue(true),
      spyOn(gameRepository, 'findById').mockResolvedValue({ id: 3, igdbId: 99, title: 'Gone', igdbGameType: null } as any),
      spyOn(igdbClient, 'getGame').mockResolvedValue(null),
      spyOn(gameRepository, 'update').mockImplementation((async (_id: number, u: any) => {
        updates = u;
        return {} as any;
      }) as any),
    );
    await metadataRefreshHandler.handler({ payload: { gameId: 3 } } as any);
    expect(updates).toEqual({ igdbGameType: -1 });
  });

  test('a GOTY bundle keeps accepting base-game releases and searches without the suffix', () => {
    const game = { title: 'Fallout 4: Game of the Year Edition', year: 2017, igdbGameType: 3, igdbVersionParent: null };
    expect(isOtherGame(matchGame('Fallout.4-CODEX', game))).toBe(false);
    expect(searchTitleForGame(game)).toBe('Fallout 4');
  });

  test.each([
    ['Ведьмак 3 / The Witcher 3: Wild Hunt (2015)', 'The Witcher 3: Wild Hunt', 'full'],
    ['Tom.Clancys.Rainbow.Six.Siege-CODEX', 'Rainbow Six Siege', 'full'],
    ['R.G. Mechanics - Hitman', 'Hitman', 'full'],
    ['Rise.of.the.Tomb.Raider-CODEX', 'Tomb Raider', 'other'],
  ])('%s for %s', (release, title, kind) => {
    expect(matchGame(release, { title }).kind).toBe(kind as any);
  });
});

describe('round 10', () => {
  test('DLC of a store-edition game is kept for update tracking, not auto-grabbed', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    const civ = { title: "Sid Meier's Civilization VI: Digital Deluxe Edition", year: 2016, igdbVersionParent: 293 };
    const m = matchGame('Sid.Meiers.Civilization.VI.Gathering.Storm.Expansion-CODEX', civ);
    expect(m).toEqual({ kind: 'extra', of: 'base', dlc: true });
    expect(isOtherGame(m)).toBe(false);
    expect(isAcceptableTitle(m)).toBe(false);
    expect(isOtherGame(matchGame('Hitman.Patient.Zero.DLC-GOG', { title: 'Hitman: Game of the Year Edition' }))).toBe(false);
    // A spin-off without a DLC marker is still another game
    expect(isOtherGame(matchGame('Hitman.Absolution-GOG', { title: 'Hitman: Game of the Year Edition' }))).toBe(true);
  });

  test.each([
    ['F1.2021.(2021)-FitGirl', 'F1 2021', 2021, 'full'],
    ['F1 2021 [FitGirl Repack] 2021', 'F1 2021', 2021, 'full'],
    ['Football.Manager.2024.(2023)-RUNE', 'Football Manager 2024', 2023, 'full'],
    ['Football.Manager.2025-RUNE', 'Football Manager 2024', 2023, 'sequel'],
  ])('annual series: %s for %s', (release, title, year, kind) => {
    expect(matchGame(release, { title, year }).kind).toBe(kind as any);
  });

  test('a sibling game sharing most words is not acceptable', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Star.Wars.Jedi.Fallen.Order-CODEX', { title: 'Star Wars Jedi: Survivor' }))).toBe(false);
    expect(isAcceptableTitle(matchGame('Middle-earth.Shadow.of.War', { title: 'Middle-earth: Shadow of Mordor' }))).toBe(false);
  });

  test.each([
    ['The.Ultimate.Doom-GOG', 'DOOM', 2016],
    ['Ultimate.Mortal.Kombat.3', 'Mortal Kombat 3', 1995],
    ['LEGO.The.Hobbit', 'The Hobbit', 2003],
    ['Gold.Rush.The.Game', 'Rush', 2010],
  ])('%s is another game than %s', (release, title, year) => {
    expect(isOtherGame(matchGame(release, { title, year }))).toBe(true);
  });

  test('trademark signs do not break a full match', () => {
    expect(matchGame('DOOM Eternal™ [FitGirl Repack]', { title: 'DOOM Eternal', year: 2020 }).kind).toBe('full');
    expect(matchGame('Hollow Knight™ v1.5', { title: 'Hollow Knight', year: 2017 }).kind).toBe('full');
  });
});

describe('round 11', () => {
  test('a game that starts with the wanted title is never auto-grabbed', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    for (const [release, title] of [
      ['DOOM.Eternal-CODEX', 'DOOM'],
      ['Mass.Effect.Andromeda-CPY', 'Mass Effect'],
      ['Alan.Wake.Remastered', 'Alan Wake'],
      ['Elden.Ring.Shadow.of.the.Erdtree', 'Elden Ring'],
    ]) {
      expect(isAcceptableTitle(matchGame(release, { title }))).toBe(false);
    }
  });

  test.each([
    ['Sid.Meiers.Civilization.VI.incl.Updates-GOG'],
    ['Civilization.VI.Native.Linux'],
    ['Sid.Meiers.Civilization.VI.GOG.Somenewtag'],
  ])('%s is the game, not another one', (release) => {
    const game = { title: "Sid Meier's Civilization VI: Digital Deluxe Edition", igdbVersionParent: 293 };
    expect(isOtherGame(matchGame(release, game))).toBe(false);
  });

  test.each(['Game.Title.v.1.0.3-GOG', 'Game Title v 1.2.3', 'Game Title - v 1.2'])('%s is a version, not a sequel', (release) => {
    expect(matchGame(release, { title: 'Game Title' }).kind).toBe('full');
  });

  test('an all-caps hyphenated title keeps its last word', () => {
    expect(matchGame('SPIDER-MAN', { title: "Marvel's Spider-Man" }).kind).not.toBe('partial');
    expect(matchGame('F-ZERO', { title: 'F-Zero' }).kind).toBe('full');
  });

  test('a remaster IGDB links to the original is still separate', () => {
    const se = { title: 'The Elder Scrolls V: Skyrim Special Edition', year: 2016, igdbGameType: 9, igdbVersionParent: 472 };
    expect(editionRelation(se)).toBe('separate');
    expect(isOtherGame(matchGame('The.Elder.Scrolls.V.Skyrim-RELOADED', se))).toBe(true);
  });
});

describe('round 12', () => {
  test.each([
    ['Doomsday.Paradise-TENOKE', 'DOOM'],
    ['Osprey.Simulator', 'Prey'],
    ['Insider.Trading', 'Inside'],
  ])('%s does not match %s inside a longer word', async (release, title) => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame(release, { title, year: 2016 }))).toBe(false);
  });

  test.each([
    ['Cyberpunk.2077.GOG.Phantom.Liberty', 'Cyberpunk 2077'],
    ['Elden.Ring.PC.Shadow.of.the.Erdtree-RUNE', 'Elden Ring'],
    ['Hitman.x64.Absolution', 'Hitman'],
  ])('%s (words after a tag) is not auto-grabbed for %s', async (release, title) => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame(release, { title }))).toBe(false);
  });
});

describe('round 13', () => {
  test.each([
    ['Sims.4.Cats.and.Dogs-CODEX', 'The Sims 4'],
    ['Elder.Scrolls.Online.Blackwood', 'The Elder Scrolls Online'],
  ])('%s (title words plus its own) is not acceptable for %s', async (release, title) => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame(release, { title }))).toBe(false);
  });

  test('a release missing only the leading "The" is still the game', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Sims.4-CODEX', { title: 'The Sims 4' }))).toBe(true);
  });

  test.each(['Hades.Build.2010-GOG', 'Hades.Update.2005', 'Hades [GOG, 2005 MB]'])('%s is not an older game', (release) => {
    expect(isOtherGame(matchGame(release, { title: 'Hades', year: 2020 }))).toBe(false);
  });

  test.each([
    ['Age.of.Empires.II.Definitive.Edition-RUNE', 'Age of Empires II', 1999],
    ['The.Elder.Scrolls.V.Skyrim.Special.Edition', 'The Elder Scrolls V: Skyrim', 2011],
    ['Mass.Effect.Legendary.Edition', 'Mass Effect', 2007],
    ['Halo.Online', 'Halo', 2001],
  ])('%s is not the wanted original %s', async (release, title, year) => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame(release, { title, year }))).toBe(false);
  });

  test('Online-Fix is still a tag', () => {
    expect(matchGame('Hades.Online-Fix', { title: 'Hades', year: 2020 }).kind).toBe('full');
  });

  test('Mega Man X is not Mega Man 10', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Mega.Man.X-GOG', { title: 'Mega Man 10', year: 2010 }))).toBe(false);
    expect(matchGame('Mega.Man.X-GOG', { title: 'Mega Man X', year: 1993 }).kind).toBe('full');
  });
});

describe('round 14', () => {
  test.each([
    ['Mario.Kart.World.Switch.2-VENOM', 'Mario Kart World'],
    ['Hades.Nintendo.Switch.NSP', 'Hades'],
    ['Hades PlayStation 5', 'Hades'],
    ['Hades.Xbox.One', 'Hades'],
  ])('%s (platform spelled out) is the game %s', (release, title) => {
    expect(matchGame(release, { title, year: 2025 }).kind).toBe('full');
  });

  test.each(['Grand.Theft.Auto.V.1.0.2802-GOG', 'Grand.Theft.Auto.V.2015'])('%s is not the 1997 game', async (release) => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame(release, { title: 'Grand Theft Auto', year: 1997 }))).toBe(false);
  });

  test('Persona 5 Royal is not Persona 5; a Royal Edition bundle is', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Persona.5.Royal-GOG', { title: 'Persona 5', year: 2016 }))).toBe(false);
    expect(isAcceptableTitle(matchGame('Kingdom.Come.Deliverance.Royal.Edition-GOG', { title: 'Kingdom Come: Deliverance', year: 2018 }))).toBe(true);
  });

  test("a possessive that is part of the name is not cut", async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Gate.3.v1.0', { title: "Baldur's Gate 3" }))).toBe(false);
    expect(isAcceptableTitle(matchGame('Creed.Mirage-RUNE', { title: "Assassin's Creed Mirage" }))).toBe(false);
    expect(matchGame('Ghost.Recon.Breakpoint-CODEX', { title: "Tom Clancy's Ghost Recon Breakpoint" }).kind).toBe('full');
  });

  test('an underscore-separated subtitle is not a scene group', async () => {
    const { isAcceptableTitle } = await import('../../src/server/utils/titleMatch');
    expect(isAcceptableTitle(matchGame('Sid_Meiers_Civilization_VI_-_Gathering_Storm', { title: "Sid Meier's Civilization VI" }))).toBe(false);
    expect(matchGame('Hades-I_KnoW', { title: 'Hades' }).kind).toBe('full');
  });
});
