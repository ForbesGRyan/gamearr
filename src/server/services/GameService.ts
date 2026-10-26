import { gameRepository, type PaginationParams, type PaginatedResult } from '../repositories/GameRepository';
import { releaseRepository } from '../repositories/ReleaseRepository';
import { downloadHistoryRepository } from '../repositories/DownloadHistoryRepository';
import { gameStoreRepository } from '../repositories/GameStoreRepository';
import { gameFolderRepository } from '../repositories/GameFolderRepository';
import { gameEventRepository } from '../repositories/GameEventRepository';
import { igdbClient } from '../integrations/igdb/IGDBClient';
import { indexerService } from './IndexerService';
import { downloadService } from './DownloadService';
import { settingsService } from './SettingsService';
import { semanticSearchService } from './SemanticSearchService';
import { imageCacheService } from './ImageCacheService';
import { prowlarrClient } from '../integrations/prowlarr/ProwlarrClient';
import type { Game, NewGame, Release, DownloadHistory } from '../db/schema';
import type { GameSearchResult } from '../integrations/igdb/types';
import type { GameWithStores, GameStoreInfo, GameFolderInfo } from '../../shared/types';
import { logger } from '../utils/logger';
import { isSamePlatform, platformKey, platformLabel, platformSlug, libraryPlatformMatchRank, pickPreferredPlatform } from '../../shared/platform';
import { libraryService } from './LibraryService';
import { NotConfiguredError, NotFoundError, ConflictError } from '../utils/errors';

export class GameService {
  /**
   * Normalize search query for better fuzzy matching
   * Handles: periods, underscores, multiple spaces, etc.
   */
  private normalizeSearchQuery(query: string): string {
    return query
      .replace(/[._-]/g, ' ')      // Replace periods, underscores, hyphens with spaces
      .replace(/\s+/g, ' ')         // Collapse multiple spaces into one
      .trim();                       // Remove leading/trailing whitespace
  }

