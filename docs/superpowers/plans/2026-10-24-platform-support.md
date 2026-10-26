# Platform Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a game be tracked once per platform, show and filter platform in the library, and make each game's platform steer which Prowlarr categories are searched, what is auto-grabbed, and which library folder a download lands in.

**Architecture:** All platform logic lives in one pure module, `src/shared/platform.ts`, imported by both server and web: key normalization, family, short label, title detection, library matching. Category resolution and the auto-grab gate are also pure functions with unit tests. Services and jobs call them. The `games` table is rebuilt once at startup so that the unique constraint becomes `(igdb_id, platform)`.

**Tech Stack:** Bun 1.x (`bun test`), Hono, Drizzle 0.29 / bun:sqlite, React 19, TanStack Router/Query/Table, Tailwind 4, zod.

**Spec:** `docs/superpowers/specs/2026-10-23-platform-support-design.md`. Read it before starting any task.

## Global Constraints

- Layering: routes → services → repositories. Routes never touch the DB. `routes/search.ts` currently imports `gameRepository`; Task 7 moves that call behind `gameService`.
- API responses keep `{ success, data?, error? }`.
- Platform values stay IGDB platform names. Do not add a platform enum or table. Stored `games.platform` values are never rewritten.
- The migration runs automatically in `runMigrations()` and is safe to re-run.
- PC games behave exactly as today:
  - same categories (global `prowlarr_categories`)
  - no new auto-grab gate
  - same scoring, except that RSS now also gets the existing wrong-platform penalty
- Strict gates apply to auto-grab only (SearchScheduler/queue `search.game`, RSS, GameService add-and-search). Manual search shows everything, ranked.
- Shell commands are prefixed with `rtk` (user rule). Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests: `bun test` from the repo root. Test files go in `tests/unit/`. The web app has no test runner, so put testable web logic in `src/shared/` and test it with bun.
- Typecheck: `rtk tsc --noEmit -p .` and `rtk tsc --noEmit -p src/web`. The baseline already has errors (see `tsc_errors.txt`). The rule is no **new** errors in touched files.

## Review Focus

1. **The migration runs on a real DB with child rows.** Dropping `games` while `foreign_keys = ON` cascades and deletes every release, history row and event. Expected: all child rows survive. Owned by Task 3 (test `preserves child rows`).
2. **A Switch game sees a scene release with no platform word** (e.g. `Hades-RUNE` in 1000/4050). Expected: not auto-grabbed. It still appears in manual search. Owned by Task 5 (test `rejects untagged release for Switch`).
3. **"PC" vs "PC (Microsoft Windows)" for the same IGDB id.** Expected: a conflict on add, not a second row. Owned by Task 1 (`platformKey`) and Task 7 (test `conflicts across PC spellings`).
4. **A library whose platform text is "Switch" or "switch".** Expected: downloads for "Nintendo Switch" land there. Owned by Task 8 (test `matches short name by family`).
5. **An upgrade with an empty `prowlarr_platform_categories` setting.** Expected: PC uses the global list, and every console platform gets its default from the table. No crash on a missing or invalid JSON value. Owned by Task 2 (test `falls back when map missing`).

---

### Task 1: Shared platform helpers

**Files:**
- Create: `src/shared/platform.ts`
- Modify: `src/server/services/IndexerService.ts:215-283`. Delete `PLATFORM_INDICATORS`, `detectReleasePlatform` and `isPlatformMatch`, and import them from shared instead.
- Test: `tests/unit/platform.test.ts`

**Interfaces:**
- Produces:
  - `type PlatformFamily = 'pc' | 'playstation' | 'xbox' | 'nintendo' | 'other'`
  - `platformKey(platform: string | null | undefined): string`. Returns `'pc'` for any PC-family name (`PC`, `PC (Microsoft Windows)`, `Windows`, `Mac`, `Linux`, case-insensitive). Otherwise the trimmed, lowercased name. `''` for empty input.
  - `isSamePlatform(a: string, b: string): boolean`, meaning `platformKey(a) === platformKey(b)`.
  - `platformFamily(platform: string): PlatformFamily`
  - `platformLabel(platform: string): string`. Short label: PC family gives `"PC"`, `Nintendo Switch` gives `"Switch"`, `PlayStation 4` gives `"PS4"`, `PlayStation 5` gives `"PS5"`, `Xbox Series X|S` gives `"Series X|S"`, and `Xbox One` stays `"Xbox One"`. Any other name is returned unchanged, truncated to 14 chars with `…`.
  - `detectReleasePlatform(title: string): string | null` and `isPlatformMatch(gamePlatform: string, releasePlatform: string): boolean`. Move these unchanged from IndexerService, including the `PLATFORM_INDICATORS` table.
  - `KNOWN_PLATFORMS: readonly string[]`, the IGDB names used by pickers: `PC (Microsoft Windows)`, `Mac`, `Linux`, `Nintendo Switch`, `Wii U`, `Nintendo 3DS`, `PlayStation 5`, `PlayStation 4`, `PlayStation 3`, `PlayStation Vita`, `Xbox Series X|S`, `Xbox One`, `Xbox 360`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, test } from 'bun:test';
