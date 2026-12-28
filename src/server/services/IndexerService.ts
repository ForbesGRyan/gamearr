import { prowlarrClient } from '../integrations/prowlarr/ProwlarrClient';
import { settingsService } from './SettingsService';
import { gameRepository } from '../repositories/GameRepository';
import { semanticSearchService } from './SemanticSearchService';
import type { ReleaseSearchResult } from '../integrations/prowlarr/types';
import type { Game } from '../db/schema';
import { logger } from '../utils/logger';
import { NotConfiguredError } from '../utils/errors';
import { cleanSearchQuery, stripEditionSuffix } from '../utils/searchQuery';
import { isAcceptableTitle, isOtherGame, matchGame, normalizeTitleForMatch, searchTitleForGame } from '../utils/titleMatch';
import { detectReleaseType, type ReleaseType } from '../utils/releaseType';
import { platformScoreAdjustment, passesPlatformAutoGrabGate } from '../utils/releasePlatform';

export interface ScoredRelease extends ReleaseSearchResult {
  score: number;
  matchConfidence: 'high' | 'medium' | 'low';
  releaseType: ReleaseType;
}

export class IndexerService {

  /**
   * Search for releases matching a game
   */
  async searchForGame(game: Game): Promise<ScoredRelease[]> {
    if (!prowlarrClient.isConfigured()) {
      throw new NotConfiguredError('Prowlarr');
    }

    logger.info(`Searching for releases: ${game.title} (${game.year})`);

    // Build search query
    const searchQuery = this.buildSearchQuery(game);

    // Get categories for the game's platform (PC uses the global selection)
    const categories = await settingsService.getProwlarrCategoriesForPlatform(game.platform);

    // Get update/patch handling settings
    const updatePatchHandling = await settingsService.getUpdatePatchHandling();
    const updatePatchPenalty = await settingsService.getUpdatePatchPenalty();

    // Search Prowlarr with configured category filters
    const releases = await prowlarrClient.searchReleases({
      query: searchQuery,
      categories,
      limit: 50,
    });

    // Score and filter releases (base scoring)
    let scoredReleases = releases
      .map((release) => this.scoreRelease(release, game, updatePatchHandling, updatePatchPenalty))
      .filter((release) => release.score > 0); // Filter out obvious bad matches

    // Filter out updates/patches if handling mode is 'hide'
    if (updatePatchHandling === 'hide') {
      const beforeCount = scoredReleases.length;
      scoredReleases = scoredReleases.filter(
        (release) => release.releaseType === 'full' || release.releaseType === 'dlc'
      );
      const hiddenCount = beforeCount - scoredReleases.length;
      if (hiddenCount > 0) {
        logger.debug(`Hidden ${hiddenCount} update/patch releases from results`);
      }
    }

    // Enhance scores with semantic similarity
    const enhancedReleases = await this.enhanceWithSemanticScores(scoredReleases, game);

    // Sort by final score descending
    enhancedReleases.sort((a, b) => b.score - a.score);

    logger.info(`Found ${enhancedReleases.length} potential releases for ${game.title}`);

    return enhancedReleases;
  }

  /**
   * Manual search with custom query
   */
  async manualSearch(query: string, platform?: string): Promise<ReleaseSearchResult[]> {
    if (!prowlarrClient.isConfigured()) {
      throw new NotConfiguredError('Prowlarr');
    }

    logger.info(`Manual search: ${query}`);

    // Platform-specific categories when given, otherwise the global selection
    const categories = platform
      ? await settingsService.getProwlarrCategoriesForPlatform(platform)
      : await settingsService.getProwlarrCategories();

    return this.searchByCategories(query, categories);
  }

  /**
   * Text search across the categories of every monitored game's platform,
   * the same category set the "Top Torrents" view browses.
   */
  async searchMonitoredPlatforms(query: string): Promise<ReleaseSearchResult[]> {
    if (!prowlarrClient.isConfigured()) {
      throw new NotConfiguredError('Prowlarr');
    }

    logger.info(`Search across monitored platforms: ${query}`);
    return this.searchByCategories(query, await this.getMonitoredPlatformCategories());
  }

  private async getMonitoredPlatformCategories(): Promise<number[]> {
    const monitored = await gameRepository.findMonitored();
    const platforms = [...new Set(monitored.map((g) => g.platform))];
    return settingsService.getProwlarrCategoriesForPlatforms(platforms);
  }

  private async searchByCategories(query: string, categories: number[]): Promise<ReleaseSearchResult[]> {
    // Normalize query for better torrent matching
    const normalizedQuery = this.normalizeSearchQuery(query);
    logger.info(`Normalized search query: ${normalizedQuery}`);

    // Search with configured category filters
    return prowlarrClient.searchReleases({
      query: normalizedQuery,
      categories,
      limit: 100,
    });
  }

