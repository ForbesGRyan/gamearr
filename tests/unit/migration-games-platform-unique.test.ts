import { describe, test, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { migrateGamesPlatformUnique } from '../../src/server/db/migrations/gamesPlatformUnique';

let db: Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.run('PRAGMA foreign_keys = ON');
  db.run(`
    CREATE TABLE games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      igdb_id INTEGER NOT NULL UNIQUE,
      title TEXT NOT NULL,
      year INTEGER,
      platform TEXT NOT NULL,
      store TEXT,
      monitored INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'wanted',
      cover_url TEXT,
      folder_path TEXT,
      added_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  db.run('CREATE INDEX games_status_idx ON games(status)');
  db.run('ALTER TABLE games ADD COLUMN slug TEXT');
  db.run(`
    CREATE TABLE releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      title TEXT
    )
  `);
  db.run(
    "INSERT INTO games (id, igdb_id, title, platform, status, slug) VALUES (1, 100, 'Zelda', 'PC', 'downloaded', 'zelda')"
  );
  db.run("INSERT INTO releases (game_id, title) VALUES (1, 'Zelda GOG')");
});

describe('migrateGamesPlatformUnique', () => {
  test('preserves child rows', () => {
    migrateGamesPlatformUnique(db);
    expect((db.query('SELECT COUNT(*) AS c FROM releases').get() as any).c).toBe(1);
    const g = db.query('SELECT * FROM games WHERE id = 1').get() as any;
    expect(g.slug).toBe('zelda');
    expect(g.title).toBe('Zelda');
    expect(g.status).toBe('downloaded');
    expect(g.igdb_id).toBe(100);
  });

  test('allows same igdb on another platform', () => {
    migrateGamesPlatformUnique(db);
    expect(() =>
      db.run("INSERT INTO games (igdb_id, title, platform) VALUES (100, 'Zelda', 'Nintendo Switch')")
    ).not.toThrow();
  });

  test('rejects exact duplicate', () => {
    migrateGamesPlatformUnique(db);
    expect(() =>
      db.run("INSERT INTO games (igdb_id, title, platform) VALUES (100, 'Zelda', 'PC')")
    ).toThrow(/UNIQUE/);
  });

  test('keeps indexes', () => {
    migrateGamesPlatformUnique(db);
    const idx = db
      .query("SELECT name FROM sqlite_master WHERE type='index' AND name='games_status_idx'")
      .get();
    expect(idx).toBeTruthy();
  });

  test('idempotent', () => {
    expect(migrateGamesPlatformUnique(db)).toBe(true);
    expect(migrateGamesPlatformUnique(db)).toBe(false);
  });

  test('drops a standalone single-column unique index (drizzle style)', () => {
    const d = new Database(':memory:');
    d.run('PRAGMA foreign_keys = ON');
    d.run('CREATE TABLE `games` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `igdb_id` integer NOT NULL, `platform` text NOT NULL)');
    d.run('CREATE UNIQUE INDEX `games_igdb_id_unique` ON `games` (`igdb_id`)');
    d.run("INSERT INTO games (igdb_id, platform) VALUES (1, 'PC')");
    expect(migrateGamesPlatformUnique(d)).toBe(true);
    expect(() => d.run("INSERT INTO games (igdb_id, platform) VALUES (1, 'SNES')")).not.toThrow();
    expect(() => d.run("INSERT INTO games (igdb_id, platform) VALUES (1, 'SNES')")).toThrow(/UNIQUE/);
    expect(migrateGamesPlatformUnique(d)).toBe(false);
  });

  test('preserves the AUTOINCREMENT high-water mark', () => {
    for (let i = 2; i <= 5; i++) {
      db.run(`INSERT INTO games (id, igdb_id, title, platform) VALUES (${i}, ${100 + i}, 'G${i}', 'PC')`);
    }
    db.run('DELETE FROM games WHERE id IN (4, 5)');
    migrateGamesPlatformUnique(db);
    db.run("INSERT INTO games (igdb_id, title, platform) VALUES (999, 'New', 'PC')");
    expect((db.query("SELECT id FROM games WHERE igdb_id = 999").get() as any).id).toBe(6);
  });

  test('restores foreign_keys', () => {
    migrateGamesPlatformUnique(db);
    expect((db.query('PRAGMA foreign_keys').get() as any).foreign_keys).toBe(1);
  });
});