import { platformKey, isSamePlatform, platformFamily, platformLabel, detectReleasePlatform, isPlatformMatch } from '../../src/shared/platform';

describe('platformKey', () => {
  test('collapses PC spellings', () => {
    for (const p of ['PC', 'pc', 'PC (Microsoft Windows)', 'Windows', 'Mac', 'Linux']) expect(platformKey(p)).toBe('pc');
  });
  test('lowercases others', () => expect(platformKey(' Nintendo Switch ')).toBe('nintendo switch'));
  test('empty', () => { expect(platformKey(undefined)).toBe(''); expect(platformKey('')).toBe(''); });
  test('isSamePlatform', () => {
    expect(isSamePlatform('PC', 'PC (Microsoft Windows)')).toBe(true);
    expect(isSamePlatform('PlayStation 4', 'PlayStation 5')).toBe(false);
  });
});

describe('platformFamily / platformLabel', () => {
  test.each([
    ['PC (Microsoft Windows)', 'pc', 'PC'], ['Nintendo Switch', 'nintendo', 'Switch'],
    ['Wii U', 'nintendo', 'Wii U'], ['PlayStation 4', 'playstation', 'PS4'],
    ['PlayStation 5', 'playstation', 'PS5'], ['Xbox Series X|S', 'xbox', 'Series X|S'],
    ['Xbox One', 'xbox', 'Xbox One'], ['Sega Saturn', 'other', 'Sega Saturn'],
  ])('%s', (name, family, label) => {
    expect(platformFamily(name)).toBe(family as any);
    expect(platformLabel(name)).toBe(label);
  });
  test('truncates long unknown names', () => expect(platformLabel('Super Long Platform Name Here')).toBe('Super Long Pla…'));
});

describe('detectReleasePlatform / isPlatformMatch (moved, unchanged)', () => {
  test('detects', () => {
    expect(detectReleasePlatform('Hades NSW-VENOM')).toBe('Nintendo Switch');
    expect(detectReleasePlatform('Bloodborne PS4-DUPLEX')).toBe('PlayStation 4');
    expect(detectReleasePlatform('Hades-RUNE')).toBeNull();
  });
  test('family match', () => {
    expect(isPlatformMatch('PC (Microsoft Windows)', 'PC')).toBe(true);
    expect(isPlatformMatch('Nintendo Switch', 'PC')).toBe(false);
  });
});
```

- [ ] **Step 2: Run them to make sure they fail.** Run `rtk bun test tests/unit/platform.test.ts`. Expected: FAIL, cannot resolve `src/shared/platform`.
- [ ] **Step 3: Implement `src/shared/platform.ts`.** Write it as described in the Interfaces block. Then delete the three members from `IndexerService` and replace `this.detectReleasePlatform` / `this.isPlatformMatch` with the imports.
- [ ] **Step 4: Run the tests.** Run `rtk bun test tests/unit/platform.test.ts tests/unit/indexer-service.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `rtk git add src/shared/platform.ts src/server/services/IndexerService.ts tests/unit/platform.test.ts && rtk git commit -m "feat(platform): shared platform key/family/label helpers"`

---

### Task 2: Per-platform Prowlarr categories (resolution + setting + API)

**Files:**
- Modify: `src/shared/categories.ts`.
  - Fix the console labels to match Prowlarr's Newznab standard. The current file mislabels them: 1090 says "PS4" but is "Other", 1130 says "Switch" but is "Wii U", 1180 says "PS5" but is "PS4", 1140 says "Series X" but is "Xbox One", 1070 says "Xbox One" but is "Xbox 360 DLC", and 1060 says "Wii U" but is "Wiiware".
  - Add `DEFAULT_PLATFORM_CATEGORIES`.
- Create: `src/server/utils/platformCategories.ts`
- Modify: `src/server/services/SettingsService.ts`. Add the key `PROWLARR_PLATFORM_CATEGORIES: 'prowlarr_platform_categories'` and the methods.
- Modify: `src/server/routes/settings.ts`. Add `'prowlarr_platform_categories'` to the dedicated-endpoint list at line ~62, plus the two routes.
- Modify: `src/web/src/api/client.ts`, next to `getCategories`.
- Test: `tests/unit/platform-categories.test.ts`

