import { settingsRepository } from '../repositories/SettingsRepository';
import { DEFAULT_CATEGORIES } from '../../shared/categories';
import { resolvePlatformCategories } from '../utils/platformCategories';
import { logger } from '../utils/logger';

// Type for setting values after parsing
type SettingValue = string | number | boolean | null | number[];

// Cache entry with TTL
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

// Cache TTL in milliseconds (60 seconds)
const CACHE_TTL_MS = 60 * 1000;

// Settings keys
const SETTINGS_KEYS = {
  PROWLARR_CATEGORIES: 'prowlarr_categories',
  PROWLARR_PLATFORM_CATEGORIES: 'prowlarr_platform_categories',
  PROWLARR_URL: 'prowlarr_url',
  PROWLARR_API_KEY: 'prowlarr_api_key',
  QBITTORRENT_HOST: 'qbittorrent_host',
  QBITTORRENT_USERNAME: 'qbittorrent_username',
  QBITTORRENT_PASSWORD: 'qbittorrent_password',
  QBITTORRENT_CATEGORY: 'qbittorrent_category',
  IGDB_CLIENT_ID: 'igdb_client_id',
  IGDB_CLIENT_SECRET: 'igdb_client_secret',
  LIBRARY_PATH: 'library_path',
  DRY_RUN: 'dry_run',
  // Authentication settings
  AUTH_ENABLED: 'auth_enabled',
  API_KEY_HASH: 'api_key_hash',
  // Automation settings
  RSS_SYNC_INTERVAL: 'rss_sync_interval',
  SEARCH_SCHEDULER_INTERVAL: 'search_scheduler_interval',
  AUTO_GRAB_MIN_SCORE: 'auto_grab_min_score',
  AUTO_GRAB_MIN_SEEDERS: 'auto_grab_min_seeders',
  // Release type detection settings
  UPDATE_PATCH_PENALTY: 'update_patch_penalty',
  UPDATE_PATCH_HANDLING: 'update_patch_handling',
  // Cache settings
  TRENDING_GAMES_CACHE_INTERVAL: 'trending_games_cache_interval',
  TOP_TORRENTS_CACHE_INTERVAL: 'top_torrents_cache_interval',
  // SABnzbd settings
  SABNZBD_HOST: 'sabnzbd_host',
  SABNZBD_API_KEY: 'sabnzbd_api_key',
  SABNZBD_CATEGORY: 'sabnzbd_category',
  // Notification settings
  DISCORD_WEBHOOK_URL: 'discord_webhook_url',
};

// Map settings keys to their environment variable fallbacks
const ENV_VAR_FALLBACKS: Record<string, string> = {
  prowlarr_url: 'PROWLARR_URL',
  prowlarr_api_key: 'PROWLARR_API_KEY',
  qbittorrent_host: 'QBITTORRENT_HOST',
  qbittorrent_username: 'QBITTORRENT_USERNAME',
  qbittorrent_password: 'QBITTORRENT_PASSWORD',
  igdb_client_id: 'IGDB_CLIENT_ID',
  igdb_client_secret: 'IGDB_CLIENT_SECRET',
  library_path: 'LIBRARY_PATH',
  sabnzbd_host: 'SABNZBD_HOST',
  sabnzbd_api_key: 'SABNZBD_API_KEY',
  discord_webhook_url: 'DISCORD_WEBHOOK_URL',
};

export class SettingsService {
  // In-memory cache for settings with TTL
  private cache = new Map<string, CacheEntry<string | null>>();

  /**
   * Get a cached value or fetch from database
   */
  private async getCached(key: string): Promise<string | null> {
    const now = Date.now();
    const cached = this.cache.get(key);

    // Return cached value if valid and not expired
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    // Fetch from database and cache
    const value = await settingsRepository.get(key);
    this.cache.set(key, {
      value,
      expiresAt: now + CACHE_TTL_MS,
    });

    return value;
  }

  /**
   * Get a cached JSON value or fetch from database
   */
  private async getCachedJSON<T>(key: string): Promise<T | null> {
    const value = await this.getCached(key);
    if (!value) return null;

    try {
      return JSON.parse(value) as T;
    } catch (error) {
      logger.error(`Failed to parse JSON for setting ${key}:`, error);
      return null;
    }
  }

  /**
   * Invalidate a cache entry (call after writes)
   */
  private invalidateCache(key: string): void {
    this.cache.delete(key);
  }

