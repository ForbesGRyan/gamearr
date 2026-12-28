# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Gamearr is an automated game library management system following the *arr ecosystem pattern (like Radarr/Sonarr). It monitors, downloads, and organizes PC games automatically using IGDB for metadata, Prowlarr for torrent indexing, and qBittorrent for downloads.

**Tech Stack:**
- Runtime: Bun 1.x
- Backend: Hono 4.x framework with TypeScript
- Database: SQLite with Drizzle ORM
- Frontend: React 19 (with React Compiler) + Vite 8 + Tailwind 4 + TanStack Router/Query/Table
- Build: Single binary compilation via Bun

## Essential Commands

### Development
```bash
# Start both frontend and backend (recommended)
bun run dev:all

# Or start manually in separate terminals:
bun dev              # Backend on :8484
bun dev:web          # Frontend on :3000

# Database operations
bun run db:push      # Push schema changes
bun run db:studio    # Open Drizzle Studio
```

### Production Build
```bash
bun run build        # Builds frontend and compiles to ./gamearr binary
./gamearr            # Run production binary (serves on :8484)
```

### Environment Setup
Copy `.env.example` to `.env` and configure:
- IGDB credentials (from Twitch Developer Console)
- Prowlarr URL and API key
- qBittorrent connection details
- Library path for organized downloads

## Architecture Patterns

### Service Layer Architecture
The backend uses a strict layered architecture:
- **Routes** (`src/server/routes/`) - Handle HTTP requests/responses only
- **Services** (`src/server/services/`) - Business logic and external API integration
- **Repositories** (`src/server/repositories/`) - Database access layer
- **Integrations** (`src/server/integrations/`) - External API clients (IGDB, Prowlarr, qBittorrent)

**Critical Rule:** Routes should NEVER access the database directly. Always go through repositories.

### Integration Clients
External services use dedicated client classes:
- **IGDBClient** - Handles OAuth token refresh automatically, caches tokens
- **ProwlarrClient** - Searches torrents, supports category filtering
- **QBittorrentClient** - Manages authentication, torrent operations

All clients implement connection testing and return consistent error formats.

### Database Schema
Three core tables with cascade deletes:
- `games` - Game metadata (`(igdb_id, platform)` is unique, so one IGDB game can be tracked once per platform)
- `releases` - Torrent releases linked to games
- `download_history` - Download tracking linked to games and releases

Status flow: Game status changes from `wanted` → `downloading` → `downloaded` as downloads complete.

The `games` unique key was rebuilt by `src/server/db/migrations/gamesPlatformUnique.ts`.

### Background Jobs
- **DownloadMonitor** (`src/server/jobs/DownloadMonitor.ts`) - Syncs qBittorrent status every 30s
  - Updates game/release status based on download progress
  - Marks games as "downloaded" when torrents complete

### Settings Management
Settings stored as key-value pairs in database with JSON values. The `SettingsService` provides type-safe getters/setters. Settings keys defined in `SETTINGS_KEYS` constant.

Common settings:
- `prowlarr_url`, `prowlarr_api_key`
- `qbittorrent_host`, `qbittorrent_username`, `qbittorrent_password`
- `igdb_client_id`, `igdb_client_secret`
- `prowlarr_categories` (array of category IDs; PC uses this)
- `prowlarr_platform_categories` (JSON map of IGDB platform name → category IDs; defaults in `DEFAULT_PLATFORM_CATEGORIES` in `src/shared/categories.ts`, resolution in `src/server/utils/platformCategories.ts`)
- `qbittorrent_category` (download category filter)
- `library_path` (for file organization and scanning)

### Frontend State Management
React components use standard hooks without a global state library:
- API calls through `src/web/src/api/client.ts` (centralized fetch wrapper)
- Component-level state with useState
- Data refetching via callbacks (e.g., `onGameAdded` triggers `loadGames()`)

### Library Folder Matching
The `FileService` scans library folders and parses names using pattern `{Title} ({Year})`:
- `scanLibrary()` returns folders with parsed metadata
- Matches folders to existing games in database
- Unmatched folders can be manually linked via `MatchFolderModal`
- Matched games automatically set to "downloaded" status