**Interfaces:**
- Consumes: `platformKey`, `platformFamily` (Task 1).
- Produces:
  - `DEFAULT_PLATFORM_CATEGORIES: Record<string, number[]>`, keyed by IGDB name:
    `{ 'PlayStation 4': [1180], 'PlayStation 3': [1080], 'PlayStation Vita': [1120], 'PlayStation 5': [1000], 'Xbox One': [1140], 'Xbox 360': [1050], 'Xbox Series X|S': [1000], 'Nintendo Switch': [1000], 'Wii U': [1130], 'Nintendo 3DS': [1110] }`
  - `resolvePlatformCategories(platform: string, overrides: Record<string, number[]> | null, pcGlobal: number[]): number[]`. Order:
    1. PC key gives `pcGlobal`.
    2. An override whose key matches by `platformKey` gives the override.
    3. A default whose key matches by `platformKey` gives the default.
    4. Otherwise `[1000]`.
  - `hasDedicatedCategory(categories: number[]): boolean`. True when any id is a console sub-category, meaning in 1001–1999 and not 1000 itself.
  - `SettingsService.getPlatformCategoryOverrides(): Promise<Record<string, number[]>>`. Returns `{}` when the setting is missing or invalid.
  - `SettingsService.setPlatformCategoryOverrides(map: Record<string, number[]>): Promise<void>`
  - `SettingsService.getProwlarrCategoriesForPlatform(platform: string): Promise<number[]>`
  - `SettingsService.getProwlarrCategoriesForPlatforms(platforms: string[]): Promise<number[]>`. Sorted, deduped union. An empty input gives `getProwlarrCategories()`.
  - `GET /api/v1/settings/categories/platforms` returns `{ success, data: { defaults: Record<string, number[]>, overrides: Record<string, number[]> } }`.
  - `PUT /api/v1/settings/categories/platforms` takes body `{ overrides: Record<string, number[]> }`, validated with zod `z.record(z.array(z.number().int()))`.
  - Web: `api.getPlatformCategories()` and `api.updatePlatformCategories(overrides)`.

- [ ] **Step 1: Write the failing tests** for the pure resolver.

```ts
import { describe, expect, test } from 'bun:test';
import { resolvePlatformCategories, hasDedicatedCategory } from '../../src/server/utils/platformCategories';

const PC = [4050];
describe('resolvePlatformCategories', () => {
  test('PC spellings use global', () => {
    expect(resolvePlatformCategories('PC', null, PC)).toEqual([4050]);
    expect(resolvePlatformCategories('PC (Microsoft Windows)', { PC: [1] }, PC)).toEqual([4050]);
  });
  test('defaults', () => {
    expect(resolvePlatformCategories('PlayStation 4', null, PC)).toEqual([1180]);
    expect(resolvePlatformCategories('Nintendo Switch', null, PC)).toEqual([1000]);
  });
  test('override wins, matched by key', () =>
    expect(resolvePlatformCategories('Nintendo Switch', { 'nintendo switch': [1000, 100030] }, PC)).toEqual([1000, 100030]));
  test('unknown console falls back to 1000', () =>
    expect(resolvePlatformCategories('Sega Saturn', {}, PC)).toEqual([1000]));
  test('falls back when map missing', () =>
    expect(resolvePlatformCategories('Xbox One', null, PC)).toEqual([1140]));
});

describe('hasDedicatedCategory', () => {
  test('1000 alone is not dedicated', () => expect(hasDedicatedCategory([1000])).toBe(false));
  test('1180 is dedicated', () => expect(hasDedicatedCategory([1000, 1180])).toBe(true));
});
```

- [ ] **Step 2: Run them to make sure they fail.** Run `rtk bun test tests/unit/platform-categories.test.ts`. Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement** the utility, the `DEFAULT_PLATFORM_CATEGORIES` export, the label fixes, the SettingsService methods (use `getCachedJSON`, `invalidateCache` and `settingsRepository.setJSON` like `getProwlarrCategories`), the two routes, and the client methods.
- [ ] **Step 4: Run** `rtk bun test tests/unit/platform-categories.test.ts tests/unit/settings-service.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(indexers): per-platform Prowlarr category resolution and setting`

---

### Task 3: Composite unique `(igdb_id, platform)` migration

**Files:**
- Create: `src/server/db/migrations/gamesPlatformUnique.ts`
- Modify: `src/server/db/index.ts`. In the `CREATE TABLE IF NOT EXISTS games` at ~line 66, change `igdb_id INTEGER NOT NULL UNIQUE` to `igdb_id INTEGER NOT NULL` and add a table constraint `UNIQUE(igdb_id, platform)`. Call the migration as the last statement of `runMigrations()`.
- Modify: `src/server/db/init.ts:17`. Make the same CREATE change.
- Modify: `src/server/db/schema.ts:32`. Drop `.unique()` from `igdbId` and add the table config `(table) => ({ igdbPlatformUnique: unique().on(table.igdbId, table.platform) })`. `unique` is already imported.
- Test: `tests/unit/migration-games-platform-unique.test.ts`

**Interfaces:**
- Produces: `migrateGamesPlatformUnique(sqlite: Database): boolean`. Returns true if it rebuilt the table, and false if it was already migrated.

**Algorithm.** Follow SQLite's documented 12-step table rebuild. The order of these steps is required.

