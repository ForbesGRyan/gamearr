import { useEffect, useState } from 'react';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Release, SearchResult } from '../api/client';
import { platformKey } from '../../../shared/platform';

const route = getRouteApi('/_auth/search');
import {
  useSearchGames,
  useManualSearchReleases,
  useAddGame,
  useUpdateGameStores,
  useGrabRelease,
} from '../queries';
import GameSelectionModal from '../components/GameSelectionModal';
import { getGameSlugs } from '../utils/slug';
import { SUCCESS_MESSAGE_TIMEOUT_MS } from '../utils/constants';
import {
  SearchHeader,
  SearchTabs,
  SearchForm,
  SearchResults,
  ErrorMessage,
  SuccessMessage,
  SearchMode,
  SortField,
  SortDirection,
} from '../components/search';

function Search() {
  const navigate = useNavigate();
  const search = route.useSearch();
  const routeNavigate = route.useNavigate();

  // Derive search mode + query directly from URL - single source of truth
  const searchMode: SearchMode = search.tab === 'releases' ? 'releases' : 'games';
  const submittedQuery = search.q ?? '';
  const hasSearched = submittedQuery.trim().length > 0;

  // Local input state mirrors URL but lets the user edit without firing a search.
  const [query, setQuery] = useState(submittedQuery);
  const [errorOverride, setErrorOverride] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Sync input back from URL when it changes externally (back/forward, deep link).
  useEffect(() => {
    setQuery(submittedQuery);
  }, [submittedQuery]);

  // Games search state
  const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [selectedLibraryId, setSelectedLibraryId] = useState<number | null>(null);
  const [addingGameId, setAddingGameId] = useState<number | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<Record<number, string>>({});
  const [selectedLibraries, setSelectedLibraries] = useState<Record<number, number | null>>({});

  // Releases search state
  const [releasePlatform, setReleasePlatform] = useState<string>('PC');
  const [sortField, setSortField] = useState<SortField>('seeders');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [isGameModalOpen, setIsGameModalOpen] = useState(false);
  const [selectedRelease, setSelectedRelease] = useState<Release | null>(null);

  const gamesSearchQuery = useSearchGames(submittedQuery, {
    enabled: searchMode === 'games' && submittedQuery.trim().length > 0,
  });
  const releasesSearchQuery = useManualSearchReleases(submittedQuery, {
    enabled: searchMode === 'releases' && submittedQuery.trim().length > 0,
    platform: releasePlatform,
  });

  const addGameMutation = useAddGame();
  const updateStoresMutation = useUpdateGameStores();
  const grabReleaseMutation = useGrabRelease();

  const gameResults = (gamesSearchQuery.data ?? []) as SearchResult[];
  const releases = (releasesSearchQuery.data ?? []) as Release[];

  const isLoading =
    searchMode === 'games'
      ? gamesSearchQuery.isFetching
      : releasesSearchQuery.isFetching;

  const activeQueryError =
    searchMode === 'games' ? gamesSearchQuery.error : releasesSearchQuery.error;
  const queryErrorMessage = activeQueryError
    ? ((activeQueryError as Error).message ||
        `Failed to search for ${searchMode}`)
    : null;
  const error = errorOverride ?? queryErrorMessage;

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setErrorOverride('Please enter a search query');
      return;
    }

    setErrorOverride(null);
    routeNavigate({
      search: (prev) => ({ ...prev, q: trimmed }),
      replace: true,
      viewTransition: false,
    });
  };

  const handleModeChange = (mode: SearchMode) => {
    // Keep `q` so switching tabs runs the same query in the new mode.
    routeNavigate({
      search: (prev) => ({ ...prev, tab: mode === 'games' ? undefined : mode }),
      replace: true,
    });
    setErrorOverride(null);
    setSuccessMessage(null);
  };

  const handleAddGame = async (game: SearchResult, shouldSearchReleases: boolean = false) => {
    setAddingGameId(game.igdbId);
    setErrorOverride(null);
    // Default to the first platform not already in the library
    const owned = new Set((game.libraryPlatforms ?? []).map(platformKey));
    const chosen = selectedPlatforms[game.igdbId];
    const platform =
      (chosen && !owned.has(platformKey(chosen)) ? chosen : undefined) ||
      game.platforms?.find((p) => !owned.has(platformKey(p))) ||
      game.platforms?.[0];
    const perCardLibrary = selectedLibraries[game.igdbId];
    const libraryId =
      perCardLibrary !== undefined ? perCardLibrary : selectedLibraryId;

    try {
      // Add the game first (using first store for legacy field)
      const added = await addGameMutation.mutateAsync({
        igdbId: game.igdbId,
        monitored: true,
        store: selectedStores[0] || null,
        libraryId: libraryId ?? undefined,
        platform,
      });

      // If multiple stores selected, update stores via the dedicated endpoint
      if (selectedStores.length > 0) {
        await updateStoresMutation.mutateAsync({
          id: added.id,
          stores: selectedStores,
        });
      }

      setSuccessMessage(`Added "${game.title}" to your library`);
      setTimeout(() => setSuccessMessage(null), SUCCESS_MESSAGE_TIMEOUT_MS);
      if (shouldSearchReleases) {
        navigate({
          to: '/game/$platform/$slug',
          params: getGameSlugs(added.platform, added.title),
          search: { tab: 'releases' },
        });
      }
    } catch (err) {
      setErrorOverride(
        err instanceof Error && err.message ? err.message : 'Failed to add game'
      );
    } finally {
      setAddingGameId(null);
    }
  };

  const handlePlatformChange = (igdbId: number, platform: string) => {
    setSelectedPlatforms((prev) => ({ ...prev, [igdbId]: platform }));
  };

  const handleCardLibraryChange = (igdbId: number, libraryId: number | null) => {
    setSelectedLibraries((prev) => ({ ...prev, [igdbId]: libraryId }));
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  const handleGrabRelease = (release: Release) => {
    setSelectedRelease(release);
    setIsGameModalOpen(true);
    setErrorOverride(null);
    setSuccessMessage(null);
  };

  const handleGameSelected = async (gameId: number) => {
    if (!selectedRelease) return;
    const release = selectedRelease;

    try {
      await grabReleaseMutation.mutateAsync({ gameId, release });
      setSuccessMessage(`Successfully grabbed "${release.title}"`);
      setTimeout(() => setSuccessMessage(null), SUCCESS_MESSAGE_TIMEOUT_MS);
    } catch (err) {
      setErrorOverride(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to grab release'
      );
    } finally {
      setSelectedRelease(null);
    }
  };

  return (
    <div>
      <SearchHeader searchMode={searchMode} />
      <SearchTabs searchMode={searchMode} onModeChange={handleModeChange} />
      <SearchForm
        query={query}
        onQueryChange={setQuery}
        onSubmit={handleSearch}
        isLoading={isLoading}
        searchMode={searchMode}
        selectedStores={selectedStores}
        onStoresChange={setSelectedStores}
        selectedLibraryId={selectedLibraryId}
        onLibraryChange={setSelectedLibraryId}
        releasePlatform={releasePlatform}
        onReleasePlatformChange={setReleasePlatform}
      />

      {error && <ErrorMessage message={error} />}
      {successMessage && <SuccessMessage message={successMessage} />}

      <SearchResults
        searchMode={searchMode}
        isLoading={isLoading}
        hasSearched={hasSearched}
        query={query}
        gameResults={gameResults}
        addingGameId={addingGameId}
        selectedPlatforms={selectedPlatforms}
        onPlatformChange={handlePlatformChange}
        selectedLibraries={selectedLibraries}
        defaultLibraryId={selectedLibraryId}
        onCardLibraryChange={handleCardLibraryChange}
        onAddGame={handleAddGame}
        releases={releases}
        sortField={sortField}
        sortDirection={sortDirection}
        onSort={handleSort}
        onGrab={handleGrabRelease}
      />

      <GameSelectionModal
        isOpen={isGameModalOpen}
        onClose={() => {
          setIsGameModalOpen(false);
          setSelectedRelease(null);
        }}
        onSelect={handleGameSelected}
        releaseName={selectedRelease?.title || ''}
      />
    </div>
  );
}

export default Search;
