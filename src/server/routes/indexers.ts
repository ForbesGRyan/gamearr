import { Hono } from 'hono';
import { z } from 'zod';
import { indexerService } from '../services/IndexerService';
import { cacheService } from '../services/CacheService';
import { settingsService } from '../services/SettingsService';
import { ProwlarrClient } from '../integrations/prowlarr/ProwlarrClient';
import { logger } from '../utils/logger';
import { formatErrorResponse, getHttpStatusCode, ErrorCode } from '../utils/errors';

const prowlarrTestSchema = z.object({
  url: z.string().min(1),
  apiKey: z.string().min(1),
});

const indexers = new Hono();

// GET /api/v1/indexers - List indexers from Prowlarr
indexers.get('/', async (c) => {
  logger.info('GET /api/v1/indexers');

  try {
    const indexerList = await indexerService.getIndexers();
    return c.json({ success: true, data: indexerList });
  } catch (error) {
    logger.error('Failed to fetch indexers:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

// POST /api/v1/indexers - Add indexer
indexers.post('/', async (c) => {
  logger.info('POST /api/v1/indexers');
  // TODO: Implement in Phase 3
  return c.json({ success: true, message: 'Not implemented yet' }, 501);
});

// PUT /api/v1/indexers/:id - Update indexer
indexers.put('/:id', async (c) => {
  const id = c.req.param('id');
  logger.info(`PUT /api/v1/indexers/${id}`);
  // TODO: Implement in Phase 3
  return c.json({ success: true, message: 'Not implemented yet' }, 501);
});

// DELETE /api/v1/indexers/:id - Delete indexer
indexers.delete('/:id', async (c) => {
  const id = c.req.param('id');
  logger.info(`DELETE /api/v1/indexers/${id}`);
  // TODO: Implement in Phase 3
  return c.json({ success: true, message: 'Not implemented yet' }, 501);
});

// POST /api/v1/indexers/test - Test Prowlarr connection
// Accepts credentials in body to test form values without persisting them.
// Falls back to saved settings if body is empty/absent.
indexers.post('/test', async (c) => {
  logger.info('POST /api/v1/indexers/test');

  try {
    let url: string | null | undefined;
    let apiKey: string | null | undefined;

    let body: unknown = null;
    try {
      body = await c.req.json();
    } catch {
      // No JSON body - fall back to saved settings
    }

    const parsed = body ? prowlarrTestSchema.safeParse(body) : null;

    if (parsed?.success) {
      url = parsed.data.url;
      apiKey = parsed.data.apiKey;
    } else {
      url = await settingsService.getSetting('prowlarr_url');
      apiKey = await settingsService.getSetting('prowlarr_api_key');
    }

    if (!url || !apiKey) {
      return c.json({ success: true, data: false, error: 'URL and API key are required' });
    }

    // Throwaway client so the singleton isn't mutated by untrusted form values
    const testClient = new ProwlarrClient(url, apiKey);
    const connected = await testClient.testConnection();
    return c.json({ success: true, data: connected });
  } catch (error) {
    logger.error('Prowlarr connection test failed:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

// GET /api/v1/indexers/torrents - Get top torrents from indexers
indexers.get('/torrents', async (c) => {
  const rawQuery = c.req.query('query');
  const query = rawQuery?.trim() || '';
  const limitParam = c.req.query('limit');
  const maxAgeParam = c.req.query('maxAge');

  // Parse and validate numeric params with defaults
  const limit = limitParam ? parseInt(limitParam) : 50;
  const maxAgeDays = maxAgeParam ? parseInt(maxAgeParam) : 30;

  // Validate params
  if (limitParam && (isNaN(limit) || limit < 1)) {
    return c.json({ success: false, error: 'Invalid limit parameter', code: ErrorCode.VALIDATION_ERROR }, 400);
  }
  if (maxAgeParam && (isNaN(maxAgeDays) || maxAgeDays < 1)) {
    return c.json({ success: false, error: 'Invalid maxAge parameter', code: ErrorCode.VALIDATION_ERROR }, 400);
  }

  logger.info(`GET /api/v1/indexers/torrents - query: ${query || '<top>'}, limit: ${limit}, maxAge: ${maxAgeDays} days`);

  try {
    // No user query → "top torrents" path: cached, category-scoped RSS
    if (!query) {
      const cached = await cacheService.getTopTorrents();
      if (cached) {
        logger.debug('Returning cached top torrents');
        const now = new Date();
        const cutoffDate = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);

        const filtered = cached.filter(release => {
          const publishDate = new Date(release.publishedAt);
          return publishDate >= cutoffDate;
        });

        return c.json({
          success: true,
          data: filtered.slice(0, limit),
          cached: true,
        });
      }

      // Cache miss - fetch fresh top torrents (no text query, by category)
      const releases = await indexerService.getTopTorrents(maxAgeDays, 100, 20);
      const now = new Date();
      const cutoffDate = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);
      const filtered = releases.filter(r => new Date(r.publishedAt) >= cutoffDate);
      const sorted = filtered.sort((a, b) => b.seeders - a.seeders);
      return c.json({
        success: true,
        data: sorted.slice(0, limit),
        cached: false,
      });
    }

    // User-provided query - text search over the same platforms as the top view
    const releases = await indexerService.searchMonitoredPlatforms(query);

    // Filter by age
    const now = new Date();
    const cutoffDate = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);

    const filtered = releases.filter(release => {
      const publishDate = new Date(release.publishedAt);
      return publishDate >= cutoffDate;
    });

    // Sort by seeders descending
    const sorted = filtered.sort((a, b) => b.seeders - a.seeders);

    // Return top N results
    return c.json({
      success: true,
      data: sorted.slice(0, limit),
      cached: false,
    });
  } catch (error) {
    logger.error('Failed to fetch torrents:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

export default indexers;