1. **Detect.** Run `PRAGMA index_list(games)`. Find a `unique = 1` index whose `PRAGMA index_info` has exactly one column, `igdb_id`. If there is none, return false.
2. **Disable FKs.** Run `PRAGMA foreign_keys = OFF` *outside* any transaction, because the pragma is a no-op inside one. **If you skip this, `DROP TABLE games` cascades and deletes every release, history row and event.**
3. **Start the transaction.** Inside `sqlite.transaction(...)`:
   - Read `sql` for the games table from `sqlite_master`. Save every `CREATE INDEX` statement where `type='index' AND tbl_name='games' AND sql IS NOT NULL`.
   - Build the new DDL from the old one:
     - replace `CREATE TABLE games` with `CREATE TABLE games_new`, also handling the quoted forms `"games"` and `` `games` ``
     - remove `UNIQUE` from the `igdb_id` column definition
     - insert `, UNIQUE(igdb_id, platform)` before the final `)`
   - Run that DDL. Copy the rows with `INSERT INTO games_new SELECT * FROM games`. Run `DROP TABLE games` and `ALTER TABLE games_new RENAME TO games`. Re-run the saved index statements.

   Building the new DDL from the old one keeps every column that `addColumnIfMissing` added over time, without listing them.
4. **Check FKs.** After the transaction, run `PRAGMA foreign_key_check`. If it returns any rows, log an error. Then run `PRAGMA foreign_keys = ON`, in a `finally` block.

- [ ] **Step 1: Write the failing tests.** Use an in-memory `Database` with `PRAGMA foreign_keys = ON`. Create the **old** `games` DDL (copy it from `init.ts` before your change, with `igdb_id INTEGER NOT NULL UNIQUE`, a `CREATE INDEX games_status_idx ON games(status)` and one extra column added with `ALTER TABLE games ADD COLUMN slug TEXT`). Also create `releases(id, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, title TEXT)`. Seed game id 1 (igdb 100, 'PC') and one release for it.
  - `test('preserves child rows')`: after the migration, `SELECT COUNT(*) FROM releases` is 1, and game 1 still has `slug` and its other values.
  - `test('allows same igdb on another platform')`: inserting (igdb 100, 'Nintendo Switch') succeeds.
  - `test('rejects exact duplicate')`: inserting (igdb 100, 'PC') a second time throws `/UNIQUE/`.
  - `test('keeps indexes')`: `games_status_idx` exists in `sqlite_master`.
  - `test('idempotent')`: the first call returns true and the second returns false.
  - `test('restores foreign_keys')`: `PRAGMA foreign_keys` is 1 after the call.
- [ ] **Step 2: Run them to make sure they fail.** Run `rtk bun test tests/unit/migration-games-platform-unique.test.ts`. Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement** `migrateGamesPlatformUnique`, then wire it into `runMigrations()` and update the three schema sources.
- [ ] **Step 4: Run** the test file and then the full `rtk bun test`. Expected: PASS. Then copy a real DB (`cp data/gamearr.db` to the scratchpad), run `DATA_PATH=<scratch> bun -e "import('./src/server/db/index.ts')"`, and compare `SELECT COUNT(*)` for `games`, `releases`, `download_history` and `game_events` before and after. They must match.
- [ ] **Step 5: Commit.** `feat(db): unique games on (igdb_id, platform)`

---

### Task 4: Platform-aware category selection in searches

**Files:**
- Modify: `src/server/services/IndexerService.ts`:
  - `searchForGame` at ~line 33
  - `manualSearch` at ~line 89
  - `getTopTorrents` at ~line 116
- Modify: `src/server/jobs/RssSync.ts:118`
- Modify: `src/server/routes/search.ts:110-130`. `GET /search/releases` accepts an optional `platform` query param.
- Modify: `src/server/routes/indexers.ts:150`. Pass `undefined` for platform, which keeps today's behavior.
- Modify: `src/web/src/api/client.ts:797` to `manualSearchReleases(query: string, platform?: string)`, and `src/web/src/queries/search.ts` to `useManualSearchReleases(query, options?: { enabled?; minLength?; platform? })`. Add the platform to the query key in `queries/keys.ts:77` as `releases: (query: string, platform?: string)`.
- Modify: `src/web/src/pages/Search.tsx`. In the release-search tab, add a platform `<select>`: "PC" plus `KNOWN_PLATFORMS` minus the PC entries, defaulting to `'PC'`.
- Test: `tests/unit/indexer-platform-categories.test.ts`

**Interfaces:**
- Consumes: `settingsService.getProwlarrCategoriesForPlatform` and `getProwlarrCategoriesForPlatforms` (Task 2).
- Produces:
  - `IndexerService.manualSearch(query: string, platform?: string): Promise<ReleaseSearchResult[]>`. No platform means `getProwlarrCategories()`, the same as today.
  - `searchForGame(game)` uses `getProwlarrCategoriesForPlatform(game.platform)`.
  - `getTopTorrents` uses `getProwlarrCategoriesForPlatforms(platforms of gameRepository.findMonitored())`.
  - RSS uses `getProwlarrCategoriesForPlatforms(wantedGames.map(g => g.platform))`.

- [ ] **Step 1: Write the failing tests.** Use `mock.module` for `../../src/server/integrations/prowlarr/ProwlarrClient` (with `isConfigured: () => true`, and `searchReleases` capturing its params and resolving `[]`). Also mock the SettingsService module (with `getProwlarrCategoriesForPlatform: async (p) => p === 'Nintendo Switch' ? [1000] : [4050]`, `getProwlarrCategories: async () => [4050]`, and the update/patch getters). Mock `SemanticSearchService` as a no-op. Then import `indexerService`.
  - `test('searchForGame uses game platform categories')`: a game with platform `'Nintendo Switch'`, so the captured `categories` equals `[1000]`.
  - `test('manualSearch defaults to global')`: captured `[4050]`.
  - `test('manualSearch uses given platform')`: `manualSearch('hades', 'Nintendo Switch')` captures `[1000]`.
