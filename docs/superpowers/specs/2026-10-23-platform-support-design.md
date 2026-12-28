# Platform Support Design

Date: 2026-10-23
Source: GitHub issue #11 ("ability to add/search platform specific", opened by ramonskie)

## Intent

Gamearr grew up PC-first. Users also want to manage console games (Switch, PlayStation, Xbox) with it. The issue asks for three things:

1. When adding a game, pick the platform you want it for ("I only want it for Switch or Xbox").
2. See platform badges in the library.
3. Search and filter the library by platform ("show only PS4 titles"), which also makes finding updates and DLC for a given platform easier.

Ryan decided console games should be first-class, not a side feature. The platform you pick must **steer what Gamearr searches for and downloads**. A platform that is only a label would quietly break the request, because a Switch game would still grab PC releases.

## Decisions made

- **One platform per game entry.** A `games` row tracks exactly one platform, as it does today. Wanting the same game on two platforms means two entries, shown as two separate cards in the library (for example Hades/PC and Hades/Switch).
- **No per-platform status.** Each entry keeps the single `wanted → downloading → downloaded` status it has now.
- **Library card:** the platform moves from grey text under the title to a colored pill badge on the bottom-left of the cover (mockup approved).
- **Library filter:** a new "Platforms" row in `FilterPopover` using the existing include/exclude `ChipPicker`, built from platforms present in the library (mockup approved).
- **Prowlarr categories per platform:** each platform maps to its own Prowlarr category list, chosen from the game's platform at search time. Defaults are pre-filled. PC keeps the existing global `prowlarr_categories` list, so current setups behave the same. The map is editable in Settings → Indexers as a table with one row per platform.

## Goals

- Add any IGDB game for any of its platforms, including a second platform for a game already in the library.
- Library shows a platform badge per card and can be filtered by platform.
- Release search, automatic search (SearchScheduler) and RSS matching only look in categories relevant to the game's platform.
- Console games never auto-grab a release without positive evidence that it is for their platform.
- Downloads land in the library for the game's platform, even when names differ ("Switch" vs "Nintendo Switch").
- Existing PC-only users see no behavior change after upgrading.

## Non-goals

- Per-platform status on a single card, or one card holding several platforms.
- Emulator integration, ROM organisation conventions, or console-specific file handling beyond what libraries already do.
- Changing how Steam/GOG imports work (they remain PC).

## Anti-goals

- A platform pick that is cosmetic. If a Switch game can still auto-grab a PC release, the feature has failed.
- Breaking existing libraries, URLs, or download routing for PC users.

## What already exists (do not rebuild)

- `games.platform` (TEXT NOT NULL) stores the IGDB platform name, e.g. `"PC (Microsoft Windows)"`, `"Nintendo Switch"`, `"PlayStation 4"`.
- `POST /api/v1/games` accepts `platform`. `GameService.addGameFromIGDB` falls back to `pickPreferredPlatform` (PC first).
- Search page (`src/web/src/pages/Search.tsx`), Discover cards, `ImportDownloadModal` and `MatchFolderModal` already show a platform dropdown when IGDB lists more than one platform.
- Game detail lets the user edit platform (`GameInfoSection.tsx`).
- `IndexerService.scoreRelease` detects the platform from the release title (`PLATFORM_INDICATORS`) and applies -200 for a mismatched family and +10 for a match.
- Libraries have an optional `platform`. `LibraryService.getLibraryForGame(platform)` routes downloads to a matching library.
- Detail URLs are `/game/$platform/$slug`, and `GameService.findByPlatformAndSlug` already disambiguates the same title across platforms.

## Required changes

### 1. Allow the same IGDB game once per platform

- Replace the `UNIQUE` on `games.igdb_id` with a composite unique on `(igdb_id, platform)`.
  - Update `schema.ts` (`unique().on(...)`), the `CREATE TABLE` in `src/server/db/index.ts` / `init.ts`, and add a runtime migration in `runMigrations()`.
  - SQLite cannot drop a column constraint, so the migration rebuilds the table (create `games_new`, copy, drop, rename), following the existing `game_events_new` rebuild pattern in the same file. It must preserve all columns, indexes, and FK references from `releases`, `download_history`, `game_stores`, `game_folders`, etc. It must be idempotent: detect the old constraint via `sqlite_master` SQL or `PRAGMA index_list`.