  /**
   * Fetch latest releases across configured game categories, no text query.
   * Pages through Prowlarr until we cover `maxAgeDays` of history, hit an
   * empty/short page, or reach the hard page cap. Each page is capped by the
   * indexer (typically 50). Results are deduplicated by guid.
   *
   * Used to populate the "Top Torrents" view (sorted by seeders downstream).
   */
  async getTopTorrents(
    maxAgeDays: number = 30,
    pageSize: number = 100,
    maxPages: number = 20,
  ): Promise<ReleaseSearchResult[]> {
    if (!prowlarrClient.isConfigured()) {
      throw new NotConfiguredError('Prowlarr');
    }

    const categories = await this.getMonitoredPlatformCategories();
    const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000);

    const seen = new Set<string>();
    const all: ReleaseSearchResult[] = [];
    let lastPageLen = pageSize;

    for (let page = 0; page < maxPages; page++) {
      const offset = page * pageSize;
      const batch = await prowlarrClient.getRssReleases({
        categories,
        limit: pageSize,
        offset,
      });

      if (batch.length === 0) break;

      let newOnPage = 0;
      let oldest: Date | null = null;
      for (const r of batch) {
        if (seen.has(r.guid)) continue;
        seen.add(r.guid);
        all.push(r);
        newOnPage++;
        const pub = new Date(r.publishedAt);
        if (!oldest || pub < oldest) oldest = pub;
      }

      logger.debug(
        `Top torrents page ${page}: got=${batch.length} new=${newOnPage} oldest=${oldest?.toISOString() ?? 'n/a'}`,
      );

      // Stop if oldest item on this page is already past cutoff
      if (oldest && oldest < cutoff) break;
      // Stop if no new items (caught up to overlap region)
      if (newOnPage === 0) break;
      // Stop on a short page (indexer ran out)
      if (batch.length < lastPageLen / 2) break;
      lastPageLen = batch.length;
    }