  /**
   * Clear entire cache (useful for testing or full refresh)
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Get Prowlarr search categories
   */
  async getProwlarrCategories(): Promise<number[]> {
    const categories = await this.getCachedJSON<number[]>(
      SETTINGS_KEYS.PROWLARR_CATEGORIES
    );

    // Return default if not set
    return categories || DEFAULT_CATEGORIES;
  }

  /**
   * Set Prowlarr search categories
   */
  async setProwlarrCategories(categories: number[]): Promise<void> {
    logger.info(`Setting Prowlarr categories: ${categories.join(', ')}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.PROWLARR_CATEGORIES, categories);
    this.invalidateCache(SETTINGS_KEYS.PROWLARR_CATEGORIES);
  }

  /**
   * Get per-platform Prowlarr category overrides (empty when unset or invalid)
   */
  async getPlatformCategoryOverrides(): Promise<Record<string, number[]>> {
    const map = await this.getCachedJSON<Record<string, number[]>>(
      SETTINGS_KEYS.PROWLARR_PLATFORM_CATEGORIES
    );
    if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
    // Drop hand-edited entries whose value isn't an array of integers
    const clean: Record<string, number[]> = {};
    for (const [name, ids] of Object.entries(map)) {
      if (Array.isArray(ids) && ids.every((id) => Number.isInteger(id))) clean[name] = ids;
    }
    return clean;
  }

  /**
   * Set per-platform Prowlarr category overrides
   */
  async setPlatformCategoryOverrides(map: Record<string, number[]>): Promise<void> {
    logger.info(`Setting Prowlarr platform category overrides: ${Object.keys(map).join(', ')}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.PROWLARR_PLATFORM_CATEGORIES, map);
    this.invalidateCache(SETTINGS_KEYS.PROWLARR_PLATFORM_CATEGORIES);
  }

  /**
   * Resolve Prowlarr categories for a platform (PC uses the global selection)
   */
  async getProwlarrCategoriesForPlatform(platform: string): Promise<number[]> {
    const [overrides, pcGlobal] = await Promise.all([
      this.getPlatformCategoryOverrides(),
      this.getProwlarrCategories(),
    ]);
    return resolvePlatformCategories(platform, overrides, pcGlobal);
  }

  /**
   * Sorted, deduped union of categories for several platforms
   */
  async getProwlarrCategoriesForPlatforms(platforms: string[]): Promise<number[]> {
    if (platforms.length === 0) return this.getProwlarrCategories();
    const lists = await Promise.all(platforms.map((p) => this.getProwlarrCategoriesForPlatform(p)));
    // An empty list (PC with no selection) means unfiltered on its own. Only keep that when
    // every list is empty; in a mixed union it would pull in movies, TV, etc., so it
    // stands in for the default PC categories instead.
    if (lists.every((l) => l.length === 0)) return [];
    const filled = lists.map((l) => (l.length === 0 ? DEFAULT_CATEGORIES : l));
    return [...new Set(filled.flat())].sort((a, b) => a - b);
  }

  /**
   * Get qBittorrent category filter
   */
  async getQBittorrentCategory(): Promise<string> {
    const category = await this.getCached(SETTINGS_KEYS.QBITTORRENT_CATEGORY);
    // Default to 'gamearr' if not set
    return category || 'gamearr';
  }

  /**
   * Set qBittorrent category filter
   */
  async setQBittorrentCategory(category: string): Promise<void> {
    logger.info(`Setting qBittorrent category filter: ${category}`);
    await settingsRepository.set(SETTINGS_KEYS.QBITTORRENT_CATEGORY, category);
    this.invalidateCache(SETTINGS_KEYS.QBITTORRENT_CATEGORY);
  }

  /**
   * Get dry-run mode status
   */
  async getDryRun(): Promise<boolean> {
    const dryRun = await this.getCachedJSON<boolean>(SETTINGS_KEYS.DRY_RUN);
    // Default to true for safety - users should explicitly disable when ready
    return dryRun ?? true;
  }

