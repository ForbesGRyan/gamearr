import { useState, useEffect, useMemo } from 'react';
import type { Download, SearchResult } from '../api/client';
import { useLibraries } from '../queries/libraries';
import { useSearchGames } from '../queries/search';
import { useAddGame } from '../queries/games';
import { useToast } from '../contexts/ToastContext';
import { CloseIcon, GamepadIcon } from './Icons';
import { platformKey } from '../../../shared/platform';

interface ImportDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
  download: Download | null;
}

function ImportDownloadModal({ isOpen, onClose, onImported, download }: ImportDownloadModalProps) {
  const { addToast } = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  // The submitted query drives the actual fetch — it only updates on form
  // submit or when a new download triggers an auto-search. This keeps typing
  // from firing a request per keystroke.
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { data: libraries = [] } = useLibraries();
  const [selectedLibraryId, setSelectedLibraryId] = useState<number | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<Record<number, string>>({});

  const searchQ = useSearchGames(submittedQuery, {
    enabled: submittedQuery.length > 0,
  });
  const searchResults: SearchResult[] = useMemo(() => searchQ.data ?? [], [searchQ.data]);
  const isSearching = searchQ.isFetching;

  const addGameMutation = useAddGame();
  const isImporting = addGameMutation.isPending;

  // Auto-select first library when data arrives
  useEffect(() => {
    if (isOpen && libraries.length > 0 && selectedLibraryId === null) {
      setSelectedLibraryId(libraries[0].id);
    }
  }, [isOpen, libraries, selectedLibraryId]);

  // Extract game name from torrent name and auto-search
  useEffect(() => {
    if (download) {
      const cleanedName = cleanTorrentName(download.name);
      setSearchQuery(cleanedName);
      setSelectedPlatforms({});
      setSubmittedQuery(cleanedName);
    }
  }, [download]);

  // Initialize platform selection for search results (default to PC if available)
  useEffect(() => {
    const newSelections: Record<number, string> = {};
    for (const game of searchResults) {
      if (game.platforms && game.platforms.length > 0) {
        // Prefer a platform not already in the library, then PC
        const owned = new Set((game.libraryPlatforms ?? []).map(platformKey));
        const addable = game.platforms.filter(p => !owned.has(platformKey(p)));
        const pool = addable.length > 0 ? addable : game.platforms;
        const pcPlatform = pool.find(p => platformKey(p) === 'pc');
        newSelections[game.igdbId] = pcPlatform || pool[0];
      }
    }
    setSelectedPlatforms(prev => ({ ...prev, ...newSelections }));
  }, [searchResults]);

  // Surface query errors via the inline error banner
  useEffect(() => {
    if (searchQ.isError) {
      setError(searchQ.error instanceof Error ? searchQ.error.message : 'Search failed');
    }
  }, [searchQ.isError, searchQ.error]);

  // Handle Escape key to close modal
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
  }, [isOpen, onClose]);

  if (!isOpen || !download) return null;

  // Clean torrent name to extract game title
  function cleanTorrentName(name: string): string {
    let cleaned = name;

    const patternsToRemove = [
      /[-._]?(CODEX|PLAZA|SKIDROW|RELOADED|FitGirl|GOG|Steam|Repack|RUNE|DARKSiDERS|EMPRESS|TiNYiSO|DODI|ElAmigos|KaOs)/gi,
      /[-._]?(x64|x86|Win64|Windows|PC|MacOS|Linux)/gi,
      /[-._]?(v\d+[\d.]*\w*)/gi,
      /[-._]?(Multi\d*|MULTI\d*)/gi,
      /[-._]?(Incl|Including|Update|DLC|Bonus|OST|Soundtrack)/gi,
      /[-._]?(Portable|Proper|REPACK|RIP)/gi,
      /[-._]?\d{4}[-._]?\d{2}[-._]?\d{2}/g,
      /\[.*?\]/g,
      /\(.*?\)/g,
      /[-._]+/g,
    ];

    for (const pattern of patternsToRemove) {
      cleaned = cleaned.replace(pattern, ' ');
    }

    cleaned = cleaned.replace(/\s+/g, ' ').trim();
    return cleaned;
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittedQuery(searchQuery.trim());
  };

  // Library entry for the currently selected platform of a search result (if owned)
  const ownedEntry = (game: SearchResult) => {
    const platform = selectedPlatforms[game.igdbId] || game.platforms?.[0] || 'PC';
    return game.libraryEntries?.find(e => platformKey(e.platform) === platformKey(platform));
  };

  const handleImportGame = async (game: SearchResult) => {
    setError(null);
    try {
      const platform = selectedPlatforms[game.igdbId] || game.platforms?.[0] || 'PC';

      await addGameMutation.mutateAsync({
        igdbId: game.igdbId,
        title: game.title,
        year: game.year,
        platform,
        coverUrl: game.coverUrl,
        summary: game.summary,
        genres: game.genres?.join(', '),
        totalRating: game.totalRating,
        developer: game.developer,
        publisher: game.publisher,
        gameModes: game.gameModes?.join(', '),
        status: 'downloaded',
        monitored: true,
        libraryId: selectedLibraryId || undefined,
        importSource: download ? {
          type: 'download' as const,
          torrentName: download.name,
          torrentHash: download.hash || download.id || '',
        } : undefined,
      });
      addToast(`Imported ${game.title} to library`, 'success');
      onImported();
      onClose();
      setSearchQuery('');
      setSubmittedQuery('');
      setSelectedPlatforms({});
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to import game';
      setError(message);
      addToast(message, 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/90 flex items-center justify-center z-50 md:p-4">
      <div className="fixed inset-0 md:inset-auto md:relative md:w-[56rem] md:max-h-[90vh] w-full h-full md:h-auto bg-gray-900 md:rounded-lg flex flex-col shadow-2xl border-0 md:border border-gray-600">
        <div className="sticky top-0 bg-gray-700 flex items-center justify-between p-4 md:p-6 border-b border-gray-600 md:rounded-t-lg flex-shrink-0 z-10">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl md:text-2xl font-bold text-white">Import to Library</h2>
            <p className="text-sm text-gray-300 mt-1 truncate" title={download.name}>
              {download.name}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-gray-300 hover:text-white min-h-[44px] min-w-[44px] flex items-center justify-center ml-4"
          >
            <CloseIcon className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="p-4 md:p-6 border-b border-gray-600">
            <form onSubmit={handleSearch} className="flex flex-col md:flex-row gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search for a game..."
                className="bg-gray-600 flex-1 px-4 py-2 min-h-[44px] rounded border border-gray-600 focus:border-blue-500 focus:outline-none text-white"
              />
              <button
                type="submit"
                disabled={isSearching || !searchQuery.trim()}
                className="bg-blue-600 hover:bg-blue-700 px-6 py-2 min-h-[44px] rounded transition disabled:opacity-50 disabled:cursor-not-allowed text-white"
              >
                {isSearching ? 'Searching...' : 'Search'}
              </button>
            </form>

            {libraries.length > 0 && (
              <div className="mt-4">
                <label htmlFor="import-download-library" className="block text-sm font-medium text-gray-300 mb-2">
                  Add to Library
                </label>
                <select
                  id="import-download-library"
                  value={selectedLibraryId || ''}
                  onChange={(e) => setSelectedLibraryId(e.target.value ? Number(e.target.value) : null)}
                  className="w-full bg-gray-600 border border-gray-600 rounded px-4 py-2 min-h-[44px] text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">No Library (General)</option>
                  {libraries.map((lib) => (
                    <option key={lib.id} value={lib.id}>
                      {lib.name} {lib.platform ? `(${lib.platform})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {error && (
              <div className="bg-red-900 mt-3 p-3 border border-red-700 rounded text-red-200 text-sm">
                {error}
              </div>
            )}
          </div>

          <div className="p-4 md:p-6">
            {searchResults.length === 0 ? (
              <div className="text-center text-gray-200 py-12">
                {isSearching ? 'Searching...' : 'Search for a game to import'}
              </div>
            ) : (
              <div className="space-y-3">
                {searchResults.map((game) => (
                  <div
                    key={game.igdbId}
                    className="bg-gray-600 hover:bg-gray-500 flex gap-4 rounded-lg p-4 transition border border-gray-600"
                  >
                    <div className="bg-gray-500 w-16 h-22 md:w-20 md:h-28 rounded flex-shrink-0">
                      {game.coverUrl ? (
                        <img
                          src={game.coverUrl}
                          alt={game.title}
                          className="w-full h-full object-cover rounded"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-gray-400">
                          <GamepadIcon className="w-8 h-8" />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-base md:text-lg text-white">
                        {game.title}
                        {game.year && (
                          <span className="text-gray-300 ml-2">({game.year})</span>
                        )}
                      </h3>
                      {game.platforms && game.platforms.length > 1 ? (
                        <div className="mt-1">
                          <select
                            value={selectedPlatforms[game.igdbId] || game.platforms[0]}
                            onChange={(e) => setSelectedPlatforms(prev => ({
                              ...prev,
                              [game.igdbId]: e.target.value
                            }))}
                            className="bg-gray-700 text-sm text-gray-200 border border-gray-600 rounded px-2 py-1 min-h-[44px] focus:outline-none focus:border-blue-500"
                          >
                            {game.platforms.map((platform) => (
                              <option key={platform} value={platform}>
                                {platform}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : game.platforms && (
                        <p className="text-sm text-gray-300 mt-1">
                          {game.platforms[0]}
                        </p>
                      )}
                      {game.summary && (
                        <p className="text-sm text-gray-200 mt-2 line-clamp-2 hidden md:block">
                          {game.summary}
                        </p>
                      )}
                    </div>

                    <div className="flex-shrink-0 flex items-center">
                      {ownedEntry(game) ? (
                        <a
                          href={`/games/${ownedEntry(game)!.id}`}
                          onClick={onClose}
                          className="bg-blue-600 hover:bg-blue-700 px-4 py-2 min-h-[44px] rounded transition text-white text-center"
                        >
                          View in Library
                        </a>
                      ) : (
                        <button
                          onClick={() => handleImportGame(game)}
                          disabled={isImporting}
                          className="bg-green-600 hover:bg-green-700 px-4 py-2 min-h-[44px] rounded transition disabled:opacity-50 disabled:cursor-not-allowed text-white"
                        >
                          {isImporting ? 'Importing...' : 'Import'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 bg-gray-800 border-t border-gray-700 p-4 flex-shrink-0">
          <button
            onClick={onClose}
            className="w-full md:w-auto bg-gray-600 hover:bg-gray-500 px-4 py-2 min-h-[44px] rounded transition text-white"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export default ImportDownloadModal;
