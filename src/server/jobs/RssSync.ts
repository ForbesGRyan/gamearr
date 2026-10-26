import { prowlarrClient } from '../integrations/prowlarr/ProwlarrClient';
import { gameRepository } from '../repositories/GameRepository';
import { indexerService, type ScoredRelease } from '../services/IndexerService';
import { downloadService } from '../services/DownloadService';
import { settingsService } from '../services/SettingsService';
import { logger } from '../utils/logger';
import type { Game } from '../db/schema';
import type { ReleaseSearchResult } from '../integrations/prowlarr/types';
import { detectReleaseType, type ReleaseType } from '../utils/releaseType';
import { platformKey } from '../../shared/platform';
import { categoriesOverlap, platformScoreAdjustment } from '../utils/releasePlatform';
import { jobRegistry } from './JobRegistry';

/**
 * RSS Sync Job
 * Runs at configurable intervals (default: 15 minutes) to fetch new releases from indexers and match against wanted games
 *
 * This is different from SearchScheduler:
 * - SearchScheduler: Actively searches for each wanted game by name
 * - RssSync: Passively pulls all new releases and matches against wanted games
 */
export class RssSync {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private currentIntervalMinutes: number = 15;
  private isRunning = false;
  // Use Map with timestamps for efficient LRU-style eviction
  // Map<guid, timestamp> - timestamp helps with age-based cleanup
  private processedGuids: Map<string, number> = new Map();
  private readonly MAX_PROCESSED_GUIDS = 1000;
  // Maximum age for processed GUIDs (24 hours) - prevents stale entries from lingering
  private readonly MAX_GUID_AGE_MS = 24 * 60 * 60 * 1000;

  /**
   * Start the RSS sync job
   */
  async start() {
    if (this.intervalId) {
      logger.warn('RSS sync is already running');
      return;
    }

    // Get configured interval from settings
    this.currentIntervalMinutes = await settingsService.getRssSyncInterval();

    logger.info(`Starting RSS sync (runs every ${this.currentIntervalMinutes} minutes)`);

    jobRegistry.register({
      name: 'rss-sync',
      schedule: `every ${this.currentIntervalMinutes} minutes`,
      kind: 'interval',
      intervalMs: this.currentIntervalMinutes * 60 * 1000,
      runNow: () => this.sync(),
    });

    // Run immediately on start, then at the configured interval
    jobRegistry
      .recordRun('rss-sync', () => this.sync())
      .catch((err) => logger.error('Initial RSS sync failed:', err));

    this.intervalId = setInterval(async () => {
      // Check if interval has changed
      const newInterval = await settingsService.getRssSyncInterval();
      if (newInterval !== this.currentIntervalMinutes) {
        logger.info(`RSS sync interval changed from ${this.currentIntervalMinutes} to ${newInterval} minutes, restarting...`);
        this.stop();
        await this.start();
        return;
      }

      await jobRegistry.recordRun('rss-sync', () => this.sync());
    }, this.currentIntervalMinutes * 60 * 1000);
  }

