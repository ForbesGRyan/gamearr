import type { GameSearchResult } from '../integrations/igdb/types';

/**
 * games.igdbGameType / igdbVersionParent from an IGDB result. A missing game type is stored
 * as null so the metadata job fetches it later; pass fetched when the result came straight
 * from IGDB, so a game IGDB has no type for is stored as -1 and not fetched again.
 */
export function igdbEditionFields(
  result: Pick<GameSearchResult, 'igdbGameType' | 'igdbVersionParent'>,
  fetched = false,
): { igdbGameType: number | null; igdbVersionParent: number | null } {
  return {
    igdbGameType: result.igdbGameType ?? (fetched ? -1 : null),
    igdbVersionParent: result.igdbVersionParent ?? null,
  };
}