- [ ] **Step 2: Run them to make sure they fail.** Expected: the first and third tests fail.
- [ ] **Step 3: Implement** the server changes, then the web param and dropdown.
- [ ] **Step 4: Run** `rtk bun test tests/unit/indexer-platform-categories.test.ts tests/unit/routes-search.test.ts tests/unit/rss-sync.test.ts`. Expected: PASS. Typecheck web with no new errors.
- [ ] **Step 5: Commit.** `feat(indexers): search categories follow game platform`

---

### Task 5: Strict auto-grab gate and shared platform scoring

**Files:**
- Create: `src/server/utils/releasePlatform.ts`
- Modify: `src/server/services/IndexerService.ts`. In `scoreRelease`, replace the inline platform block with `platformScoreAdjustment`. `shouldAutoGrab` gains a `game` parameter and applies the gate.
- Modify: `src/server/jobs/RssSync.ts`. `scoreReleaseForGame` applies `platformScoreAdjustment` (with the same -200 / +10 and `matchConfidence = 'low'` on a mismatch). The call at line ~153 becomes `shouldAutoGrab(scoredRelease, game)`.
- Modify: `src/server/queue/handlers/searchGame.ts:39` and `src/server/services/GameService.ts:356` to pass `game`.
- Test: `tests/unit/release-platform.test.ts`

**Interfaces:**
- Consumes: `detectReleasePlatform`, `isPlatformMatch`, `platformKey` (Task 1). `hasDedicatedCategory` and `settingsService.getProwlarrCategoriesForPlatform` (Task 2).
- Produces:
  - `platformScoreAdjustment(releaseTitle: string, gamePlatform: string | null | undefined): { delta: number; mismatch: boolean }`. Behavior:
    - a detected platform that is a family mismatch gives `{ delta: -200, mismatch: true }`
    - a detected platform that matches gives `{ delta: 10, mismatch: false }`
    - no detected platform, or no game platform, gives `{ delta: 0, mismatch: false }`
  - `categoriesOverlap(releaseCats: number[], gameCats: number[]): boolean`. True if any pair is equal, or one id is a top-level parent (`id % 1000 === 0`) and the other lies in `[parent, parent + 999]`.
  - `passesPlatformAutoGrabGate(release: { title: string; categories?: number[] }, gamePlatform: string, gameCats: number[]): { ok: boolean; reason?: string }`. Rules:
    1. A PC game always gives `{ ok: true }`.
    2. If `release.categories` is non-empty and `!categoriesOverlap`, the result is `{ ok: false, reason: 'category' }`.
    3. If `!hasDedicatedCategory(gameCats)`, the title must name the game's exact platform: `detectReleasePlatform(title)` must be non-null and `platformKey(detected) === platformKey(gamePlatform)`. Otherwise the result is `{ ok: false, reason: 'title' }`.
  - `IndexerService.shouldAutoGrab(release: ScoredRelease, game: Game): Promise<boolean>`. Runs the existing score/seeders check, then the gate. A gate rejection logs at debug with the reason.

- [ ] **Step 1: Write the failing tests.**

```ts
import { describe, expect, test } from 'bun:test';
import { platformScoreAdjustment, categoriesOverlap, passesPlatformAutoGrabGate } from '../../src/server/utils/releasePlatform';

describe('platformScoreAdjustment', () => {
  test('mismatch', () => expect(platformScoreAdjustment('Hades PS4-DUPLEX', 'PC')).toEqual({ delta: -200, mismatch: true }));
  test('match', () => expect(platformScoreAdjustment('Hades NSW', 'Nintendo Switch')).toEqual({ delta: 10, mismatch: false }));
  test('none', () => expect(platformScoreAdjustment('Hades-RUNE', 'PC')).toEqual({ delta: 0, mismatch: false }));
});

describe('categoriesOverlap', () => {
  test('parent covers child', () => expect(categoriesOverlap([1180], [1000])).toBe(true));
  test('pc vs console', () => expect(categoriesOverlap([4050], [1000])).toBe(false));
  test('child vs other child', () => expect(categoriesOverlap([1140], [1180])).toBe(false));
});

describe('passesPlatformAutoGrabGate', () => {
  test('PC always ok', () => expect(passesPlatformAutoGrabGate({ title: 'Hades-RUNE', categories: [4050] }, 'PC', [4050]).ok).toBe(true));
  test('rejects PC-category release for Switch', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW', categories: [4050] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'category' }));
  test('rejects untagged release for Switch', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades-RUNE', categories: [1000] }, 'Nintendo Switch', [1000])).toEqual({ ok: false, reason: 'title' }));
  test('rejects PS4 title for PS5 (exact platform required)', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Game PS4-X', categories: [1000] }, 'PlayStation 5', [1000]).ok).toBe(false));
  test('accepts tagged Switch release', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Hades NSW-VENOM', categories: [1000] }, 'Nintendo Switch', [1000]).ok).toBe(true));
  test('dedicated category needs no title word', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX', categories: [1180] }, 'PlayStation 4', [1180]).ok).toBe(true));
  test('unknown release categories skip category check', () =>
    expect(passesPlatformAutoGrabGate({ title: 'Bloodborne-DUPLEX' }, 'PlayStation 4', [1180]).ok).toBe(true));
});
```

