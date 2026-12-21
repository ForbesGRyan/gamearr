// IGDB API response types

// IGDB website category types
export const IGDB_WEBSITE_CATEGORIES = {
  OFFICIAL: 1,
  WIKIA: 2,
  WIKIPEDIA: 3,
  FACEBOOK: 4,
  TWITTER: 5,
  TWITCH: 6,
  INSTAGRAM: 8,
  YOUTUBE: 9,
  IPHONE: 10,
  IPAD: 11,
  ANDROID: 12,
  STEAM: 13,
  REDDIT: 14,
  ITCH: 15,
  EPIC: 16,
  GOG: 17,
  DISCORD: 18,
} as const;

export interface IGDBWebsite {
  id: number;
  category: number;
  url: string;
}

export interface IGDBGame {
  id: number;
  name: string;
  cover?: {
    id: number;
    url?: string;
    image_id: string;
  };
  first_release_date?: number; // Unix timestamp
  // Platforms can be array of IDs (when not expanded) or objects (when expanded)
  platforms?: number[] | Array<{
    id: number;
    name: string;
  }>;
  summary?: string;
  storyline?: string;
  genres?: Array<{
    id: number;
    name: string;
  }>;
  rating?: number;
  aggregated_rating?: number;
  total_rating?: number;
  category?: number; // 0 = main game, 1 = DLC, 2 = expansion, etc.
  game_type?: number; // 0 main, 3 bundle, 8 remake, 9 remaster, 10 expanded game, 11 port, ...
  version_parent?: number; // base game's id when this entry is an edition of it
  game_modes?: Array<{
    id: number;
    name: string;
  }>;
  involved_companies?: Array<{
    id: number;
    company: {
      id: number;
      name: string;
    };
    developer: boolean;
    publisher: boolean;
  }>;
  similar_games?: Array<{
    id: number;
    name: string;
    cover?: {
      image_id: string;
    };
  }>;
  multiplayer_modes?: IGDBMultiplayerMode[];
  themes?: Array<{
    id: number;
    name: string;
  }>;
  websites?: IGDBWebsite[];
}

export interface IGDBAuthResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

export interface IGDBSearchParams {
  search: string;
  limit?: number;
  offset?: number;
}

export interface GameSearchResult {
  igdbId: number;
  title: string;
  year?: number;
  coverUrl?: string;
  summary?: string;
  platforms?: string[];
  // Extended metadata
  genres?: string[];
  totalRating?: number;
  developer?: string;
  publisher?: string;
  gameModes?: string[];
  similarGames?: Array<{
    igdbId: number;
    name: string;
    coverUrl?: string;
  }>;
  multiplayer?: MultiplayerInfo;
  themes?: string[];
  // IGDB edition info (see games.igdbGameType / igdbVersionParent)
  igdbGameType?: number;
  igdbVersionParent?: number;
  // External store IDs (extracted from IGDB websites)
  steamAppId?: number;
  gogId?: string;
  epicId?: string;
}

// Multiplayer modes
export interface IGDBMultiplayerMode {
  id: number;
  campaigncoop?: boolean;
  dropin?: boolean;
  lancoop?: boolean;
  offlinecoop?: boolean;
  offlinecoopmax?: number;
  offlinemax?: number;
  onlinecoop?: boolean;
  onlinecoopmax?: number;
  onlinemax?: number;
  platform?: number;
  splitscreen?: boolean;
  splitscreenonline?: boolean;
}

export interface MultiplayerInfo {
  hasOnlineCoop: boolean;
  hasOfflineCoop: boolean;
  hasLanCoop: boolean;
  hasSplitscreen: boolean;
  maxOnlinePlayers?: number;
  maxOfflinePlayers?: number;
  hasCampaignCoop: boolean;
  hasDropIn: boolean;
}

// Popularity API types
export interface PopularityType {
  id: number;
  name: string;
  popularity_source: number;
  updated_at?: number;
}

export interface PopularityPrimitive {
  id: number;
  game_id: number;
  popularity_type: number;
  value: number;
}

export interface PopularGame {
  game: GameSearchResult;
  popularityValue: number;
  popularityType: number;
  rank: number;
  // Added at request time from library state
  libraryPlatforms?: string[];
  inLibrary?: boolean;
}