  /**
   * Stop the RSS sync job
   */
  stop() {
    if (this.intervalId) {
      logger.info('Stopping RSS sync');
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Main sync logic
   */
  private async sync() {
    if (this.isRunning) {
      logger.debug('RSS sync already in progress, skipping');
      return;
    }

    this.isRunning = true;

    try {
      // Check if Prowlarr is configured
      if (!prowlarrClient.isConfigured()) {
        logger.debug('Prowlarr not configured, skipping RSS sync');
        return;
      }

      // Check if dry-run mode is enabled
      const isDryRun = await settingsService.getDryRun();

      logger.info(`${isDryRun ? '[DRY-RUN] ' : ''}Starting RSS sync...`);

      // Get all monitored games with 'wanted' status
      const monitoredGames = await gameRepository.findMonitored();
      const wantedGames = monitoredGames.filter((game) => game.status === 'wanted');

      if (wantedGames.length === 0) {
        logger.info('No wanted games, skipping RSS sync');
        return;
      }

      logger.info(`${isDryRun ? '[DRY-RUN] ' : ''}Found ${wantedGames.length} wanted games`);

      // Resolve categories once per distinct platform key (PC spellings share one list);
      // build both the per-game map (rejects releases from other platforms) and the feed union
      const categoriesByKey = new Map<string, number[]>();
      const gameCategories = new Map<number, number[]>();
      for (const game of wantedGames) {
        const key = platformKey(game.platform);
        let cats = categoriesByKey.get(key);
        if (!cats) {
          cats = await settingsService.getProwlarrCategoriesForPlatform(game.platform);
          categoriesByKey.set(key, cats);
        }
        gameCategories.set(game.id, cats);
      }
      // An empty PC list means "unfiltered" (as on main), so the feed fetch must not be restricted
      // by the other platforms' categories when any wanted game is PC
      const pcCats = categoriesByKey.get('pc');
      const categories =
        pcCats && pcCats.length === 0
          ? []
          : [...new Set([...categoriesByKey.values()].flat())].sort((a, b) => a - b);

      // Fetch RSS releases from Prowlarr
      const releases = await prowlarrClient.getRssReleases({
        categories,
        limit: 100,
      });

      if (releases.length === 0) {
        logger.info('No new releases from RSS feed');
        return;
      }

      // Filter out already processed releases
      const newReleases = releases.filter((r) => !this.isProcessed(r.guid));

      logger.info(`${isDryRun ? '[DRY-RUN] ' : ''}Processing ${newReleases.length} new releases (${releases.length - newReleases.length} already seen)`);

      // Match releases against wanted games
      let matchCount = 0;
      let grabCount = 0;

      for (const release of newReleases) {
        // Mark as processed
        this.markAsProcessed(release.guid);

        // Try to match against each wanted game
        const match = await this.findBestMatch(release, wantedGames, gameCategories);

        if (match) {
          matchCount++;

          const { game, scoredRelease } = match;

          // Check if it meets auto-grab criteria
          if (await indexerService.shouldAutoGrab(scoredRelease, game)) {
            logger.info(
              `${isDryRun ? '[DRY-RUN] ' : ''}RSS match found: ${release.title} -> ${game.title} (score: ${scoredRelease.score})`
            );

            // Grab the release
            try {
              await downloadService.grabRelease(game.id, scoredRelease);
              grabCount++;
              logger.info(`${isDryRun ? '[DRY-RUN] ' : ''}Auto-grabbed: ${release.title}`);

              // Remove from wanted games to avoid duplicate grabs
              const gameIndex = wantedGames.findIndex((g) => g.id === game.id);
              if (gameIndex !== -1) {
                wantedGames.splice(gameIndex, 1);
              }
            } catch (grabError) {
              logger.error(`Failed to grab release ${release.title}:`, grabError);
            }
          } else {
            logger.debug(
              `RSS match below auto-grab threshold: ${release.title} -> ${game.title} (score: ${scoredRelease.score})`
            );
          }
        }
      }

      logger.info(
        `${isDryRun ? '[DRY-RUN] ' : ''}RSS sync completed: ${matchCount} matches found, ${grabCount} ${isDryRun ? 'would be grabbed' : 'grabbed'}`
      );
    } catch (error) {
      logger.error('RSS sync failed:', error);
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Find the best matching game for a release
   */
  private async findBestMatch(
    release: ReleaseSearchResult,
    wantedGames: Game[],
    gameCategories: Map<number, number[]>
  ): Promise<{ game: Game; scoredRelease: ScoredRelease } | null> {
    let bestMatch: { game: Game; scoredRelease: ScoredRelease } | null = null;
    let bestScore = 0;

    // Get update/patch handling setting once
    const updatePatchHandling = await settingsService.getUpdatePatchHandling();
    const releaseType = detectReleaseType(release.title);

    // Skip update/patch releases entirely if handling mode is 'hide'
    if ((releaseType === 'update' || releaseType === 'patch') && updatePatchHandling === 'hide') {
      logger.debug(`RSS: Skipping ${releaseType} release (hide mode): "${release.title}"`);
      return null;
    }

    for (const game of wantedGames) {
      // The RSS feed uses the union of all wanted platforms' categories, so a release
      // tagged for another platform's categories must not match this game
      if (release.categories?.length) {
        if (platformKey(game.platform) === 'pc') {
          // PC lists may be empty or miss generic (4000) ids, so only reject releases whose
          // standard ids are all console. Indexer custom ids (100000+) are ignored: they often
          // ride along with standard ones (e.g. [1000, 100030]) and say nothing about platform.
          const standard = release.categories.filter((id) => id < 100000);
          if (standard.length > 0 && standard.every((id) => id >= 1000 && id < 2000)) continue;
        } else {
          const cats = gameCategories.get(game.id);
          if (cats?.length && !categoriesOverlap(release.categories, cats)) continue;
        }
      }

      const scoredRelease = await this.scoreReleaseForGame(release, game);

      // Only consider matches with positive scores and high confidence
      if (scoredRelease.score > bestScore && scoredRelease.matchConfidence !== 'low') {
        bestScore = scoredRelease.score;
        bestMatch = { game, scoredRelease };
      }
    }

    return bestMatch;
  }

  /**
   * Score a release for a specific game
   * This replicates the logic from IndexerService.scoreRelease but works with raw releases
   */
  private async scoreReleaseForGame(release: ReleaseSearchResult, game: Game): Promise<ScoredRelease> {
    let score = 100; // Base score
    let matchConfidence: 'high' | 'medium' | 'low' = 'medium';

    const releaseTitleLower = release.title.toLowerCase();
    const gameTitleLower = game.title.toLowerCase();

    // Detect release type (full, update, patch, dlc)
    const releaseType = detectReleaseType(release.title);

    // Get update/patch handling settings
    const updatePatchHandling = await settingsService.getUpdatePatchHandling();
    const updatePatchPenalty = await settingsService.getUpdatePatchPenalty();

    // Apply penalty for update/patch releases based on handling mode
    if ((releaseType === 'update' || releaseType === 'patch') && updatePatchHandling === 'penalize') {
      score -= updatePatchPenalty;
      logger.debug(`RSS: Applied ${updatePatchPenalty} penalty for ${releaseType} release: "${release.title}"`);
    }

    // Platform matching - heavily penalize wrong platform releases (shared with IndexerService)
    const platformAdj = platformScoreAdjustment(release.title, game.platform);
    score += platformAdj.delta;
    if (platformAdj.mismatch) {
      logger.debug(`RSS: Platform mismatch for "${release.title}": game is ${game.platform}`);
    }

    // Normalize game title for matching (remove special characters, handle common patterns)
    const normalizedGameTitle = this.normalizeTitle(gameTitleLower);
    const normalizedReleaseTitle = this.normalizeTitle(releaseTitleLower);

    // Title matching - check if game title is contained in release title
    if (normalizedReleaseTitle.includes(normalizedGameTitle)) {
      score += 50;
      matchConfidence = 'high';
    } else {
      // Check for partial word matches
      const gameWords = normalizedGameTitle.split(/\s+/).filter((w) => w.length > 2);
      const matchedWords = gameWords.filter((word) => normalizedReleaseTitle.includes(word));

      if (gameWords.length > 0 && matchedWords.length / gameWords.length >= 0.8) {
        score += 30;
        matchConfidence = 'high';
      } else if (gameWords.length > 0 && matchedWords.length / gameWords.length >= 0.5) {
        score += 15;
      } else {
        score -= 60;
        matchConfidence = 'low';
      }
    }

    // A wrong-platform release is never a confident match (applied after title matching so it sticks)
    if (platformAdj.mismatch) {
      matchConfidence = 'low';
    }

    // Year matching bonus
    if (game.year && releaseTitleLower.includes(game.year.toString())) {
      score += 20;
    }

    // Quality preferences
    const quality = this.extractQuality(release.title);
    if (quality === 'GOG') {
      score += 50;
    } else if (quality === 'DRM-Free') {
      score += 40;
    } else if (quality === 'Repack') {
      score += 20;
    } else if (quality === 'Scene') {
      score += 10;
    }

    // Seeders penalty/bonus
    if (release.seeders < 5) {
      score -= 30;
    } else if (release.seeders >= 20) {
      score += 10;
    }

    // Age penalty
    const ageInYears = (Date.now() - release.publishedAt.getTime()) / (1000 * 60 * 60 * 24 * 365);
    if (ageInYears > 2) {
      score -= 20;
    }

    // Size check
    const sizeInGB = release.size / (1024 * 1024 * 1024);
    if (sizeInGB < 0.1 || sizeInGB > 200) {
      score -= 50;
    }

    // Adjust confidence based on final score
    if (score >= 150) {
      matchConfidence = 'high';
    } else if (score < 80) {
      matchConfidence = 'low';
    }

    return {
      ...release,
      quality,
      score,
      matchConfidence,
      releaseType,
    };
  }

  /**
   * Normalize a title for matching
   */
  private normalizeTitle(title: string): string {
    return title
      .replace(/['']/g, '') // Remove apostrophes
      .replace(/[^a-z0-9\s]/g, ' ') // Replace special chars with spaces
      .replace(/\s+/g, ' ') // Normalize whitespace
      .trim();
  }

  /**
   * Extract quality from release title
   */
  private extractQuality(title: string): string | undefined {
    const titleLower = title.toLowerCase();

    if (titleLower.includes('gog')) return 'GOG';
    if (titleLower.includes('drm free') || titleLower.includes('drm-free')) return 'DRM-Free';
    if (titleLower.includes('repack')) return 'Repack';
    if (titleLower.includes('scene')) return 'Scene';

    return undefined;
  }

  /**
   * Check if a GUID has been processed (and is not stale)
   */
  private isProcessed(guid: string): boolean {
    const timestamp = this.processedGuids.get(guid);
    if (timestamp === undefined) {
      return false;
    }
    // Check if entry is still within valid age
    if (Date.now() - timestamp > this.MAX_GUID_AGE_MS) {
      // Entry is stale, remove it and consider as not processed
      this.processedGuids.delete(guid);
      return false;
    }
    return true;
  }

  /**
   * Mark a release GUID as processed
   * Uses efficient cleanup strategy:
   * 1. Delete oldest entries when over limit (FIFO since Map maintains insertion order)
   * 2. Periodically clean up stale entries
   */
  private markAsProcessed(guid: string) {
    const now = Date.now();
    this.processedGuids.set(guid, now);

    // Efficient cleanup when over limit - Map maintains insertion order
    // so we can delete from the front (oldest entries first)
    if (this.processedGuids.size > this.MAX_PROCESSED_GUIDS) {
      const excessCount = this.processedGuids.size - this.MAX_PROCESSED_GUIDS;
      let deleted = 0;
      for (const [key] of this.processedGuids) {
        if (deleted >= excessCount) break;
        this.processedGuids.delete(key);
        deleted++;
      }
    }

    // Periodically clean up stale entries (every 100th add to avoid frequent iteration)
    if (this.processedGuids.size % 100 === 0) {
      this.cleanupStaleEntries();
    }
  }

  /**
   * Remove entries older than MAX_GUID_AGE_MS
   */
  private cleanupStaleEntries() {
    const now = Date.now();
    const staleThreshold = now - this.MAX_GUID_AGE_MS;
    let staleCount = 0;

    for (const [guid, timestamp] of this.processedGuids) {
      if (timestamp < staleThreshold) {
        this.processedGuids.delete(guid);
        staleCount++;
      }
    }

    if (staleCount > 0) {
      logger.debug(`Cleaned up ${staleCount} stale RSS GUID entries`);
    }
  }

  /**
   * Manual sync trigger
   */
  async triggerSync() {
    logger.info('Manually triggering RSS sync');
    await this.sync();
  }

  /**
   * Clear processed GUIDs cache (useful for testing)
   */
  clearProcessedCache() {
    this.processedGuids.clear();
    logger.info('Cleared RSS processed cache');
  }
}

// Singleton instance
export const rssSync = new RssSync();