  /**
   * Generate alternative search queries by expanding/contracting common word variations
   * This helps find games when IGDB's text search doesn't match due to naming differences
   */
  private generateSearchVariations(query: string): string[] {
    const variations: string[] = [];

    // Common word expansions/contractions (bidirectional)
    const wordMappings: [RegExp, string, RegExp, string][] = [
      // [pattern1, replacement1, pattern2, replacement2] - tries both directions
      [/\bBrothers\b/gi, 'Bros', /\bBros\.?\b/gi, 'Brothers'],
      [/\bversus\b/gi, 'vs', /\bvs\.?\b/gi, 'versus'],
      [/\band\b/gi, '&', /\s*&\s*/g, ' and '],
      [/\bMister\b/gi, 'Mr', /\bMr\.?\b/gi, 'Mister'],
      [/\bDoctor\b/gi, 'Dr', /\bDr\.?\b/gi, 'Doctor'],
      [/\bSaint\b/gi, 'St', /\bSt\.?\b/gi, 'Saint'],
      [/\bMount\b/gi, 'Mt', /\bMt\.?\b/gi, 'Mount'],
      [/\bNumber\b/gi, '#', /\s*#\s*/g, ' Number '],
      [/\bPart\b/gi, 'Pt', /\bPt\.?\b/gi, 'Part'],
    ];

    // Try each mapping in both directions
    for (const [pattern1, replace1, pattern2, replace2] of wordMappings) {
      if (pattern1.test(query)) {
        const variation = query.replace(pattern1, replace1).replace(/\s+/g, ' ').trim();
        if (variation !== query && !variations.includes(variation)) {
          variations.push(variation);
        }
      }
      if (pattern2.test(query)) {
        const variation = query.replace(pattern2, replace2).replace(/\s+/g, ' ').trim();
        if (variation !== query && !variations.includes(variation)) {
          variations.push(variation);
        }
      }
    }

    // Roman numeral conversions
    const romanToArabic: [RegExp, string][] = [
      [/\bII\b/g, '2'], [/\bIII\b/g, '3'], [/\bIV\b/g, '4'],
      [/\bV\b/g, '5'], [/\bVI\b/g, '6'], [/\bVII\b/g, '7'],
      [/\bVIII\b/g, '8'], [/\bIX\b/g, '9'], [/\bX\b/g, '10'],
    ];
    const arabicToRoman: [RegExp, string][] = [
      [/\b2\b/g, 'II'], [/\b3\b/g, 'III'], [/\b4\b/g, 'IV'],
      [/\b5\b/g, 'V'], [/\b6\b/g, 'VI'], [/\b7\b/g, 'VII'],
      [/\b8\b/g, 'VIII'], [/\b9\b/g, 'IX'], [/\b10\b/g, 'X'],
    ];

    for (const [pattern, replacement] of romanToArabic) {
      if (pattern.test(query)) {
        const variation = query.replace(pattern, replacement);
        if (!variations.includes(variation)) {
          variations.push(variation);
        }
      }
    }
    for (const [pattern, replacement] of arabicToRoman) {
      if (pattern.test(query)) {
        const variation = query.replace(pattern, replacement);
        if (!variations.includes(variation)) {
          variations.push(variation);
        }
      }
    }

    return variations;
  }

  /**
   * Search for games on IGDB
   * Results are re-ranked using semantic similarity for better relevance
   * If no results found, tries alternative query variations (Brothers↔Bros, etc.)
   */
  async searchIGDB(query: string): Promise<GameSearchResult[]> {
    if (!igdbClient.isConfigured()) {
      throw new NotConfiguredError('IGDB');
    }

    // Normalize query for better fuzzy matching
    const normalizedQuery = this.normalizeSearchQuery(query);
    logger.info(`Searching IGDB: "${query}" → normalized: "${normalizedQuery}"`);

    let results = await igdbClient.searchGames({ search: normalizedQuery, limit: 20 });

    // If no results, try alternative query variations
    if (results.length === 0) {
      const variations = this.generateSearchVariations(normalizedQuery);
      for (const variation of variations) {
        logger.info(`No results, trying variation: "${variation}"`);
        results = await igdbClient.searchGames({ search: variation, limit: 20 });
        if (results.length > 0) {
          logger.info(`Found ${results.length} results with variation: "${variation}"`);
          break;
        }
      }
    }

    // Re-rank results using semantic similarity
    if (results.length > 1) {
      try {
        return await semanticSearchService.rerankIGDBResults(query, results);
      } catch (error) {
        logger.warn('Semantic re-ranking failed, returning original order:', error);
        return results;
      }
    }

    return results;
  }

  /**
   * Enrich a single game with its stores and folders
   */
  private enrichGame(game: Game, storesInfo: GameStoreInfo[], foldersInfo: GameFolderInfo[]): GameWithStores {
    return {
      ...game,
      stores: storesInfo,
      folders: foldersInfo,
    };
  }

  /**
   * Enrich a single game with stores (fetches folders automatically)
   */
  private async enrichGameWithStores(game: Game, storesInfo: GameStoreInfo[]): Promise<GameWithStores> {
    const foldersInfo = await gameFolderRepository.getFoldersForGame(game.id);
    return this.enrichGame(game, storesInfo, foldersInfo);
  }

  /**
   * Enrich multiple games with their stores and folders (batch operation)
   */
  private async enrichGames(games: Game[]): Promise<GameWithStores[]> {
    if (games.length === 0) {
      return [];
    }

    const gameIds = games.map(g => g.id);

    // Fetch stores and folders in parallel
    const [storeMap, folderMap] = await Promise.all([
      gameStoreRepository.getStoreInfoForGames(gameIds),
      gameFolderRepository.getFoldersForGames(gameIds),
    ]);

    return games.map(game => ({
      ...game,
      stores: storeMap.get(game.id) || [],
      folders: (folderMap.get(game.id) || []).map(f => ({
        id: f.id,
        folderPath: f.folderPath,
        version: f.version,
        quality: f.quality,
        isPrimary: f.isPrimary,
        addedAt: f.addedAt,
      })),
    }));
  }

  /**
   * Get all games from library (non-paginated)
   */
  async getAllGames(): Promise<GameWithStores[]> {
    const games = await gameRepository.findAll();
    return this.enrichGames(games);
  }

  /**
   * Get games with pagination
   */
  async getGamesPaginated(params: PaginationParams = {}): Promise<PaginatedResult<GameWithStores>> {
    const result = await gameRepository.findAllPaginated(params);
    const enrichedItems = await this.enrichGames(result.items);
    return {
      ...result,
      items: enrichedItems,
    };
  }

  /**
   * Get games filtered by store slug
   * Returns only games that have a record in gameStores for the specified store
   */
  async getGamesByStore(storeSlug: string): Promise<GameWithStores[]> {
    const store = await gameStoreRepository.getStoreBySlug(storeSlug);
    if (!store) {
      // If store doesn't exist, return empty array
      return [];
    }
    const games = await gameStoreRepository.getGamesForStore(store.id);
    return this.enrichGames(games);
  }

  /**
   * Get game by ID
   */
  async getGameById(id: number): Promise<GameWithStores | undefined> {
    const game = await gameRepository.findById(id);
    if (!game) {
      return undefined;
    }
    const [storesInfo, folders] = await Promise.all([
      gameStoreRepository.getStoreInfoForGame(id),
      gameFolderRepository.getFoldersForGame(id),
    ]);
    const foldersInfo: GameFolderInfo[] = folders.map(f => ({
      id: f.id,
      folderPath: f.folderPath,
      version: f.version,
      quality: f.quality,
      isPrimary: f.isPrimary,
      addedAt: f.addedAt,
    }));
    return this.enrichGame(game, storesInfo, foldersInfo);
  }

  /**
   * Get monitored games
   */
  async getMonitoredGames(): Promise<GameWithStores[]> {
    const games = await gameRepository.findMonitored();
    return this.enrichGames(games);
  }

  /**
   * Add a game to the library from IGDB
   * If store is specified, assumes user owns the game (status: downloaded, monitored: false)
   * If no store, assumes user wants to download it (status: wanted, monitored: true)
   * libraryId can be specified to assign the game to a specific library
   */
  async addGameFromIGDB(igdbId: number, monitored: boolean = true, store?: string | null, libraryId?: number, status?: 'wanted' | 'downloading' | 'downloaded', platform?: string): Promise<Game> {
    // Fetch game details from IGDB
    const igdbGame = await igdbClient.getGame(igdbId);
    if (!igdbGame) {
      throw new NotFoundError('IGDB game', igdbId);
    }

    // Check if this game already exists for the same platform
    const finalPlatform = platform || this.pickPreferredPlatform(igdbGame.platforms) || 'PC';
    const existing = await this.findByIgdbIdAndPlatform(igdbId, finalPlatform);
    if (existing) {
      throw new ConflictError(`Game already exists in library for ${platformLabel(existing.platform)}`);
    }

    logger.info(`Adding game to library: ${igdbGame.title}`);

    // Determine status: explicit status > store-based status > default 'wanted'
    const hasStore = !!store;
    const gameStatus = status || (hasStore ? 'downloaded' : 'wanted');
    // If status is 'downloaded' or store is set, default monitored to false
    const shouldMonitor = (status === 'downloaded' || hasStore) ? false : monitored;

    if (hasStore) {
      logger.info(`Game has store (${store}) - setting status to 'downloaded' and monitored to false`);
    }

    // Get the default update policy from settings
    const defaultUpdatePolicy = await settingsService.getSetting('default_update_policy') as 'notify' | 'auto' | 'ignore' | null;

    // Create new game entry with metadata
    const newGame: NewGame = {
      igdbId: igdbGame.igdbId,
      title: igdbGame.title,
      slug: this.generateSlug(igdbGame.title),
      year: igdbGame.year,
      platform: finalPlatform,
      store: store || null,
      monitored: shouldMonitor,
      status: gameStatus,
      coverUrl: igdbGame.coverUrl,
      folderPath: null,
      libraryId: libraryId || null,
      updatePolicy: defaultUpdatePolicy || 'notify',
      // Metadata from IGDB
      summary: igdbGame.summary || null,
      genres: igdbGame.genres ? JSON.stringify(igdbGame.genres) : null,
      totalRating: igdbGame.totalRating || null,
      developer: igdbGame.developer || null,
      publisher: igdbGame.publisher || null,
      gameModes: igdbGame.gameModes ? JSON.stringify(igdbGame.gameModes) : null,
      similarGames: igdbGame.similarGames
        ? JSON.stringify(igdbGame.similarGames)
        : null,
    };

    const game = await gameRepository.create(newGame);

    logger.info(`Game added successfully: ${game.title} (ID: ${game.id}, Status: ${gameStatus})`);

    // If the game is wanted and monitored, trigger an immediate search (fire and forget)
    if (game.status === 'wanted' && game.monitored) {
      this.triggerAutoSearch(game).catch((err) => {
        logger.error(`Auto-search failed for ${game.title}:`, err);
      });
    }

    return game;
  }

  /**
   * Trigger an immediate search for a game and auto-grab if criteria are met
   * This is called asynchronously after adding a new game
   */
  private async triggerAutoSearch(game: Game): Promise<void> {
    // Check if Prowlarr is configured
    if (!prowlarrClient.isConfigured()) {
      logger.debug(`Skipping auto-search for ${game.title}: Prowlarr not configured`);
      return;
    }

    logger.info(`Triggering immediate search for newly added game: ${game.title}`);

    try {
      // Search for releases
      const releases = await indexerService.searchForGame(game);

      if (releases.length === 0) {
        logger.info(`No releases found for ${game.title}`);
        return;
      }

      // Find the best release that meets auto-grab criteria
      let bestRelease = null;
      for (const release of releases) {
        if (await indexerService.shouldAutoGrab(release, game)) {
          bestRelease = release;
          break;
        }
      }

      if (!bestRelease) {
        logger.info(
          `No releases meet auto-grab criteria for ${game.title} (best score: ${releases[0]?.score || 0})`
        );
        return;
      }

      logger.info(
        `Auto-grabbing release for ${game.title}: ${bestRelease.title} (score: ${bestRelease.score})`
      );

      // Grab the release
      await downloadService.grabRelease(game.id, bestRelease);
      logger.info(`Successfully auto-grabbed ${bestRelease.title} for ${game.title}`);
    } catch (error) {
      logger.error(`Error during auto-search for ${game.title}:`, error);
    }
  }

  /**
   * Update game
   */
  async updateGame(id: number, updates: Partial<NewGame>): Promise<GameWithStores> {
    if (updates.platform !== undefined || updates.igdbId !== undefined) {
      const current = await gameRepository.findById(id);
      if (!current) {
        throw new NotFoundError('Game', id);
      }
      await this.assertNoPlatformConflict(
        id,
        updates.igdbId ?? current.igdbId,
        updates.platform ?? current.platform
      );
    }

    const game = await gameRepository.update(id, updates);
    if (!game) {
      throw new NotFoundError('Game', id);
    }
    const storesInfo = await gameStoreRepository.getStoreInfoForGame(id);
    return this.enrichGameWithStores(game, storesInfo);
  }

  /**
   * Throw ConflictError if another library entry already tracks this (igdbId, platform)
   * (PC-family spellings count as the same platform). The row itself is excluded.
   */
  private async assertNoPlatformConflict(id: number, igdbId: number, platform: string): Promise<void> {
    const rows = await gameRepository.findAllByIgdbId(igdbId);
    const clash = rows.find(g => g.id !== id && isSamePlatform(g.platform, platform));
    if (clash) {
      throw new ConflictError(`Game already exists in library for ${platformLabel(clash.platform)}`);
    }
  }

  /**
   * Toggle game monitored status
   */
  async toggleMonitored(id: number): Promise<GameWithStores> {
    const game = await gameRepository.findById(id);
    if (!game) {
      throw new NotFoundError('Game', id);
    }

    return this.updateGame(id, { monitored: !game.monitored });
  }

  /**
   * Delete game from library
   */
  async deleteGame(id: number): Promise<void> {
    const deleted = await gameRepository.delete(id);
    if (!deleted) {
      throw new NotFoundError('Game', id);
    }

    logger.info(`Game deleted: ${id}`);
  }

  /**
   * Batch update multiple games
   * Returns count of updated games
   */
  async batchUpdate(
    gameIds: number[],
    updates: Partial<Pick<NewGame, 'monitored' | 'status'>>
  ): Promise<{ updated: number }> {
    if (gameIds.length === 0) {
      return { updated: 0 };
    }

    logger.info(`Batch updating ${gameIds.length} games`, { updates });

    // Use batch update for status if provided
    if (updates.status !== undefined) {
      await gameRepository.batchUpdateStatus(gameIds, updates.status);
    }

    // For monitored updates, we need to update individually (no batch method exists)
    // But we can use a single SQL statement via the repository
    if (updates.monitored !== undefined) {
      // Import inArray for batch update
      const { db } = await import('../db');
      const { games } = await import('../db/schema');
      const { inArray } = await import('drizzle-orm');

      await db
        .update(games)
        .set({ monitored: updates.monitored })
        .where(inArray(games.id, gameIds));
    }

    return { updated: gameIds.length };
  }

  /**
   * Batch delete multiple games
   * Returns count of deleted games
   */
  async batchDelete(gameIds: number[]): Promise<{ deleted: number }> {
    if (gameIds.length === 0) {
      return { deleted: 0 };
    }

    logger.info(`Batch deleting ${gameIds.length} games`);

    // Import for batch delete
    const { db } = await import('../db');
    const { games } = await import('../db/schema');
    const { inArray } = await import('drizzle-orm');

    const result = await db
      .delete(games)
      .where(inArray(games.id, gameIds))
      .returning();

    return { deleted: result.length || gameIds.length };
  }

  /**
   * Update game status
   */
  async updateGameStatus(
    id: number,
    status: 'wanted' | 'downloading' | 'downloaded'
  ): Promise<GameWithStores> {
    return this.updateGame(id, { status });
  }

  /**
   * Rematch a game to a different IGDB entry
   * Updates all metadata from the new IGDB entry while preserving local fields
   */
  async rematchGame(id: number, newIgdbId: number): Promise<GameWithStores> {
    const game = await gameRepository.findById(id);
    if (!game) {
      throw new NotFoundError('Game', id);
    }

    // Fetch new game details from IGDB
    const igdbGame = await igdbClient.getGame(newIgdbId);
    if (!igdbGame) {
      throw new NotFoundError('IGDB game', newIgdbId);
    }

    if (newIgdbId !== game.igdbId) {
      await this.assertNoPlatformConflict(id, newIgdbId, game.platform);
    }

    logger.info(`Rematching game "${game.title}" to "${igdbGame.title}" (IGDB ID: ${newIgdbId})`);

    // Record the rematch event before updating
    await gameEventRepository.createRematchEvent(id, {
      previousIgdbId: game.igdbId,
      previousTitle: game.title,
      previousCoverUrl: game.coverUrl || undefined,
      newIgdbId: igdbGame.igdbId,
      newTitle: igdbGame.title,
      newCoverUrl: igdbGame.coverUrl,
    });

    // Invalidate cached cover image so the new one will be downloaded
    await imageCacheService.deleteCache(id);

    // Update with new IGDB metadata while preserving local fields like status, store, folderPath
    const updates: Partial<NewGame> = {
      igdbId: igdbGame.igdbId,
      title: igdbGame.title,
      slug: this.generateSlug(igdbGame.title),
      year: igdbGame.year,
      coverUrl: igdbGame.coverUrl,
      summary: igdbGame.summary || null,
      genres: igdbGame.genres ? JSON.stringify(igdbGame.genres) : null,
      totalRating: igdbGame.totalRating || null,
      developer: igdbGame.developer || null,
      publisher: igdbGame.publisher || null,
      gameModes: igdbGame.gameModes ? JSON.stringify(igdbGame.gameModes) : null,
      similarGames: igdbGame.similarGames ? JSON.stringify(igdbGame.similarGames) : null,
    };

    const updatedGame = await gameRepository.update(id, updates);
    if (!updatedGame) {
      throw new NotFoundError('Game', id);
    }

    logger.info(`Game rematched successfully: ${updatedGame.title}`);
    const storesInfo = await gameStoreRepository.getStoreInfoForGame(id);
    return this.enrichGameWithStores(updatedGame, storesInfo);
  }

  /**
   * Generate a URL-safe slug from a title
   */
  private generateSlug(title: string): string {
    return title
      .toLowerCase()
      .replace(/['']/g, '')           // Remove apostrophes
      .replace(/[:\-–—]/g, ' ')       // Replace colons/dashes with spaces
      .replace(/[^a-z0-9\s]/g, '')    // Remove special characters
      .trim()
      .replace(/\s+/g, '-')           // Replace spaces with hyphens
      .replace(/-+/g, '-');           // Collapse multiple hyphens
  }

  /**
   * Pick the preferred platform from an IGDB platform list.
   * Gamearr is PC-focused, so prefer a Windows PC entry when present
   * (Mac/Linux share the 'pc' key but are not the default PC platform).
   */
  private pickPreferredPlatform(platforms?: string[]): string | undefined {
    return pickPreferredPlatform(platforms);
  }

  /**
   * Decide which IGDB platform a library folder match should be tracked under.
   * Priority: explicit single platform from the request; the IGDB platform that best
   * matches the folder's library platform; PC-first preference; 'PC'.
   */
  async resolveLibraryMatchPlatform(
    igdbPlatforms: Array<string | { name: string }> | undefined,
    opts: { libraryId?: number | null; folderPath?: string | null } = {}
  ): Promise<string> {
    const names = (igdbPlatforms ?? []).map(p => (typeof p === 'string' ? p : p?.name)).filter((n): n is string => !!n);
    if (names.length === 1) return names[0];

    const library = opts.libraryId
      ? await libraryService.getLibrary(opts.libraryId)
      : opts.folderPath
        ? await libraryService.getLibraryForPath(opts.folderPath)
        : undefined;
    if (library?.platform) {
      let best: string | undefined;
      let bestRank = 0;
      for (const name of names) {
        const rank = libraryPlatformMatchRank(library.platform, name);
        if (rank > bestRank) {
          best = name;
          bestRank = rank;
        }
      }
      if (best) return best;
    }

    return this.pickPreferredPlatform(names) || 'PC';
  }

  /**
   * Find a game by platform and title slug
   * Uses indexed slug column for efficient lookup
   */
  async findByPlatformAndSlug(platform: string, slug: string): Promise<GameWithStores | undefined> {
    // Query by slug using the indexed column
    const gamesWithSlug = await gameRepository.findBySlug(slug);

    if (gamesWithSlug.length === 0) {
      return undefined;
    }

    // Exact match of the URL platform slug against each stored platform's slug
    // (so "wii" never matches "Wii U"); PC spellings share the "pc" slug.
    const urlSlug = platform.trim().toLowerCase();
    let matchedGame = gamesWithSlug.find(game => platformSlug(game.platform) === urlSlug);

    // Fallback: legacy/alias PC slugs (e.g. "windows") match Windows PC entries
    if (!matchedGame && platformKey(urlSlug.replace(/-/g, ' ')) === 'pc') {
      matchedGame = gamesWithSlug.find(game => platformSlug(game.platform) === 'pc');
    }

    // Legacy main-era links: /game/pc/<slug> resolved any platform containing "pc" or "windows"
    // (PC Engine, PC-FX, Windows Phone, ...). Last resort so old links keep working.
    if (!matchedGame && urlSlug === 'pc') {
      matchedGame = gamesWithSlug.find(game => {
        const lower = game.platform.toLowerCase();
        return lower.includes('pc') || lower.includes('windows');
      });
    }

    if (!matchedGame) {
      return undefined;
    }

    const storesInfo = await gameStoreRepository.getStoreInfoForGame(matchedGame.id);
    return this.enrichGameWithStores(matchedGame, storesInfo);
  }

  /**
   * Get all releases for a game
   */
  async getGameReleases(gameId: number): Promise<Release[]> {
    const game = await gameRepository.findById(gameId);
    if (!game) {
      throw new NotFoundError('Game', gameId);
    }
    return releaseRepository.findByGameId(gameId);
  }

  /**
   * Get download history for a game
   */
  async getGameHistory(gameId: number): Promise<DownloadHistory[]> {
    const game = await gameRepository.findById(gameId);
    if (!game) {
      throw new NotFoundError('Game', gameId);
    }
    return downloadHistoryRepository.findByGameId(gameId);
  }

  /**
   * Find the library entry for an IGDB ID on a specific platform
   * (PC-family spellings are treated as the same platform)
   */
  async findByIgdbIdAndPlatform(igdbId: number, platform: string): Promise<Game | undefined> {
    const rows = await gameRepository.findAllByIgdbId(igdbId);
    return rows.find(g => isSamePlatform(g.platform, platform));
  }

  /**
   * Attach library state to IGDB search results:
   * existingGameId (first matching entry) and libraryPlatforms (all owned platforms)
   */
  async withLibraryState(results: GameSearchResult[]): Promise<Array<GameSearchResult & { existingGameId: number | null; libraryPlatforms: string[]; libraryEntries: Array<{ id: number; platform: string }> }>> {
    const rows = await gameRepository.findByIgdbIds(results.map(r => r.igdbId));
    return results.map(result => {
      const matches = rows.filter(g => g.igdbId === result.igdbId);
      return {
        ...result,
        existingGameId: matches[0]?.id ?? null,
        libraryPlatforms: matches.map(g => g.platform),
        libraryEntries: matches.map(g => ({ id: g.id, platform: g.platform })),
      };
    });
  }

  /**
   * Get the raw database game row by ID (not enriched)
   */
  async getRawGameById(id: number): Promise<Game | undefined> {
    return gameRepository.findById(id);
  }

  /**
   * Map of IGDB ID -> raw stored platform names present in the library.
   * With no argument, covers every game.
   */
  async getLibraryPlatformsByIgdbId(igdbIds?: number[]): Promise<Map<number, string[]>> {
    const games = igdbIds ? await gameRepository.findByIgdbIds(igdbIds) : await gameRepository.findAll();
    const map = new Map<number, string[]>();
    for (const g of games) {
      const list = map.get(g.igdbId);
      if (list) list.push(g.platform);
      else map.set(g.igdbId, [g.platform]);
    }
    return map;
  }

  /**
   * Get normalized titles for duplicate detection
   * Returns a Set of normalized titles for efficient lookups
   */
  async getNormalizedTitles(): Promise<Set<string>> {
    const games = await gameRepository.findAll();
    return new Set(games.map(g => this.normalizeSearchQuery(g.title).toLowerCase()));
  }

  /**
   * Create game directly (for Steam import and similar use cases)
   * Automatically generates slug if not provided
   */
  async createGame(gameData: NewGame): Promise<Game> {
    // Ensure slug is generated if not provided
    if (!gameData.slug && gameData.title) {
      gameData.slug = this.generateSlug(gameData.title);
    }
    // PC spellings ('PC' vs 'PC (Microsoft Windows)') are the same platform
    await this.assertNoPlatformConflict(0, gameData.igdbId, gameData.platform ?? 'PC');
    return gameRepository.create(gameData);
  }

  /**
   * Like createGame, but returns null instead of throwing when the game is already
   * tracked for that platform (used by bulk imports to skip rather than abort).
   */
  async createGameIfAbsent(gameData: NewGame): Promise<Game | null> {
    try {
      return await this.createGame(gameData);
    } catch (error) {
      if (error instanceof ConflictError) return null;
      throw error;
    }
  }

  /**
   * All PC-family library entries (console copies of the same title are distinct)
   */
  async getPcGames(): Promise<GameWithStores[]> {
    const games = (await gameRepository.findAll()).filter(g => platformKey(g.platform) === 'pc');
    return this.enrichGames(games);
  }

  /**
   * Get game count (for health check)
   */
  async getGameCount(): Promise<number> {
    return gameRepository.count();
  }

  /**
   * Get game statistics
   */
  async getGameStats(): Promise<{
    totalGames: number;
    wantedGames: number;
    downloadingGames: number;
    downloadedGames: number;
  }> {
    return gameRepository.getStats();
  }
}

// Singleton instance
export const gameService = new GameService();