### API Response Format
All API endpoints return consistent format:
```typescript
{
  success: boolean;
  data?: T;
  error?: string;
}
```

### Quality Scoring
`IndexerService.scoreRelease()` ranks torrents based on:
- Preferred terms (GOG, DRM-Free, Scene) add points
- High seeders improve score
- Suspicious patterns (low seeders, wrong size) subtract points
- Used for automatic release selection
- Auto-grab for non-PC games requires positive platform evidence: a dedicated category equal to the game's, or the exact platform in the title (`src/server/utils/releasePlatform.ts`). Manual search is unfiltered.

## Project Structure Notes

### Key Files
- `src/server/index.ts` - Hono app entry point, route registration, job startup
- `src/server/db/schema.ts` - All database tables and type exports
- `src/web/src/App.tsx` - React Router setup, navigation
- `docs/PRODUCT_PLAN.md` - Complete development roadmap and implementation status

### Phase Status
All 7 MVP phases are complete, plus extended features:
- ✅ Phase 1: Foundation
- ✅ Phase 2: IGDB metadata
- ✅ Phase 3: Prowlarr integration with category filtering
- ✅ Phase 4: qBittorrent downloads
- ✅ Phase 5: Library scanning and folder matching
- ✅ Phase 6: RSS automation (SearchScheduler, RssSync jobs)
- ✅ Phase 7: Polish & settings (comprehensive Settings UI, health checks)

Extended features beyond MVP: Multi-library support, Steam/GOG import, Discord notifications, update checking, semantic search, game events tracking.

### Important Conventions
- All timestamps stored as Unix epoch integers (Drizzle `mode: 'timestamp'`)
- Game status enum: `'wanted' | 'downloading' | 'downloaded'`
- Release status enum: `'pending' | 'downloading' | 'completed' | 'failed'`
- Game dedupe compares `(igdbId, platformKey(platform))`, so all PC spellings count as one platform. The DB unique constraint is `(igdb_id, platform)`.
- Platform logic lives in `src/shared/platform.ts` (platformKey/family/label, release-title detection, library match rank, filter), shared by server and web.
- Platform values are raw IGDB names and are never rewritten.
- Library routing: `pickLibraryForPlatform` (shared) sends downloads to the library whose platform best matches via `libraryPlatformMatchRank` (exact > key or short alias like "PS3" > family name like "PlayStation"). A library for one console never takes a sibling console. With no match, any game goes to a catch-all library (no platform set); PC games may also use a library not tagged with a console; otherwise the game stays unassigned (Settings → Libraries warns about such platforms).
- File paths stored as strings, no validation (assumes valid paths from settings)

## Common Workflows

### Adding a New Integration
1. Create client in `src/server/integrations/{service}/`
2. Add client initialization and config to service layer
3. Store credentials in settings table via `SettingsService`
4. Add UI inputs in `src/web/src/pages/Settings.tsx`
5. Test connection method required for settings validation

### Adding a New API Endpoint
1. Add route handler in `src/server/routes/{resource}.ts`
2. Implement business logic in corresponding service
3. Add method to `src/web/src/api/client.ts`
4. Use in React component with error handling

### Adding Background Job
1. Create job class in `src/server/jobs/`
2. Start job in `src/server/index.ts` after server initialization
3. Use cron for scheduling or setInterval for polling
4. Include comprehensive error logging

## Development Tips

### File Organization
User sets `library_path` in settings. FileService.scanLibrary() reads this path and returns folder information with automatic matching against database games.

### Category Filtering
Prowlarr categories are loaded from `/api/indexer/categories` and stored as array of category IDs. UI uses `CategorySelector` component for multi-select. QBittorrent category is separate (single string) and filters which downloads appear in Activity page.

### Testing Connections
Each integration client has a `testConnection()` method. Settings page calls these on save to validate credentials before storing.

### Database Migrations
Use Drizzle Kit for schema changes:
```bash
bun run db:push  # Push changes (development)
```
Production migrations managed through Drizzle migrations folder.

