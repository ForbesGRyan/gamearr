import { describe, expect, test, spyOn, afterEach } from 'bun:test';
import { libraryService } from '../../src/server/services/LibraryService';
import { libraryRepository } from '../../src/server/repositories/LibraryRepository';
import type { Library } from '../../src/server/db/schema';

function lib(over: Partial<Library>): Library {
  return {
    id: 1,
    name: 'L',
    path: '/l',
    platform: null,
    monitored: true,
    downloadEnabled: true,
    downloadCategory: null,
    priority: 0,
    createdAt: new Date(),
    ...over,
  } as Library;
}

describe('LibraryService.getLibraryForGame', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  function setLibraries(list: Library[]) {
    spies.push(spyOn(libraryRepository, 'findAll').mockResolvedValue(list));
    spies.push(
      spyOn(libraryRepository, 'findDownloadEnabled').mockResolvedValue(list.filter((l) => l.downloadEnabled)),
    );
  }

  test('exact match beats higher-priority family match', async () => {
    setLibraries([
      lib({ id: 1, platform: 'PlayStation', priority: 10 }),
      lib({ id: 2, platform: 'PlayStation 4', priority: 0 }),
    ]);
    expect((await libraryService.getLibraryForGame('PlayStation 4'))?.id).toBe(2);
  });

  test('family library accepts PS5 game', async () => {
    setLibraries([lib({ id: 1, platform: null, priority: 5 }), lib({ id: 2, platform: 'PlayStation', priority: 0 })]);
    expect((await libraryService.getLibraryForGame('PlayStation 5'))?.id).toBe(2);
  });

  test('short name library receives Switch games', async () => {
    setLibraries([lib({ id: 1, platform: 'PC', priority: 9 }), lib({ id: 2, platform: 'switch', priority: 0 })]);
    expect((await libraryService.getLibraryForGame('Nintendo Switch'))?.id).toBe(2);
  });

  test('same rank: higher priority wins', async () => {
    setLibraries([lib({ id: 1, platform: 'PC', priority: 1 }), lib({ id: 2, platform: 'PC', priority: 4 })]);
    expect((await libraryService.getLibraryForGame('PC (Microsoft Windows)'))?.id).toBe(2);
  });

  test('ignores download-disabled libraries', async () => {
    setLibraries([
      lib({ id: 1, platform: 'PC', downloadEnabled: false, priority: 9 }),
      lib({ id: 2, platform: null, priority: 0 }),
    ]);
    expect((await libraryService.getLibraryForGame('PC'))?.id).toBe(2);
  });

  test('no match falls back to default (highest priority, empty platform acts as catch-all)', async () => {
    setLibraries([lib({ id: 1, platform: 'PC', priority: 1 }), lib({ id: 2, platform: null, priority: 3 })]);
    expect((await libraryService.getLibraryForGame('Nintendo Switch'))?.id).toBe(2);
  });

  test('PS4 game does not go to a PS3 library', async () => {
    setLibraries([lib({ id: 1, platform: 'PlayStation 3', priority: 9 }), lib({ id: 2, platform: null, priority: 0 })]);
    expect((await libraryService.getLibraryForGame('PlayStation 4'))?.id).toBe(2);
  });

  test('console game with no match and no catch-all stays unassigned', async () => {
    setLibraries([lib({ id: 1, platform: 'PC', priority: 9 }), lib({ id: 2, platform: 'PlayStation 3', priority: 1 })]);
    expect(await libraryService.getLibraryForGame('PlayStation 4')).toBeUndefined();
  });

  test('PC game never falls back to a console library', async () => {
    setLibraries([lib({ id: 1, platform: 'Nintendo Switch', priority: 9 })]);
    expect(await libraryService.getLibraryForGame('PC')).toBeUndefined();
  });

  test('PC game falls back to a non-console tagged library', async () => {
    setLibraries([
      lib({ id: 1, platform: 'PS5', priority: 9 }),
      lib({ id: 2, platform: 'Games', priority: 1 }),
    ]);
    expect((await libraryService.getLibraryForGame('PC (Microsoft Windows)'))?.id).toBe(2);
  });

  test('catch-all library beats a non-console tagged library for PC', async () => {
    setLibraries([
      lib({ id: 1, platform: 'Games', priority: 9 }),
      lib({ id: 2, platform: null, priority: 1 }),
    ]);
    expect((await libraryService.getLibraryForGame('Mac'))?.id).toBe(2);
  });

  test('short-name console libraries take their own console', async () => {
    setLibraries([
      lib({ id: 1, platform: 'PS3', priority: 1 }),
      lib({ id: 2, platform: '3DS', priority: 1 }),
      lib({ id: 3, platform: 'X360', priority: 1 }),
      lib({ id: 4, platform: 'Vita', priority: 1 }),
    ]);
    expect((await libraryService.getLibraryForGame('PlayStation 3'))?.id).toBe(1);
    expect((await libraryService.getLibraryForGame('Nintendo 3DS'))?.id).toBe(2);
    expect((await libraryService.getLibraryForGame('Xbox 360'))?.id).toBe(3);
    expect((await libraryService.getLibraryForGame('PlayStation Vita'))?.id).toBe(4);
    expect(await libraryService.getLibraryForGame('PlayStation 4')).toBeUndefined();
  });

  test('no platform uses default', async () => {
    setLibraries([lib({ id: 1, platform: 'PC', priority: 1 }), lib({ id: 2, platform: null, priority: 3 })]);
    expect((await libraryService.getLibraryForGame())?.id).toBe(2);
  });
});