- [ ] **Step 2: Run them to make sure they fail.** Run `rtk bun test tests/unit/release-platform.test.ts`. Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement** `releasePlatform.ts`. Wire it into `scoreRelease`, `RssSync.scoreReleaseForGame` and `shouldAutoGrab`, and update the three callers. Leave RSS title/quality scoring as it is: the spec's "one scoring path" means the platform logic and the gates are shared, while RSS keeps its own title normalization.
- [ ] **Step 4: Run** `rtk bun test`. Expected: PASS, including the existing `indexer-service` and `rss-sync` tests. Typecheck with no new errors.
- [ ] **Step 5: Commit.** `feat(autograb): strict platform gate for console games; RSS platform scoring`

---

### Task 6: Per-platform category settings UI

**Files:**
- Create: `src/web/src/components/settings/PlatformCategoriesTable.tsx`
- Modify: `src/web/src/components/settings/IndexersTab.tsx`. Render the table below the existing `CategorySelector`.

**Interfaces:**
- Consumes: `api.getPlatformCategories` / `api.updatePlatformCategories` (Task 2), `CategorySelector`, and `platformKey` / `platformLabel` (Task 1). Get the library platforms from the existing games query (`queryKeys.games.list()`).
- Produces: none.

**Behavior:**
- Rows are the union of the `DEFAULT_PLATFORM_CATEGORIES` keys and the distinct non-PC `game.platform` values, deduped by `platformKey`. The first row is a fixed PC row that reads "Uses global categories above" and has no selector.
- Each row shows its effective list: the override if one exists, otherwise the default, otherwise `[1000]`. Editing a row writes `overrides[name]`. "Reset to default" deletes that key. Saving sends the whole overrides map.

- [ ] **Step 1: Implement the component and mount it.**
- [ ] **Step 2: Typecheck** with `rtk tsc --noEmit -p src/web`. Expected: no new errors.
- [ ] **Step 3: Check it manually** with `bun run dev:all`, then Settings → Indexers. Set Switch to `[1000, 1130]`, save, and reload. The value persists. Reset brings back `[1000]`. Then `GET /api/v1/settings/categories/platforms` shows the override.
- [ ] **Step 4: Commit.** `feat(settings): platform categories table`

---

### Task 7: Per-platform dedupe and "In library (PC)"

**Files:**
- Modify: `src/server/repositories/GameRepository.ts:116-140`. Add `findAllByIgdbId`. Leave `findByIgdbId` / `findByIgdbIds` / `existsByIgdbId` in place.
- Modify: `src/server/services/GameService.ts:263-300` and `:639-650`
- Modify: `src/server/routes/library.ts:196`
- Modify: `src/server/routes/search.ts:56-65`. Replace the direct `gameRepository` use with the service.
- Modify: `src/server/routes/discover.ts:67` and `src/server/services/CacheService.ts:26`
- Modify: `src/server/routes/steam.ts:226-229,397` and `src/server/routes/gog.ts:277-279,428`. Before building the title, igdbId and existing-game sets, filter `existingGames` to `platformKey(g.platform) === 'pc'`.
- Modify: `src/web/src/api/client.ts:225,420`, `src/web/src/components/discover/GameCard.tsx`, `src/web/src/components/discover/useDiscoverState.ts:46-111`, `src/web/src/components/discover/types.ts:47`, and `src/web/src/pages/Search.tsx` (results list)
- Test: `tests/unit/game-service-platform.test.ts`

**Interfaces:**
- Consumes: `isSamePlatform`, `platformKey`, `platformLabel` (Task 1). The composite unique (Task 3).
- Produces:
  - `GameRepository.findAllByIgdbId(igdbId: number): Promise<Game[]>`
  - `GameService.findByIgdbIdAndPlatform(igdbId: number, platform: string): Promise<Game | undefined>`. Uses `isSamePlatform`.
  - `GameService.getLibraryPlatformsByIgdbId(igdbIds?: number[]): Promise<Map<number, string[]>>`. Values are the raw stored platform names. With no argument it covers every game. This replaces `getAllIgdbIds`, so delete that.
  - `addGameFromIGDB` fetches from IGDB first, computes the final platform (with the same fallback chain), then checks `findByIgdbIdAndPlatform`. On a hit it throws `ConflictError(\`Game already exists in library for ${platformLabel(existing.platform)}\`)`.
  - Search results (`SearchResult`) gain `libraryPlatforms: string[]`, and `existingGameId` stays. `PopularGame` gains `libraryPlatforms: string[]`, and `inLibrary` stays as `libraryPlatforms.length > 0`.
  - Discover card:
    - The badge reads `In Library (PC)`, using the labels joined by `", "`.
    - The platform select and the add button stay visible while the selected platform is not in `libraryPlatforms` (compared by `platformKey`).
    - The button is hidden when every listed platform is owned.
    - `useDiscoverState` overrides become `Map<number, string[]>` (igdbId to added platforms).
  - Search page: show the same `In Library (…)` pill on each result that has a non-empty `libraryPlatforms`.