  /**
   * Set dry-run mode
   */
  async setDryRun(enabled: boolean): Promise<void> {
    logger.info(`Setting dry-run mode: ${enabled ? 'ENABLED' : 'DISABLED'}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.DRY_RUN, enabled);
    this.invalidateCache(SETTINGS_KEYS.DRY_RUN);
  }

  /**
   * Get RSS sync interval in minutes
   */
  async getRssSyncInterval(): Promise<number> {
    const interval = await this.getCachedJSON<number>(SETTINGS_KEYS.RSS_SYNC_INTERVAL);
    return interval ?? 15; // Default: 15 minutes
  }

  /**
   * Set RSS sync interval in minutes
   */
  async setRssSyncInterval(minutes: number): Promise<void> {
    const validMinutes = Math.max(5, Math.min(1440, minutes)); // 5 mins to 24 hours
    logger.info(`Setting RSS sync interval: ${validMinutes} minutes`);
    await settingsRepository.setJSON(SETTINGS_KEYS.RSS_SYNC_INTERVAL, validMinutes);
    this.invalidateCache(SETTINGS_KEYS.RSS_SYNC_INTERVAL);
  }

  /**
   * Get search scheduler interval in minutes
   */
  async getSearchSchedulerInterval(): Promise<number> {
    const interval = await this.getCachedJSON<number>(SETTINGS_KEYS.SEARCH_SCHEDULER_INTERVAL);
    return interval ?? 15; // Default: 15 minutes
  }

  /**
   * Set search scheduler interval in minutes
   */
  async setSearchSchedulerInterval(minutes: number): Promise<void> {
    const validMinutes = Math.max(5, Math.min(1440, minutes)); // 5 mins to 24 hours
    logger.info(`Setting search scheduler interval: ${validMinutes} minutes`);
    await settingsRepository.setJSON(SETTINGS_KEYS.SEARCH_SCHEDULER_INTERVAL, validMinutes);
    this.invalidateCache(SETTINGS_KEYS.SEARCH_SCHEDULER_INTERVAL);
  }

  /**
   * Get minimum quality score for auto-grab
   */
  async getAutoGrabMinScore(): Promise<number> {
    const score = await this.getCachedJSON<number>(SETTINGS_KEYS.AUTO_GRAB_MIN_SCORE);
    return score ?? 100; // Default: 100
  }

  /**
   * Set minimum quality score for auto-grab
   */
  async setAutoGrabMinScore(score: number): Promise<void> {
    const validScore = Math.max(0, Math.min(500, score)); // 0 to 500
    logger.info(`Setting auto-grab minimum score: ${validScore}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.AUTO_GRAB_MIN_SCORE, validScore);
    this.invalidateCache(SETTINGS_KEYS.AUTO_GRAB_MIN_SCORE);
  }

  /**
   * Get minimum seeders for auto-grab
   */
  async getAutoGrabMinSeeders(): Promise<number> {
    const seeders = await this.getCachedJSON<number>(SETTINGS_KEYS.AUTO_GRAB_MIN_SEEDERS);
    return seeders ?? 5; // Default: 5
  }