- Duplicate checks keyed on `igdbId` alone become `(igdbId, platform)`:
  - `GameService.addGameFromIGDB`, so the conflict only fires when that platform is already tracked.
  - `GameRepository.findByIgdbId` / `existsByIgdbId`: add platform-aware variants and keep the old ones only where "any platform" is really meant.
  - `GameService.getAllIgdbIds`, used to mark "In library" on search and discover results. It should return per-platform membership so a game owned on PC can still be added for Switch. The UI should show "In library (PC)" and still allow adding other platforms.
  - `routes/library.ts` folder-match flow: match an existing game only if igdbId **and** chosen platform match. Otherwise create a new entry.
  - Steam/GOG import routes dedupe against PC entries only.

### 2. Platform badge on library cards

- `GameCard.tsx`: remove the platform text from the info row and render a pill badge bottom-left over the cover.
- Short label and color come from a shared helper (new `src/web/src/utils/platform.ts` exports, beside `pickPreferredPlatform`):
  - PC / Windows / Mac / Linux → "PC" (or "Mac"/"Linux"), neutral grey
  - Nintendo family → red (`Nintendo Switch` → "Switch")
  - PlayStation family → blue (`PlayStation 4` → "PS4", `PlayStation 5` → "PS5")
  - Xbox family → green (`Xbox One`, `Xbox Series X|S` → "Series X|S")
  - Anything else → grey, IGDB name truncated
- Apply the same badge in `LibraryOverviewGrid`, `LibraryMobileView` and the table view's platform column (add the column if missing) so platform reads the same everywhere.

### 3. Platform filter in the library

- Add a `platform` column filter in `useLibraryTable` / `libraryColumns`, using the same include/exclude semantics (`"!X"` for exclude) as `stores`.
- `FilterPopover`: new "Platforms" `ChipPicker` placed between Monitored/Library and Stores, options built from distinct `game.platform` values (displayed by short label, filtered by full value).
- Include `platform` in the free-text library search match so typing "switch" works.
- Filter state persists the same way the other filters do today.

### 4. Per-platform Prowlarr categories

- New setting `prowlarr_platform_categories`: JSON map `{ [platformKey: string]: number[] }`, exposed via `SettingsService.getProwlarrCategoriesForPlatform(platform)`.
- Resolution order for a game's platform:
  1. Exact match on the IGDB platform name in the map
  2. Platform family default (see table below)
  3. If PC family: the existing global `prowlarr_categories`
  4. Otherwise: `[1000]` (Console)
- Default map (builder's call: verify against Prowlarr's standard Newznab IDs):

  | Platform | Categories |
  |---|---|
  | PC family | existing `prowlarr_categories` (unchanged) |
  | PlayStation 4 | 1180 |
  | PlayStation 3 | 1080 |
  | PlayStation Vita | 1120 |
  | PlayStation 5 | 1000 (no standard ID) |
  | Xbox One | 1140 |
  | Xbox 360 | 1050 |
  | Xbox Series X\|S | 1000 (no standard ID) |
  | Nintendo Switch | 1000 (no standard ID) |
  | Wii U | 1130 |
  | Nintendo 3DS | 1110 |

- Callers:
  - `IndexerService.searchForGame` (around line 33), used by SearchScheduler, UpdateService and GameService, uses the game's platform.
  - `IndexerService.manualSearch(query)` (around line 89) has no game. It is called from `routes/search.ts` and `routes/indexers.ts`. It takes an optional `platform` param, and the manual release search UI gets a platform dropdown defaulting to PC. No platform given means the PC/global list, the same as today.
  - `IndexerService` latest-releases fetch (around line 116) and `RssSync` (line 118) are not tied to one game. They should search the **union** of categories across platforms of monitored games, then rely on existing matching and scoring. This is the builder's call on exact implementation.