- [ ] **Step 1: Write the failing tests.** `mock.module` the GameRepository module (`findAllByIgdbId`, `create` returning its input with an id, `findAll`), the IGDB client the service imports (`getGame` returns `{ igdbId: 100, title: 'Hades', platforms: ['PC (Microsoft Windows)', 'Nintendo Switch'] }`), and SettingsService (`getSetting` returns null). Then import `gameService`.
  - `test('allows second platform')`: existing `[{ igdbId: 100, platform: 'PC (Microsoft Windows)' }]`. Adding with platform `'Nintendo Switch'` resolves.
  - `test('conflicts on same platform')`: adding `'PC (Microsoft Windows)'` rejects with `/already exists in library for PC/`.
  - `test('conflicts across PC spellings')`: existing platform `'PC'`. Adding `'PC (Microsoft Windows)'` rejects.
  - `test('getLibraryPlatformsByIgdbId groups')`: two rows for 100 give `map.get(100)` equal to both names.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement** the server side, then the web side.
- [ ] **Step 4: Run** `rtk bun test` (including `routes-search`, `routes-discover`, `routes-steam` and `routes-library`, whose fixtures may need a `libraryPlatforms` field). Typecheck both projects.
- [ ] **Step 5: Commit.** `feat(games): allow same game per platform; per-platform in-library state`

---

### Task 8: Library folder routing by platform

**Files:**
- Modify: `src/shared/platform.ts`. Add `libraryPlatformMatchRank`.
- Modify: `src/server/services/LibraryService.ts:317-331`
- Modify: `src/web/src/components/settings/LibrariesTab.tsx:269-280`. Replace the free-text input with a `<select>`.
- Test: add to `tests/unit/platform.test.ts`

**Interfaces:**
- Consumes: `platformKey`, `platformFamily`, `KNOWN_PLATFORMS` (Task 1).
- Produces:
  - `libraryPlatformMatchRank(libraryPlatform: string | null | undefined, gamePlatform: string): 0 | 1 | 2 | 3`. The ranks:
    - 3: exact string match, case-insensitive and trimmed
    - 2: same `platformKey`
    - 1: same family where the family is not `'other'`, **or** the library text is a known short label or alias of the game platform (`platformLabel(gamePlatform).toLowerCase() === lib.toLowerCase()`)
    - 0: no match, or an empty library platform
  - `getLibraryForGame(platform?: string)`. Loads `libraryRepository.findAll()`, keeps the ones where `downloadEnabled` and rank > 0, then sorts by rank descending and `priority` descending. Falls back to `getDefaultDownloadLibrary()`. `LibraryRepository.findByPlatform` becomes unused, so delete it if nothing else calls it.
  - LibrariesTab select options are "Any" (`''`) plus `KNOWN_PLATFORMS`. If the library's current value isn't in that list, it is added as an extra option, so existing values show and are kept.

- [ ] **Step 1: Write the failing tests** in `platform.test.ts`, inside `describe('libraryPlatformMatchRank')`:
  - `test('exact')`: `('Nintendo Switch','Nintendo Switch')` gives 3.
  - `test('pc key')`: `('PC','PC (Microsoft Windows)')` gives 2.
  - `test('matches short name by family')`: both `('Switch','Nintendo Switch')` and `('switch','Nintendo Switch')` give ≥ 1.
  - `test('no cross family')`: `('PlayStation 4','Nintendo Switch')` gives 0.
  - `test('empty')`: `(null,'PC')` gives 0.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement** the helper, the service and the select.
- [ ] **Step 4: Run** `rtk bun test tests/unit/platform.test.ts tests/unit/routes-libraries.test.ts`. Expected: PASS. Typecheck both projects.
- [ ] **Step 5: Commit.** `feat(libraries): route downloads by platform family; platform picker`

---

### Task 9: Platform badge in the library views

**Files:**
- Create: `src/web/src/components/PlatformBadge.tsx`
- Modify:
  - `src/web/src/components/GameCard.tsx:199`. Remove `<span>{game.platform}</span>` and render the badge `absolute bottom-2 left-2` inside the cover container. The status badge stays top-right.
  - `src/web/src/components/library/LibraryOverviewGrid.tsx:97`
  - `src/web/src/components/library/LibraryMobileView.tsx:45`. Keep the subtitle as text, and put the badge in the row values or next to the title, whichever the component allows.
  - `src/web/src/components/library/libraryColumns.tsx`. Add a `platform` column after `title` with `accessorFn: (row) => platformKey(row.platform)`, a cell that renders the badge, `filterFn: platformFilterFn` (from Task 10, so leave filterFn out until then) and `enableSorting: true` (sort by label).
  - `src/web/src/components/library/LibraryTableView.tsx:26,38`. Add `platform` class entries matching `stores`.
  - `src/web/src/components/library/useLibraryTable.ts`. Make the default column visibility include `platform: true`.

