import { useState } from 'react';
import { CONSOLE_CATEGORIES, DEFAULT_PLATFORM_CATEGORIES } from '../../../../shared/categories';
import { platformKey, platformLabel } from '../../../../shared/platform';
import { useGames } from '../../queries/games';
import { usePlatformCategories, useUpdatePlatformCategories } from '../../queries/settings';
import { useToast } from '../../contexts/ToastContext';

const FALLBACK_CATEGORIES = [1000];

type Overrides = Record<string, number[]>;

function findByKey<T>(map: Record<string, T>, key: string): [string, T] | undefined {
  return Object.entries(map).find(([name]) => platformKey(name) === key);
}

export default function PlatformCategoriesTable() {
  const { addToast } = useToast();
  const gamesQuery = useGames();
  const platformsQuery = usePlatformCategories();
  const updatePlatforms = useUpdatePlatformCategories();

  // null = untouched; render straight from the server value until the user edits.
  const [draft, setDraft] = useState<Overrides | null>(null);

  if (platformsQuery.isLoading) {
    return (
      <div className="bg-gray-800 rounded-lg p-4 md:p-6">
        <h3 className="text-lg md:text-xl font-semibold mb-4">Platform Categories</h3>
        <p className="text-gray-400">Loading platform categories...</p>
      </div>
    );
  }

  if (platformsQuery.error || !platformsQuery.data) {
    return (
      <div className="bg-gray-800 rounded-lg p-4 md:p-6">
        <h3 className="text-lg md:text-xl font-semibold mb-4">Platform Categories</h3>
        <div className="p-3 bg-red-900 bg-opacity-50 border border-red-700 rounded text-red-200 text-sm">
          {platformsQuery.error instanceof Error
            ? platformsQuery.error.message
            : 'Failed to load platform categories'}
        </div>
      </div>
    );
  }

  const defaults = platformsQuery.data.defaults ?? DEFAULT_PLATFORM_CATEGORIES;
  const serverOverrides = platformsQuery.data.overrides ?? {};
  const overrides = draft ?? serverOverrides;
  const isDirty = JSON.stringify(overrides) !== JSON.stringify(serverOverrides);

  // Rows: union of defaults, saved overrides and library platforms, deduped by platformKey (PC excluded).
  const rowNames = new Map<string, string>();
  const addRow = (name: string) => {
    const key = platformKey(name);
    if (key && key !== 'pc' && !rowNames.has(key)) rowNames.set(key, name);
  };
  Object.keys(overrides).forEach(addRow);
  Object.keys(defaults).forEach(addRow);
  (gamesQuery.data ?? []).forEach((game) => addRow(game.platform));
  const rows = [...rowNames.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const setOverride = (key: string, name: string, ids: number[]) => {
    const next: Overrides = {};
    for (const [k, v] of Object.entries(overrides)) {
      if (platformKey(k) !== key) next[k] = v;
    }
    // Empty means "no override" (an empty list would search every category).
    if (ids.length > 0) next[name] = ids;
    setDraft(next);
  };

  const handleSave = async () => {
    try {
      await updatePlatforms.mutateAsync(overrides);
      setDraft(null);
      addToast('Platform categories saved!', 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to save platform categories', 'error');
    }
  };

  const isSaving = updatePlatforms.isPending;

  return (
    <div className="bg-gray-800 rounded-lg p-4 md:p-6">
      <h3 className="text-lg md:text-xl font-semibold mb-2">Platform Categories</h3>
      <p className="text-gray-400 mb-4 text-sm">
        Choose which Prowlarr categories are searched for each console platform. Clearing every
        category on a row restores its default.
      </p>

      <div className="space-y-3">
        <div className="p-3 bg-gray-700 rounded flex flex-wrap items-center gap-2">
          <span className="font-medium">PC</span>
          <span className="text-sm text-gray-400">Uses global categories above</span>
        </div>

        {rows.map(({ key, name }) => {
          const override = findByKey(overrides, key);
          const effective =
            override?.[1] ?? findByKey(defaults, key)?.[1] ?? FALLBACK_CATEGORIES;
          const isOverridden = override !== undefined;
          return (
            <div key={key} className="p-3 bg-gray-700 rounded">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className="font-medium">{platformLabel(name)}</span>
                <span className="text-xs text-gray-500">{name}</span>
                {isOverridden && (
                  <span className="text-xs bg-purple-700 px-2 py-0.5 rounded">Custom</span>
                )}
                <button
                  onClick={() => setOverride(key, name, [])}
                  disabled={!isOverridden || isSaving}
                  className="ml-auto text-sm text-blue-400 hover:text-blue-300 disabled:opacity-40 disabled:cursor-not-allowed min-h-[44px] md:min-h-0 px-2"
                >
                  Reset to default
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {[
                  ...CONSOLE_CATEGORIES,
                  ...effective
                    .filter((id) => !CONSOLE_CATEGORIES.some((c) => c.id === id))
                    .map((id) => ({ id, name: 'custom' })),
                ].map((category) => {
                  const checked = effective.includes(category.id);
                  return (
                    <label
                      key={category.id}
                      className={`flex items-center p-2 rounded cursor-pointer transition min-h-[44px] ${
                        checked
                          ? 'bg-blue-900 bg-opacity-30 border border-blue-700'
                          : 'bg-gray-800 hover:bg-gray-750 border border-transparent'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setOverride(
                            key,
                            override?.[0] ?? name,
                            checked
                              ? effective.filter((id) => id !== category.id)
                              : [...effective, category.id]
                          )
                        }
                        className="mr-3 w-5 h-5 flex-shrink-0"
                      />
                      <span className={`text-sm ${checked ? 'text-blue-300' : 'text-white'}`}>
                        {category.name}
                      </span>
                      <span className="text-xs text-gray-500 ml-2">({category.id})</span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-col sm:flex-row gap-3 pt-4 mt-4 border-t border-gray-700">
        <button
          onClick={handleSave}
          disabled={isSaving || !isDirty}
          className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 px-6 py-3 md:py-2 rounded transition disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]"
        >
          {isSaving ? 'Saving...' : 'Save Platform Categories'}
        </button>
        <button
          onClick={() => setDraft(null)}
          disabled={isSaving || !isDirty}
          className="w-full sm:w-auto bg-gray-700 hover:bg-gray-600 px-6 py-3 md:py-2 rounded transition disabled:opacity-50 min-h-[44px]"
        >
          Discard Changes
        </button>
      </div>
    </div>
  );
}
