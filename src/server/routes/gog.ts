import { Hono } from 'hono';
import { GogClient, GogGame } from '../integrations/gog/GogClient';
import { settingsService } from '../services/SettingsService';
import { gameService } from '../services/GameService';
import { gameStoreRepository } from '../repositories/GameStoreRepository';
import { gameEventRepository } from '../repositories/GameEventRepository';
import { IGDBClient } from '../integrations/igdb/IGDBClient';
import type { NewGame } from '../db/schema';
import type { GogImportSSEEvent } from '../../shared/types';
import { formatErrorResponse, getHttpStatusCode, ErrorCode } from '../utils/errors';
import { logger } from '../utils/logger';
import { igdbEditionFields } from '../utils/igdbEdition';

const router = new Hono();

/**
 * Normalize a game title for comparison
 * Handles: Roman numerals, punctuation, case, whitespace
 */
function normalizeTitle(title: string): string {
  let normalized = title.toLowerCase();

  // Convert Roman numerals to Arabic numbers (common in game titles)
  const romanToArabic: [RegExp, string][] = [
    [/\bxiii\b/g, '13'],
    [/\bxii\b/g, '12'],
    [/\bxi\b/g, '11'],
    [/\bviii\b/g, '8'],
    [/\bvii\b/g, '7'],
    [/\bvi\b/g, '6'],
    [/\biv\b/g, '4'],
    [/\bix\b/g, '9'],
    [/\biii\b/g, '3'],
    [/\bii\b/g, '2'],
    [/\bx\b/g, '10'],
    [/\bv\b/g, '5'],
  ];

  for (const [pattern, replacement] of romanToArabic) {
    normalized = normalized.replace(pattern, replacement);
  }

  // Remove punctuation, special characters, and trademark/copyright symbols
  normalized = normalized.replace(/[''`:;,.\-_!?()[\]{}™®©]/g, '');

  // Normalize whitespace
  normalized = normalized.replace(/\s+/g, ' ').trim();

  return normalized;
}

/**
 * Get GOG OAuth authorization URL
 * GET /api/v1/gog/auth/url
 *
 * Note: GOG only allows their own redirect URI (embed.gog.com),
 * so the user must copy the code from the URL after login.
 */
router.get('/auth/url', async (c) => {
  try {
    const authUrl = GogClient.getAuthUrl();
    return c.json({
      success: true,
      data: { url: authUrl },
    });
  } catch (error) {
    logger.error('Failed to get GOG auth URL:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

/**
 * Exchange GOG authorization code for tokens
 * POST /api/v1/gog/auth/exchange
 *
 * After the user logs in on GOG, they are redirected to embed.gog.com
 * with a code parameter. The user copies this code and submits it here.
 */
router.post('/auth/exchange', async (c) => {
  try {
    const { code } = await c.req.json<{ code: string }>();

    if (!code || typeof code !== 'string') {
      return c.json({
        success: false,
        error: 'Authorization code is required',
        code: ErrorCode.VALIDATION_ERROR,
      }, 400);
    }

    // Clean up the code (remove any whitespace or URL parts if user pasted wrong thing)
    const cleanCode = code.trim();

    // Exchange code for tokens
    const tokens = await GogClient.exchangeCode(cleanCode);

    // Save the refresh token
    await settingsService.setSetting('gog_refresh_token', tokens.refreshToken);

    // Test the connection to get username
    const client = new GogClient(tokens.refreshToken);
    const testResult = await client.testConnection();

    logger.info(`GOG OAuth successful for user: ${testResult.username}`);

    return c.json({
      success: true,
      data: {
        username: testResult.username,
      },
    });
  } catch (error) {
    logger.error('GOG code exchange error:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

/**
 * Test GOG connection
 * POST /api/v1/gog/test
 * Optional body: { refreshToken } to test an unsaved token via a transient
 * client. Empty body falls back to the saved refresh_token setting.
 */
router.post('/test', async (c) => {
  try {
    let body: { refreshToken?: string } | null = null;
    try {
      const raw = await c.req.text();
      if (raw) body = JSON.parse(raw);
    } catch {
      body = null;
    }

    const refreshToken =
      (body && body.refreshToken)
        ? body.refreshToken
        : ((await settingsService.getSetting('gog_refresh_token')) as string | null);

    if (!refreshToken) {
      return c.json({
        success: false,
        error: 'GOG refresh token is required',
        code: ErrorCode.NOT_CONFIGURED,
      }, 400);
    }

    const client = new GogClient(refreshToken);
    const result = await client.testConnection();

    if (result.success) {
      return c.json({
        success: true,
        data: { connected: true, username: result.username },
      });
    } else {
      return c.json({
        success: false,
        error: result.error,
        code: ErrorCode.GOG_ERROR,
      }, 502);
    }
  } catch (error) {
    logger.error('GOG connection test failed:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

/**
 * Get owned GOG games
 * GET /api/v1/gog/owned-games
 */
router.get('/owned-games', async (c) => {
  try {
    const refreshToken = await settingsService.getSetting('gog_refresh_token');

    if (!refreshToken) {
      return c.json({
        success: false,
        error: 'GOG refresh token is required',
        code: ErrorCode.NOT_CONFIGURED,
      }, 400);
    }

    const client = new GogClient(refreshToken as string);
    const games = await client.getOwnedGames();

    // Get existing games to mark which ones are already in library with GOG store
    // Dedupe against PC entries only (console copies of the same title are distinct)
    const existingGames = await gameService.getPcGames();
    const existingByTitle = new Map(existingGames.map((g) => [normalizeTitle(g.title), g]));

    // Enrich with import status - only mark as "already in library" if GOG store is already set
    // Check game-store relationships using the new many-to-many table
    const enrichedGames = await Promise.all(
      games.map(async (game) => {
        const existing = existingByTitle.get(normalizeTitle(game.title));
        const hasStore = existing
          ? await gameStoreRepository.hasGameInStore(existing.id, 'gog')
          : false;
        return {
          ...game,
          alreadyInLibrary: hasStore,
        };
      })
    );

    // Sort alphabetically
    enrichedGames.sort((a, b) => a.title.localeCompare(b.title));

    return c.json({
      success: true,
      data: enrichedGames,
    });
  } catch (error) {
    logger.error('Failed to get owned GOG games:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

interface ImportRequest {
  gameIds: number[];
}

/**
 * Import selected GOG games
 * POST /api/v1/gog/import
 */
router.post('/import', async (c) => {
  try {
    const { gameIds } = await c.req.json<ImportRequest>();

    if (!gameIds || !gameIds.length) {
      return c.json({
        success: false,
        error: 'No games selected for import',
        code: ErrorCode.VALIDATION_ERROR,
      }, 400);
    }

    const refreshToken = await settingsService.getSetting('gog_refresh_token');

    if (!refreshToken) {
      return c.json({
        success: false,
        error: 'GOG refresh token is required',
        code: ErrorCode.GOG_NOT_CONFIGURED,
      }, 400);
    }

    // Get IGDB credentials for metadata lookup
    const igdbClientId = await settingsService.getSetting('igdb_client_id');
    const igdbClientSecret = await settingsService.getSetting('igdb_client_secret');

    if (!igdbClientId || !igdbClientSecret) {
      return c.json({
        success: false,
        error: 'IGDB credentials are required for GOG import',
        code: ErrorCode.NOT_CONFIGURED,
      }, 400);
    }

    const gogClient = new GogClient(refreshToken as string);
    const ownedGames = await gogClient.getOwnedGames();

    // Get the GOG store ID for linking games
    const gogStore = await gameStoreRepository.getStoreBySlug('gog');
    if (!gogStore) {
      return c.json({
        success: false,
        error: 'GOG store not found in database. Please run migrations.',
        code: ErrorCode.DATABASE_ERROR,
      }, 500);
    }

    // Filter to selected games
    const selectedGames = ownedGames.filter((g) => gameIds.includes(g.id));

    // Get existing games to check for duplicates
    // Dedupe against PC entries only (console copies of the same title are distinct)
    const existingGames = await gameService.getPcGames();
    const existingNormalizedTitles = new Set(existingGames.map((g) => normalizeTitle(g.title)));
    const existingIgdbIds = new Set(existingGames.map((g) => g.igdbId));

    // Filter out games that already exist by title
    const gamesToImport = selectedGames.filter(
      (g) => !existingNormalizedTitles.has(normalizeTitle(g.title))
    );

    if (gamesToImport.length === 0) {
      return c.json({
        success: true,
        data: {
          imported: 0,
          skipped: selectedGames.length,
          errors: undefined,
        },
      });
    }

    // Batch search all game names on IGDB using multiquery
    const igdbClient = new IGDBClient(
      igdbClientId as string,
      igdbClientSecret as string
    );

    const gameNames = gamesToImport.map((g) => g.title);
    logger.info(`Batch searching ${gameNames.length} GOG games on IGDB...`);
    const igdbResults = await igdbClient.searchGamesBatch(gameNames, 5);
    logger.info(`IGDB batch search complete, got results for ${igdbResults.size} games`);

    let imported = 0;
    let skipped = selectedGames.length - gamesToImport.length;
    const errors: string[] = [];

    for (const gogGame of gamesToImport) {
      try {
        const searchResults = igdbResults.get(gogGame.title) || [];

        if (searchResults.length === 0) {
          errors.push(`Could not find "${gogGame.title}" on IGDB - skipping`);
          continue;
        }

        const exactMatch = searchResults.find(
          (r) => r.title.toLowerCase() === gogGame.title.toLowerCase()
        );
        const igdbData = exactMatch || searchResults[0];

        if (!igdbData?.igdbId) {
          errors.push(`Could not find "${gogGame.title}" on IGDB - skipping`);
          continue;
        }

        if (existingIgdbIds.has(igdbData.igdbId)) {
          skipped++;
          continue;
        }

        existingIgdbIds.add(igdbData.igdbId);

        const gameData: NewGame = {
          title: igdbData.title || gogGame.title,
          year: igdbData.year,
          igdbId: igdbData.igdbId,
          coverUrl: igdbData.coverUrl || gogGame.imageUrl,
          platform: 'PC',
          status: 'downloaded',
          monitored: false,
          updatePolicy: 'ignore',
          summary: igdbData.summary,
          genres: igdbData.genres ? JSON.stringify(igdbData.genres) : null,
          totalRating: igdbData.totalRating ? Math.round(igdbData.totalRating) : null,
          developer: igdbData.developer,
          publisher: igdbData.publisher,
          gameModes: igdbData.gameModes ? JSON.stringify(igdbData.gameModes) : null,
          ...igdbEditionFields(igdbData),
        };

        const newGame = await gameService.createGameIfAbsent(gameData);
        if (!newGame) {
          // Already tracked for this platform (e.g. different PC spelling)
          skipped++;
          continue;
        }
        await gameStoreRepository.addGameToStore(newGame.id, gogStore.id, String(gogGame.id));
        // Record import event
        await gameEventRepository.createGogImportEvent(newGame.id, {
          gogId: gogGame.id,
          gogTitle: gogGame.title,
          matchedTitle: igdbData.title,
          igdbId: igdbData.igdbId,
        });
        imported++;
      } catch (gameError) {
        errors.push(`Failed to import ${gogGame.title}: ${gameError instanceof Error ? gameError.message : 'Unknown error'}`);
      }
    }

    return c.json({
      success: true,
      data: {
        imported,
        skipped,
        errors: errors.length > 0 ? errors : undefined,
      },
    });
  } catch (error) {
    logger.error('GOG import failed:', error);
    return c.json(formatErrorResponse(error), getHttpStatusCode(error) as any);
  }
});

/**
 * Import selected GOG games with SSE progress streaming
 * POST /api/v1/gog/import-stream
 */
router.post('/import-stream', async (c) => {
  const { gameIds } = await c.req.json<ImportRequest>();

  if (!gameIds || !gameIds.length) {
    return c.json({ success: false, error: 'No games selected for import', code: ErrorCode.VALIDATION_ERROR }, 400);
  }

  const refreshToken = await settingsService.getSetting('gog_refresh_token');
  if (!refreshToken) {
    return c.json({ success: false, error: 'GOG refresh token is required', code: ErrorCode.GOG_NOT_CONFIGURED }, 400);
  }

  const igdbClientId = await settingsService.getSetting('igdb_client_id');
  const igdbClientSecret = await settingsService.getSetting('igdb_client_secret');
  if (!igdbClientId || !igdbClientSecret) {
    return c.json({ success: false, error: 'IGDB credentials are required for GOG import', code: ErrorCode.NOT_CONFIGURED }, 400);
  }

  // Get the GOG store ID for linking games
  const gogStore = await gameStoreRepository.getStoreBySlug('gog');
  if (!gogStore) {
    return c.json({ success: false, error: 'GOG store not found in database. Please run migrations.', code: ErrorCode.DATABASE_ERROR }, 500);
  }

  return new Response(
    new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        const send = (data: GogImportSSEEvent) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        };

        try {
          const gogClient = new GogClient(refreshToken as string);
          const ownedGames = await gogClient.getOwnedGames();
          const selectedGames = ownedGames.filter((g) => gameIds.includes(g.id));

          // Get existing games and build lookup maps
          // Dedupe against PC entries only (console copies of the same title are distinct)
          const existingGames = await gameService.getPcGames();
          const existingByTitle = new Map(existingGames.map((g) => [normalizeTitle(g.title), g]));
          const existingByIgdbId = new Map(existingGames.map((g) => [g.igdbId, g]));
          const processedIgdbIds = new Set<number>();

          const igdbClient = new IGDBClient(igdbClientId as string, igdbClientSecret as string);
          const total = selectedGames.length;
          let imported = 0;
          let updated = 0;
          let skipped = 0;
          const errors: string[] = [];

          // Process all selected games
          for (let i = 0; i < selectedGames.length; i++) {
            const gogGame = selectedGames[i];
            const current = i + 1;

            // Check if already exists by title
            const existingByTitleMatch = existingByTitle.get(normalizeTitle(gogGame.title));
            if (existingByTitleMatch) {
              // Add game to GOG store if not already present
              const hasGogStore = await gameStoreRepository.hasGameInStore(existingByTitleMatch.id, 'gog');
              if (!hasGogStore) {
                await gameStoreRepository.addGameToStore(existingByTitleMatch.id, gogStore.id, String(gogGame.id));
                updated++;
                send({ type: 'progress', current, total, game: gogGame.title, status: 'imported' });
              } else {
                skipped++;
                send({ type: 'progress', current, total, game: gogGame.title, status: 'skipped' });
              }
              continue;
            }

            send({ type: 'progress', current, total, game: gogGame.title, status: 'searching' });

            try {
              const searchName = gogGame.title.replace(/[™®©]/g, '').trim();
              const searchResults = await igdbClient.searchGames({ search: searchName, limit: 5 });

              if (searchResults.length === 0) {
                errors.push(`Could not find "${gogGame.title}" on IGDB`);
                send({ type: 'progress', current, total, game: gogGame.title, status: 'error' });
                continue;
              }

              const exactMatch = searchResults.find(
                (r) => r.title.toLowerCase() === gogGame.title.toLowerCase()
              );
              const igdbData = exactMatch || searchResults[0];

              if (!igdbData?.igdbId) {
                errors.push(`Could not find "${gogGame.title}" on IGDB`);
                send({ type: 'progress', current, total, game: gogGame.title, status: 'error' });
                continue;
              }

              // Check if already exists by IGDB ID
              const existingByIgdbIdMatch = existingByIgdbId.get(igdbData.igdbId);
              if (existingByIgdbIdMatch) {
                // Add game to GOG store if not already present
                const hasGogStore = await gameStoreRepository.hasGameInStore(existingByIgdbIdMatch.id, 'gog');
                if (!hasGogStore) {
                  await gameStoreRepository.addGameToStore(existingByIgdbIdMatch.id, gogStore.id, String(gogGame.id));
                  updated++;
                  send({ type: 'progress', current, total, game: gogGame.title, status: 'imported' });
                } else {
                  skipped++;
                  send({ type: 'progress', current, total, game: gogGame.title, status: 'skipped' });
                }
                continue;
              }

              // Skip if we've already processed this IGDB ID in this batch
              if (processedIgdbIds.has(igdbData.igdbId)) {
                skipped++;
                send({ type: 'progress', current, total, game: gogGame.title, status: 'skipped' });
                continue;
              }
              processedIgdbIds.add(igdbData.igdbId);

              const gameData: NewGame = {
                title: igdbData.title || gogGame.title,
                year: igdbData.year,
                igdbId: igdbData.igdbId,
                coverUrl: igdbData.coverUrl || gogGame.imageUrl,
                platform: 'PC',
                status: 'downloaded',
                monitored: false,
                updatePolicy: 'ignore',
                summary: igdbData.summary,
                genres: igdbData.genres ? JSON.stringify(igdbData.genres) : null,
                totalRating: igdbData.totalRating ? Math.round(igdbData.totalRating) : null,
                developer: igdbData.developer,
                publisher: igdbData.publisher,
                gameModes: igdbData.gameModes ? JSON.stringify(igdbData.gameModes) : null,
                ...igdbEditionFields(igdbData),
              };

              const newGame = await gameService.createGameIfAbsent(gameData);
              if (!newGame) {
                // Already tracked for this platform (e.g. different PC spelling)
                skipped++;
                send({ type: 'progress', current, total, game: gogGame.title, status: 'skipped' });
                continue;
              }
              await gameStoreRepository.addGameToStore(newGame.id, gogStore.id, String(gogGame.id));
              // Record import event
              await gameEventRepository.createGogImportEvent(newGame.id, {
                gogId: gogGame.id,
                gogTitle: gogGame.title,
                matchedTitle: igdbData.title,
                igdbId: igdbData.igdbId,
              });
              imported++;
              send({ type: 'progress', current, total, game: igdbData.title, status: 'imported' });
            } catch (gameError) {
              errors.push(`Failed to import ${gogGame.title}: ${gameError instanceof Error ? gameError.message : 'Unknown error'}`);
              send({ type: 'progress', current, total, game: gogGame.title, status: 'error' });
            }
          }

          send({ type: 'complete', imported: imported + updated, skipped, errors: errors.length > 0 ? errors : undefined });
        } catch (error) {
          send({ type: 'error', message: error instanceof Error ? error.message : 'Unknown error' });
        } finally {
          controller.close();
        }
      },
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    }
  );
});

export default router;