**Interfaces:**
- Consumes: `platformLabel`, `platformFamily` (Task 1).
- Produces: `PlatformBadge({ platform, className? }: { platform: string; className?: string })`. A pill with `px-2 py-0.5 rounded-full text-[11px] font-semibold text-white`, `title={platform}`, and these family colors:
  - pc: `bg-gray-900/85 border border-gray-600`
  - nintendo: `bg-red-600`
  - playstation: `bg-blue-600`
  - xbox: `bg-green-600`
  - other: `bg-gray-700`

- [ ] **Step 1: Implement the badge and apply it** to the four views.
- [ ] **Step 2: Typecheck** with `rtk tsc --noEmit -p src/web`. Expected: no new errors.
- [ ] **Step 3: Check it manually** with `bun run dev:all`:
  - posters, table, overview and mobile width all show the badge
  - a Switch game is red, PS4 is blue, PC is grey
  - the badge doesn't overlap the status badge at poster size `sm`
- [ ] **Step 4: Commit.** `feat(library): platform badge on cards, overview, mobile, table`

---

### Task 10: Platform filter and search in the library

**Files:**
- Modify:
  - `src/web/src/components/library/libraryColumns.tsx`. Add `platformFilterFn` and attach it to the `platform` column. Extend `gameGlobalFilterFn` to match `g.platform` and `platformLabel(g.platform)`.
  - `src/web/src/components/library/useLibraryFilterOptions.ts`. Add `allPlatforms`.
  - `src/web/src/components/library/FilterPopover.tsx`:
    - `ChipPicker` gets an optional `getLabel?: (v: string) => string`, used for display only.
    - Add a "Platforms" picker between the Library select and Stores, with `values` read from the `platform` column.
    - Include it in `hasAny`.
  - `src/web/src/components/library/ActiveFilterChips.tsx`. Show platform chips and count them in the total, the same way stores are done at lines 70-120.
  - `src/web/src/routes/_auth/index.tsx:21`. Add `platforms: z.string().optional()`.
  - `src/web/src/components/library/useUrlSyncedTableState.ts:39,130,149`. Parse and serialize `platforms` exactly like `stores`.
  - `src/web/src/components/library/types.ts:110`. Add `platforms: string[]` to `Filters`.
- Modify: `src/shared/platform.ts`. Add `matchesPlatformFilter` so it can be unit-tested.
- Test: add to `tests/unit/platform.test.ts`

**Interfaces:**
- Consumes: `platformKey`, `platformLabel` (Task 1). The `platform` column (Task 9).
- Produces:
  - `matchesPlatformFilter(gamePlatform: string, filterValue: string[]): boolean`. Values are platform keys, and a `"!"` prefix means exclude. The semantics match `arrayIncludesAnyFn`: any exclude match returns false, no includes returns true, otherwise any include must match.
  - `platformFilterFn: FilterFn<GameRow>` wraps it.
  - `allPlatforms: string[]` is the distinct `platformKey(g.platform)` values sorted by label. `getLabel` maps a key back to the label of the first game that has that key.

- [ ] **Step 1: Write the failing tests** inside `describe('matchesPlatformFilter')`:
  - `test('include groups PC spellings')`: `('PC (Microsoft Windows)', ['pc'])` is true.
  - `test('exclude')`: `('Nintendo Switch', ['!nintendo switch'])` is false.
  - `test('empty')`: `('PC', [])` is true.
  - `test('include miss')`: `('PlayStation 4', ['pc'])` is false.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement** the shared function, then all the UI wiring.
- [ ] **Step 4: Run** `rtk bun test tests/unit/platform.test.ts`. Expected: PASS. Typecheck web.
- [ ] **Step 5: Check it manually:**
  - The Platforms chips show PC, Switch and PS4. Click once to include and twice to exclude, which matches Stores.
  - The URL gains `platforms=` and survives a reload.
  - Typing "switch" in search narrows to Switch games.
  - The active-filter chip appears and can be removed.
- [ ] **Step 6: Commit.** `feat(library): filter and search by platform`

---

### Task 11: Docs and final verification

**Files:**
- Modify: `CLAUDE.md`, under "Important Conventions" and "Database Schema". Change "IGDB ID is unique" to "`(igdb_id, platform)` is unique". Mention `src/shared/platform.ts` and `prowlarr_platform_categories`.

- [ ] **Step 1: Update CLAUDE.md.**
- [ ] **Step 2: Run** the full `rtk bun test`. Expected: all pass. Typecheck both projects with no new errors compared to `tsc_errors.txt`.
- [ ] **Step 3: Run an end-to-end smoke test** with `bun run dev:all` and dry-run mode on:
  1. Add Hades for PC and then for Switch. Two cards appear, with badges.
  2. Trigger the search scheduler. The log shows the Switch search using `[1000]` and rejecting untagged releases with reason `title`.
  3. Discover shows Hades as "In Library (PC, Switch)".
- [ ] **Step 4: Commit.** `docs: platform support conventions`
