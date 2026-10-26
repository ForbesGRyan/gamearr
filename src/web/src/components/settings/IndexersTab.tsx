import { useState, useCallback } from 'react';
import IndexerStatus from '../IndexerStatus';
import CategorySelector from '../CategorySelector';
import PlatformCategoriesTable from './PlatformCategoriesTable';
import { useToast } from '../../contexts/ToastContext';
import {
  useUpdateSetting,
  useTestProwlarrConnection,
} from '../../queries/settings';

interface ConnectionTestResult {
  status: 'idle' | 'testing' | 'success' | 'error';
  message?: string;
}

interface IndexersTabProps {
  prowlarrUrl: string;
  setProwlarrUrl: (url: string) => void;
  prowlarrApiKey: string;
  setProwlarrApiKey: (key: string) => void;
}

export default function IndexersTab({
  prowlarrUrl,
  setProwlarrUrl,
  prowlarrApiKey,
  setProwlarrApiKey,
}: IndexersTabProps) {
  const { addToast } = useToast();
  const [prowlarrTest, setProwlarrTest] = useState<ConnectionTestResult>({ status: 'idle' });
  const updateSetting = useUpdateSetting();
  const testProwlarr = useTestProwlarrConnection();

  const handleSaveProwlarr = useCallback(async () => {
    if (!prowlarrUrl.trim()) {
      addToast('Prowlarr URL is required', 'error');
      return;
    }

    try {
      await Promise.all([
        updateSetting.mutateAsync({ key: 'prowlarr_url', value: prowlarrUrl.trim() }),
        updateSetting.mutateAsync({ key: 'prowlarr_api_key', value: prowlarrApiKey }),
      ]);
      addToast('Prowlarr settings saved!', 'success');
    } catch {
      addToast('Failed to save Prowlarr settings', 'error');
    }
  }, [prowlarrUrl, prowlarrApiKey, addToast, updateSetting]);

  const testProwlarrConnection = useCallback(async () => {
    if (!prowlarrUrl.trim() || !prowlarrApiKey.trim()) {
      setProwlarrTest({ status: 'error', message: 'Enter URL and API key first' });
      return;
    }
    setProwlarrTest({ status: 'testing' });
    try {
      const connected = await testProwlarr.mutateAsync({
        url: prowlarrUrl.trim(),
        apiKey: prowlarrApiKey.trim(),
      });
      if (connected) {
        setProwlarrTest({ status: 'success', message: 'Connected successfully!' });
      } else {
        setProwlarrTest({ status: 'error', message: 'Connection failed. Check URL and API key.' });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Connection test failed';
      setProwlarrTest({ status: 'error', message });
    }
  }, [prowlarrUrl, prowlarrApiKey, testProwlarr]);

  return (
    <>
      {/* Prowlarr Settings */}
      <div className="bg-gray-800 rounded-lg p-4 md:p-6">
        <h3 className="text-lg md:text-xl font-semibold mb-3 md:mb-4 flex items-center gap-2">
          <svg className="w-5 h-5 md:w-6 md:h-6 text-blue-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01" />
          </svg>
          Prowlarr
        </h3>
        <p className="text-gray-400 mb-4 text-sm md:text-base">
          Configure Prowlarr for indexer management and release searching.
        </p>
        <div className="space-y-4">
          <div>
            <label htmlFor="setting-prowlarr-url" className="block text-sm text-gray-400 mb-1">
              Prowlarr URL <span className="text-red-400">*</span>
            </label>
            <input
              id="setting-prowlarr-url"
              type="text"
              placeholder="http://localhost:9696"
              value={prowlarrUrl}
              onChange={(e) => setProwlarrUrl(e.target.value)}
              className="w-full px-4 py-3 md:py-2 bg-gray-700 rounded border border-gray-600 focus:border-blue-500 focus:outline-none text-base"
            />
          </div>
          <div>
            <label htmlFor="setting-prowlarr-api-key" className="block text-sm text-gray-400 mb-1">API Key</label>
            <input
              id="setting-prowlarr-api-key"
              type="password"
              placeholder="Your Prowlarr API Key"
              value={prowlarrApiKey}
              onChange={(e) => setProwlarrApiKey(e.target.value)}
              className="w-full px-4 py-3 md:py-2 bg-gray-700 rounded border border-gray-600 focus:border-blue-500 focus:outline-none text-base"
            />
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              onClick={handleSaveProwlarr}
              disabled={updateSetting.isPending}
              className="w-full sm:w-auto bg-green-600 hover:bg-green-700 px-4 py-3 md:py-2 rounded transition disabled:opacity-50 min-h-[44px]"
            >
              {updateSetting.isPending ? 'Saving...' : 'Save'}
            </button>
            <button
              onClick={testProwlarrConnection}
              disabled={testProwlarr.isPending}
              className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 px-4 py-3 md:py-2 rounded transition disabled:opacity-50 min-h-[44px]"
            >
              {testProwlarr.isPending ? 'Testing...' : 'Test Connection'}
            </button>
          </div>
          {prowlarrTest.status !== 'idle' && prowlarrTest.status !== 'testing' && (
            <p className={`text-sm mt-2 ${
              prowlarrTest.status === 'success' ? 'text-green-400' : 'text-red-400'
            }`}>
              {prowlarrTest.message}
            </p>
          )}
        </div>
      </div>

      {/* Category Selection */}
      <CategorySelector />

      {/* Per-platform categories */}
      <PlatformCategoriesTable />

      {/* Indexer Status */}
      <IndexerStatus />
    </>
  );
}