    logger.info(`Top torrents: fetched ${all.length} unique releases across ≤${maxPages} pages`);
    return all;
  }

  /**
   * Get available indexers
   */
  async getIndexers() {
    if (!prowlarrClient.isConfigured()) {
      throw new NotConfiguredError('Prowlarr');
    }

    return prowlarrClient.getIndexers();
  }

  /**
   * Test Prowlarr connection
   */
  async testConnection(): Promise<boolean> {
    return prowlarrClient.testConnection();
  }

  /**
   * Normalize search query for better torrent matching
   */
  private normalizeSearchQuery(query: string): string {
    // Remove apostrophes as torrent releases often drop them
    query = query.replace(/'/g, '');

    // Convert Roman numerals to Arabic numbers (torrent releases use numbers)
    // Use word boundaries to avoid replacing Roman numerals within words
    const romanToArabic: { [key: string]: string } = {
      ' VIII': ' 8',
      ' VII': ' 7',
      ' VI': ' 6',
      ' V': ' 5',
      ' IV': ' 4',
      ' III': ' 3',
      ' II': ' 2',
      ' I': ' 1',
      ' IX': ' 9',
      ' X': ' 10',
    };

    // Replace Roman numerals (checking longer ones first to avoid partial matches)
    for (const [roman, arabic] of Object.entries(romanToArabic)) {
      query = query.replace(new RegExp(roman + '(?:\\s|$)', 'g'), arabic + ' ');
    }

    return query.trim();
  }

  /**
   * Build search query from game info
   */
  private buildSearchQuery(game: Game): string {
    // Use only the game title for broader search results. Indexers match literally,
    // so a store-edition suffix ("Digital Deluxe Edition") would return nothing.
    // A separate product's qualifier ("Legendary Edition") is kept: see searchTitleForGame
    return this.normalizeSearchQuery(searchTitleForGame(game));
  }

  /**
   * Score a release based on quality and matching
   */
  private scoreRelease(
    release: ReleaseSearchResult,
    game: Game,
    updatePatchHandling: 'penalize' | 'hide' | 'warn_only' = 'penalize',
    updatePatchPenalty: number = 80
  ): ScoredRelease {
    let score = 100; // Base score
    let matchConfidence: 'high' | 'medium' | 'low' = 'medium';

    const releaseTitleNorm = normalizeTitleForMatch(release.title);

    // Detect release type (full, update, patch, dlc)
    const releaseType = detectReleaseType(release.title);

    // Apply penalty for update/patch releases based on handling mode
    if ((releaseType === 'update' || releaseType === 'patch') && updatePatchHandling === 'penalize') {
      score -= updatePatchPenalty;
      logger.debug(`Applied ${updatePatchPenalty} penalty for ${releaseType} release: "${release.title}"`);
    }

    // Platform matching - heavily penalize wrong platform releases
    const platformAdj = platformScoreAdjustment(release.title, game.platform);
    score += platformAdj.delta;
    if (platformAdj.mismatch) {
      matchConfidence = 'low';
      logger.debug(`Platform mismatch for "${release.title}": game is ${game.platform}`);
    }

    // Title matching (shared with RssSync). A release with only the title minus its
    // edition suffix ranks below one with the full title: releases rarely carry the
    // suffix, but for "Skyrim Special Edition" the shorter title is the original game.
    const titleMatch = matchGame(release.title, game);
    if (titleMatch.kind === 'full') {
      score += 50;
      matchConfidence = 'high';
    } else if (isOtherGame(titleMatch)) {
      // Sequel, spin-off, or the original of a wanted remaster
      score -= 50;
      matchConfidence = 'low';
    } else if (titleMatch.kind === 'base') {
      score += 30;
    } else if (titleMatch.kind === 'extra') {
      // Title plus other words: may be the game with an expansion, or an expansion alone
      score += 25;
    } else if (titleMatch.kind === 'partial' && titleMatch.ratio >= 0.75) {
      score += 25;
    } else {
      // Another game in the series, or too little of the title
      score -= 50;
      matchConfidence = 'low';
    }

    // Year matching
    if (game.year && releaseTitleNorm.includes(game.year.toString())) {
      score += 20;
    }

    // Quality preferences (from product plan)
    if (release.quality === 'GOG') {
      score += 50;
    } else if (release.quality === 'DRM-Free') {
      score += 40;
    } else if (release.quality === 'Repack') {
      score += 20;
    } else if (release.quality === 'Scene') {
      score += 10;
    }

    // Seeders penalty
    if (release.seeders < 5) {
      score -= 30;
    } else if (release.seeders >= 20) {
      score += 10;
    }

    // Age penalty (releases older than 2 years from publish date)
    const ageInYears = (Date.now() - release.publishedAt.getTime()) / (1000 * 60 * 60 * 24 * 365);
    if (ageInYears > 2) {
      score -= 20;
    }

    // Suspicious size penalty (less than 100MB or more than 200GB)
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
      score,
      matchConfidence,
      releaseType,
    };
  }

  /**
   * Enhance release scores with semantic similarity
   * Adds bonus points based on how semantically similar the release title is to the game title
   */
  private async enhanceWithSemanticScores(
    releases: ScoredRelease[],
    game: Game
  ): Promise<ScoredRelease[]> {
    if (releases.length === 0) return releases;

    try {
      const enhanced = await Promise.all(
        releases.map(async (release) => {
          // A different game embeds close to the wanted one ("Hitman 3" vs "Hitman", the
          // original of a remake), so similarity only adds to an acceptable title match
          if (!isAcceptableTitle(matchGame(release.title, game))) return release;

          // Clean the release title to extract the game name part
          const cleanedTitle = cleanSearchQuery(release.title);

          // Get semantic similarity score (0-1)
          const similarity = await semanticSearchService.scoreReleaseSimilarity(
            cleanedTitle,
            stripEditionSuffix(game.title)
          );

          // Add bonus points based on similarity (max 40 points for perfect match)
          const semanticBonus = Math.round(similarity * 40);

          // Update confidence based on semantic similarity
          let matchConfidence = release.matchConfidence;
          if (similarity > 0.85 && release.score + semanticBonus >= 120) {
            matchConfidence = 'high';
          } else if (similarity < 0.5 && matchConfidence !== 'low') {
            matchConfidence = 'medium';
          }

          return {
            ...release,
            score: release.score + semanticBonus,
            matchConfidence,
          };
        })
      );

      logger.debug(`Enhanced ${releases.length} releases with semantic scores`);
      return enhanced;
    } catch (error) {
      logger.warn('Failed to enhance releases with semantic scores:', error);
      return releases; // Return original scores on failure
    }
  }

  /**
   * Check if a release should be auto-grabbed
   * Uses configurable thresholds from settings
   */
  async shouldAutoGrab(release: ScoredRelease, game: Game): Promise<boolean> {
    const minScore = await settingsService.getAutoGrabMinScore();
    const minSeeders = await settingsService.getAutoGrabMinSeeders();

    if (release.score < minScore || release.seeders < minSeeders) return false;

    // Never auto-grab another game or a doubtful title: the search query drops edition
    // suffixes, so "Hitman" results include "Hitman 3". Judged on the title, not on
    // matchConfidence, which a low score alone can lower (the min score decides that).
    if (!isAcceptableTitle(matchGame(release.title, game))) {
      logger.debug(`Auto-grab rejected "${release.title}" for ${game.title}: not a confident title match`);
      return false;
    }

    // Strict platform gate: console games never auto-grab PC (or wrong-platform) releases
    const gameCats = await settingsService.getProwlarrCategoriesForPlatform(game.platform);
    const gate = passesPlatformAutoGrabGate(release, game.platform, gameCats);
    if (!gate.ok) {
      logger.debug(`Auto-grab gate rejected "${release.title}" for ${game.title} (${game.platform}): ${gate.reason}`);
      return false;
    }
    return true;
  }

  /**
   * Get current auto-grab criteria for display
   */
  async getAutoGrabCriteria(): Promise<{ minScore: number; minSeeders: number }> {
    const minScore = await settingsService.getAutoGrabMinScore();
    const minSeeders = await settingsService.getAutoGrabMinSeeders();
    return { minScore, minSeeders };
  }
}

// Singleton instance
export const indexerService = new IndexerService();