- The existing title-based platform penalty stays. It is what filters PC/PS releases out of the broad 1000 bucket for Switch, PS5 and Series X|S.
- Settings → Indexers: below the current category selector, add a "Platform categories" table. Rows are the platforms present in the library plus the defaults above. Each row has a category multi-select (reuse `CategorySelector`) and a "reset to default" action. PC row shows "Uses global categories above" and is not editable here.

### 5. Strict auto-grab for console games

Categories alone don't stop wrong-platform grabs. Switch, PS5 and Series X|S fall back to the broad 1000 bucket, and untagged PC scene releases carry no platform word, so the title penalty misses them. Auto-grab (SearchScheduler and RSS) gets stricter for non-PC games. Manual grabs stay as they are, because the user is choosing.

- **Category-overlap gate:** for a non-PC game, reject a release when its Prowlarr `categories` (already parsed in `ProwlarrClient`) are known and don't overlap the game's platform category list. PC games skip this gate.
- **Required title evidence:** for platforms with no dedicated category (Switch, PS5, Series X|S, and any non-PC platform resolving to `[1000]`), auto-grab requires `detectReleasePlatform` to find a matching platform in the title. A release with no platform word is not auto-grabbed. It still shows in manual search results.
- **One scoring path:** `RssSync.scoreReleaseForGame` is a separate copy with no platform logic. Route RSS through the same platform-aware scoring and gates as `IndexerService.scoreRelease`, so RSS and scheduled search can't disagree.
- PC behavior stays the same: no new gate, same scoring.

### 6. Library folder routing by platform family

`LibraryService.getLibraryForGame(platform)` uses an exact string match against free-text `libraries.platform`. A library set to "Switch" never matches "Nintendo Switch".

- Match by normalized platform key first (see PC normalization below), then by family. Exact match still wins when it exists.
- Settings → Libraries: replace the free-text platform input with a picker of IGDB platform names plus "Any". Existing free-text values keep working because they go through the same normalized matching.
- Games with no matching library fall back to the default library, as they do today.

### PC normalization

PC strings are inconsistent today. Steam, GOG and folder-match write `"PC"`, and IGDB adds write `"PC (Microsoft Windows)"`. One shared `platformKey(platform)` helper (server, with a frontend mirror) maps `PC`, `PC (Microsoft Windows)`, `Mac` and `Linux` to the key `pc`, and every other platform to its lowercased IGDB name.

- The duplicate check (`addGameFromIGDB`, folder-match, Steam/GOG) compares `(igdbId, platformKey)`, so a PC game can't be added twice under two PC spellings.
- The composite DB unique stays on raw `(igdb_id, platform)` as a backstop. The service-level check is the real guard. Stored values are not rewritten.
- The library filter groups PC spellings under one "PC" chip.

## Constraints

- Follow the layering rule: routes → services → repositories, no DB access from routes.
- Migration runs automatically at startup in `runMigrations()` and is safe to re-run.
- API responses keep `{ success, data?, error? }`.
- Platform values remain IGDB platform names. Do not introduce a separate platform enum or table.

## Left to the builder

- Exact Tailwind classes and badge sizing (match existing status badge style).
- Whether the short-label helper lives in `utils/platform.ts` or a new `utils/platformBadge.ts`.
- RSS/latest-releases union strategy details and any caching.
- Test coverage approach: at minimum unit tests for category resolution, `isPlatformMatch` edge cases, and the migration on a DB with existing games.

## Calls made by Claude (not explicitly discussed)

- Composite unique `(igdb_id, platform)` rather than removing uniqueness entirely.
- Category map keyed by IGDB platform name with family fallback, and non-PC unknowns falling back to Console (1000).
- RSS and latest-releases use the union of categories across monitored games' platforms.
- Badge colors by family: PC grey, Nintendo red, PlayStation blue, Xbox green.
- "In library" marker on search results becomes per-platform.
- PC spellings (`PC`, `PC (Microsoft Windows)`, Mac, Linux) count as one platform for duplicate checks, via a normalized key. Stored values are not rewritten.
- Manual release search gets a platform dropdown that defaults to PC.
- Strict gates apply to auto-grab only. Manual search still shows everything, ranked.
