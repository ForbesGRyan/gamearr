import { platformFamily, platformLabel } from '../../../shared/platform';

const FAMILY_CLASS: Record<ReturnType<typeof platformFamily>, string> = {
  pc: 'bg-gray-900/85 border border-gray-600',
  nintendo: 'bg-red-600',
  playstation: 'bg-blue-600',
  xbox: 'bg-green-600',
  other: 'bg-gray-700',
};

export default function PlatformBadge({ platform, className = '' }: { platform: string; className?: string }) {
  return (
    <span
      title={platform}
      className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold text-white whitespace-nowrap ${FAMILY_CLASS[platformFamily(platform)]} ${className}`.trim()}
    >
      {platformLabel(platform)}
    </span>
  );
}
