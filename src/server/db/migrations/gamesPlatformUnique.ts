import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger';

/**
 * Replace the single-column UNIQUE on games.igdb_id with UNIQUE(igdb_id, platform)
 * so the same IGDB game can exist once per platform.
 *
 * SQLite cannot drop a column constraint in place, so this follows the documented
 * table-rebuild procedure. Order matters: foreign keys must be OFF (outside any
 * transaction) before DROP TABLE games, otherwise ON DELETE CASCADE wipes every
 * child row (releases, download_history, events, ...).
 *
 * Returns true if the table was rebuilt, false if it was already migrated.
 */
export function migrateGamesPlatformUnique(sqlite: Database): boolean {
  // 1. Detect: a unique index covering exactly (igdb_id)
  const indexes = sqlite.query('PRAGMA index_list(games)').all() as Array<{ name: string; unique: number }>;
  // Covers both an inline column UNIQUE (auto index) and a standalone
  // CREATE UNIQUE INDEX (e.g. drizzle's games_igdb_id_unique)
  const singleIgdbUnique = indexes.filter((idx) => {
    if (!idx.unique) return false;
    const cols = sqlite.query(`PRAGMA index_info(${JSON.stringify(idx.name)})`).all() as Array<{ name: string }>;
    return cols.length === 1 && cols[0].name === 'igdb_id';
  });
  if (singleIgdbUnique.length === 0) return false;
  const dropIndexNames = new Set(singleIgdbUnique.map((idx) => idx.name));

  logger.info('Migration: Rebuilding games table with UNIQUE(igdb_id, platform)');

  // 2. FKs OFF, outside any transaction (the pragma is a no-op inside one)
  sqlite.run('PRAGMA foreign_keys = OFF');
  try {
    // 3. Rebuild atomically
    sqlite.transaction(() => {
      const tableRow = sqlite
        .query("SELECT sql FROM sqlite_master WHERE type='table' AND name='games'")
        .get() as { sql: string } | null;
      if (!tableRow?.sql) throw new Error('games table definition not found');

      const indexSql = (
        sqlite
          .query("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='games' AND sql IS NOT NULL")
          .all() as Array<{ name: string; sql: string }>
      )
        // The old single-column unique index must not come back
        .filter((r) => !dropIndexNames.has(r.name))
        .map((r) => r.sql);

      let ddl = tableRow.sql.replace(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?games["`]?/i, 'CREATE TABLE games_new');
      ddl = ddl.replace(/(\bigdb_id\b[^,]*?)\s+UNIQUE\b/i, '$1');
      const close = ddl.lastIndexOf(')');
      ddl = `${ddl.slice(0, close).trimEnd()}, UNIQUE(igdb_id, platform)\n${ddl.slice(close)}`;

      if (!ddl.startsWith('CREATE TABLE games_new') || /\bigdb_id\b[^,]*\bUNIQUE\b/i.test(ddl.split('UNIQUE(igdb_id, platform)')[0])) {
        throw new Error('Could not rewrite games DDL');
      }

      // AUTOINCREMENT high-water mark: the rebuild would reset it to MAX(id), reusing deleted ids
      const hasSequence = !!sqlite.query("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").get();
      const savedSeq = hasSequence
        ? ((sqlite.query("SELECT seq FROM sqlite_sequence WHERE name='games'").get() as { seq: number } | null)?.seq ?? 0)
        : 0;

      sqlite.run('DROP TABLE IF EXISTS games_new');
      sqlite.run(ddl);
      sqlite.run('INSERT INTO games_new SELECT * FROM games');
      sqlite.run('DROP TABLE games');
      sqlite.run('ALTER TABLE games_new RENAME TO games');
      for (const stmt of indexSql) sqlite.run(stmt);

      // Restore the high-water mark as MAX(current, saved)
      if (hasSequence && savedSeq > 0) {
        const current = sqlite.query("SELECT seq FROM sqlite_sequence WHERE name='games'").get() as { seq: number } | null;
        if (!current) {
          sqlite.run("INSERT INTO sqlite_sequence (name, seq) VALUES ('games', ?)", [savedSeq]);
        } else if (current.seq < savedSeq) {
          sqlite.run("UPDATE sqlite_sequence SET seq = ? WHERE name='games'", [savedSeq]);
        }
      }
    })();

    // 4. Verify no FK was orphaned by the rebuild
    const violations = sqlite.query('PRAGMA foreign_key_check').all();
    if (violations.length > 0) {
      logger.error(`Migration: foreign_key_check found ${violations.length} violation(s) after games rebuild`);
    }
  } finally {
    sqlite.run('PRAGMA foreign_keys = ON');
  }

  return true;
}