  /**
   * Set minimum seeders for auto-grab
   */
  async setAutoGrabMinSeeders(seeders: number): Promise<void> {
    const validSeeders = Math.max(0, Math.min(100, seeders)); // 0 to 100
    logger.info(`Setting auto-grab minimum seeders: ${validSeeders}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.AUTO_GRAB_MIN_SEEDERS, validSeeders);
    this.invalidateCache(SETTINGS_KEYS.AUTO_GRAB_MIN_SEEDERS);
  }

  /**
   * Get update/patch release score penalty
   */
  async getUpdatePatchPenalty(): Promise<number> {
    const penalty = await this.getCachedJSON<number>(SETTINGS_KEYS.UPDATE_PATCH_PENALTY);
    return penalty ?? 80; // Default: 80
  }

  /**
   * Set update/patch release score penalty
   */
  async setUpdatePatchPenalty(penalty: number): Promise<void> {
    const validPenalty = Math.max(0, Math.min(200, penalty)); // 0 to 200
    logger.info(`Setting update/patch penalty: ${validPenalty}`);
    await settingsRepository.setJSON(SETTINGS_KEYS.UPDATE_PATCH_PENALTY, validPenalty);
    this.invalidateCache(SETTINGS_KEYS.UPDATE_PATCH_PENALTY);
  }

  /**
   * Get update/patch handling mode
   * - 'penalize': Apply score penalty to update/patch releases
   * - 'hide': Hide update/patch releases from results
   * - 'warn_only': Show warning but don't penalize score
   */
  async getUpdatePatchHandling(): Promise<'penalize' | 'hide' | 'warn_only'> {
    const handling = await this.getCached(SETTINGS_KEYS.UPDATE_PATCH_HANDLING);
    if (handling === 'hide' || handling === 'warn_only') {
      return handling;
    }
    return 'penalize'; // Default
  }

  /**
   * Set update/patch handling mode
   */
  async setUpdatePatchHandling(handling: 'penalize' | 'hide' | 'warn_only'): Promise<void> {
    logger.info(`Setting update/patch handling: ${handling}`);
    await settingsRepository.set(SETTINGS_KEYS.UPDATE_PATCH_HANDLING, handling);
    this.invalidateCache(SETTINGS_KEYS.UPDATE_PATCH_HANDLING);
  }

  /**
   * Get trending games cache refresh interval in minutes
   */
  async getTrendingGamesCacheInterval(): Promise<number> {
    const interval = await this.getCachedJSON<number>(SETTINGS_KEYS.TRENDING_GAMES_CACHE_INTERVAL);
    return interval ?? 15; // Default: 15 minutes
  }

  /**
   * Set trending games cache refresh interval in minutes
   */
  async setTrendingGamesCacheInterval(minutes: number): Promise<void> {
    const validMinutes = Math.max(5, Math.min(60, minutes)); // 5 mins to 1 hour
    logger.info(`Setting trending games cache interval: ${validMinutes} minutes`);
    await settingsRepository.setJSON(SETTINGS_KEYS.TRENDING_GAMES_CACHE_INTERVAL, validMinutes);
    this.invalidateCache(SETTINGS_KEYS.TRENDING_GAMES_CACHE_INTERVAL);
  }

  /**
   * Get top torrents cache refresh interval in minutes
   */
  async getTopTorrentsCacheInterval(): Promise<number> {
    const interval = await this.getCachedJSON<number>(SETTINGS_KEYS.TOP_TORRENTS_CACHE_INTERVAL);
    return interval ?? 5; // Default: 5 minutes
  }

  /**
   * Set top torrents cache refresh interval in minutes
   */
  async setTopTorrentsCacheInterval(minutes: number): Promise<void> {
    const validMinutes = Math.max(1, Math.min(30, minutes)); // 1 min to 30 mins
    logger.info(`Setting top torrents cache interval: ${validMinutes} minutes`);
    await settingsRepository.setJSON(SETTINGS_KEYS.TOP_TORRENTS_CACHE_INTERVAL, validMinutes);
    this.invalidateCache(SETTINGS_KEYS.TOP_TORRENTS_CACHE_INTERVAL);
  }

  /**
   * Get SABnzbd category
   */
  async getSabnzbdCategory(): Promise<string> {
    const category = await this.getCached(SETTINGS_KEYS.SABNZBD_CATEGORY);
    return category || 'gamearr';
  }

  /**
   * Get Discord webhook URL
   */
  async getDiscordWebhookUrl(): Promise<string | null> {
    return this.getSetting(SETTINGS_KEYS.DISCORD_WEBHOOK_URL);
  }

  /**
   * Set Discord webhook URL
   */
  async setDiscordWebhookUrl(url: string): Promise<void> {
    logger.info('Setting Discord webhook URL');
    await settingsRepository.set(SETTINGS_KEYS.DISCORD_WEBHOOK_URL, url);
    this.invalidateCache(SETTINGS_KEYS.DISCORD_WEBHOOK_URL);
  }

  /**
   * Get a setting value (with env var fallback and caching)
   */
  async getSetting(key: string): Promise<string | null> {
    const dbValue = await this.getCached(key);
    if (dbValue !== null) {
      return dbValue;
    }

    // Fall back to environment variable if available
    const envVarName = ENV_VAR_FALLBACKS[key];
    if (envVarName && process.env[envVarName]) {
      return process.env[envVarName] as string;
    }

    return null;
  }

  /**
   * Set a setting value
   */
  async setSetting(key: string, value: string): Promise<void> {
    await settingsRepository.set(key, value);
    this.invalidateCache(key);
  }

  /**
   * Delete a setting
   */
  async deleteSetting(key: string): Promise<void> {
    await settingsRepository.delete(key);
    this.invalidateCache(key);
  }

  /**
   * Get a setting value from database only (no env var fallback)
   * Use this for setup status checks where we need to know if the user
   * has explicitly configured settings vs relying on environment variables
   */
  async getSettingFromDb(key: string): Promise<string | null> {
    return this.getCached(key);
  }

  /**
   * Get all settings (for display purposes, hide sensitive values)
   */
  async getAllSettings(): Promise<Record<string, SettingValue>> {
    const allSettings = await settingsRepository.getAll();
    const settingsMap: Record<string, SettingValue> = {};

    for (const setting of allSettings) {
      // Hide sensitive values
      if (
        setting.key.includes('password') ||
        setting.key.includes('secret') ||
        setting.key.includes('api_key')
      ) {
        settingsMap[setting.key] = '***HIDDEN***';
      } else {
        try {
          settingsMap[setting.key] = JSON.parse(setting.value) as SettingValue;
        } catch {
          // Value is not valid JSON, use as plain string (this is expected for string settings)
          settingsMap[setting.key] = setting.value;
        }
      }
    }

    return settingsMap;
  }

  /**
   * Migrate settings from old keys to new keys
   * This handles settings format changes and key renames
   * @returns Object with counts of migrated and failed migrations
   */
  async migrateSettings(): Promise<{
    migrated: number;
    failed: number;
    details: Array<{ oldKey: string; newKey: string; success: boolean; error?: string }>;
  }> {
    // Define key migrations: oldKey -> newKey
    // This list can be expanded as settings evolve
    const keyMigrations: Array<{ oldKey: string; newKey: string; transform?: (value: string) => string }> = [
      // Example migrations that might occur during app evolution:
      // { oldKey: 'prowlarr_host', newKey: 'prowlarr_url' },
      // { oldKey: 'qbit_host', newKey: 'qbittorrent_host' },
      // { oldKey: 'qbit_user', newKey: 'qbittorrent_username' },
      // { oldKey: 'qbit_pass', newKey: 'qbittorrent_password' },
      // { oldKey: 'indexer_categories', newKey: 'prowlarr_categories' },
      // { oldKey: 'download_category', newKey: 'qbittorrent_category' },
    ];

    const results: Array<{ oldKey: string; newKey: string; success: boolean; error?: string }> = [];
    let migrated = 0;
    let failed = 0;

    for (const migration of keyMigrations) {
      try {
        // Check if old key exists
        const oldValue = await settingsRepository.get(migration.oldKey);
        if (oldValue === null) {
          // Old key doesn't exist, no migration needed
          continue;
        }

        // Check if new key already exists (don't overwrite)
        const newValue = await settingsRepository.get(migration.newKey);
        if (newValue !== null) {
          logger.info(
            `Migration skipped: ${migration.oldKey} -> ${migration.newKey} (new key already exists)`
          );
          results.push({
            oldKey: migration.oldKey,
            newKey: migration.newKey,
            success: true,
            error: 'New key already exists, migration skipped',
          });
          continue;
        }

        // Apply transformation if provided
        const valueToMigrate = migration.transform ? migration.transform(oldValue) : oldValue;

        // Set new key with migrated value
        await settingsRepository.set(migration.newKey, valueToMigrate);

        // Delete old key
        await settingsRepository.delete(migration.oldKey);

        // Invalidate cache for both keys
        this.invalidateCache(migration.oldKey);
        this.invalidateCache(migration.newKey);

        logger.info(`Migrated setting: ${migration.oldKey} -> ${migration.newKey}`);
        results.push({
          oldKey: migration.oldKey,
          newKey: migration.newKey,
          success: true,
        });
        migrated++;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        logger.error(`Failed to migrate setting ${migration.oldKey} -> ${migration.newKey}:`, error);
        results.push({
          oldKey: migration.oldKey,
          newKey: migration.newKey,
          success: false,
          error: errorMessage,
        });
        failed++;
      }
    }

    logger.info(`Settings migration complete: ${migrated} migrated, ${failed} failed`);
    return { migrated, failed, details: results };
  }

  /**
   * Migrate a single setting from old key to new key
   * Useful for ad-hoc migrations or testing
   * @param oldKey The old setting key
   * @param newKey The new setting key
   * @param transform Optional transformation function for the value
   * @returns true if migration was performed, false if skipped (no old value or new key exists)
   */
  async migrateSingleSetting(
    oldKey: string,
    newKey: string,
    transform?: (value: string) => string
  ): Promise<boolean> {
    // Check if old key exists
    const oldValue = await settingsRepository.get(oldKey);
    if (oldValue === null) {
      logger.info(`Migration skipped: ${oldKey} does not exist`);
      return false;
    }

    // Check if new key already exists (don't overwrite)
    const newValue = await settingsRepository.get(newKey);
    if (newValue !== null) {
      logger.info(`Migration skipped: ${newKey} already exists`);
      return false;
    }

    // Apply transformation if provided
    const valueToMigrate = transform ? transform(oldValue) : oldValue;

    // Set new key with migrated value
    await settingsRepository.set(newKey, valueToMigrate);

    // Delete old key
    await settingsRepository.delete(oldKey);

    // Invalidate cache for both keys
    this.invalidateCache(oldKey);
    this.invalidateCache(newKey);

    logger.info(`Migrated setting: ${oldKey} -> ${newKey}`);
    return true;
  }
}

// Singleton instance
export const settingsService = new SettingsService();

// Export keys for use in other services
export { SETTINGS_KEYS };
