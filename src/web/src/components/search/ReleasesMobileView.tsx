import { Release } from '../../api/client';
import { MobileCard, MobileCardButton } from '../MobileCard';
import { formatBytes, formatRelativeDate } from '../../utils/formatters';
import { getCategoryById, getCategoryName } from '../../../../shared/categories';

function getReleaseCategoryLabel(categories?: number[]): string {
  if (!categories || categories.length === 0) return '-';
  const known = categories.find((cat) => getCategoryById(cat));
  return known !== undefined ? getCategoryName(known) : `Cat: ${categories[0]}`;
}

function getSeederStatus(seeders: number): { label: string; color: 'green' | 'yellow' | 'red' } {
  if (seeders >= 20) {
    return { label: `${seeders} seeders`, color: 'green' };
  } else if (seeders >= 5) {
    return { label: `${seeders} seeders`, color: 'yellow' };
  }
  return { label: `${seeders} seeders`, color: 'red' };
}

interface ReleasesMobileViewProps {
  releases: Release[];
  onGrab: (release: Release) => void;
}

function ReleasesMobileView({ releases, onGrab }: ReleasesMobileViewProps) {
  return (
    <div className="md:hidden space-y-3">
      {releases.map((release) => {
        const seederStatus = getSeederStatus(release.seeders);
        return (
          <MobileCard
            key={release.guid}
            title={release.title}
            subtitle={release.indexer}
            status={seederStatus}
            fields={[
              { label: 'Size', value: formatBytes(release.size) },
              { label: 'Category', value: getReleaseCategoryLabel(release.categories) },
              { label: 'Age', value: formatRelativeDate(release.publishedAt) },
              {
                label: 'Quality',
                value: release.quality || '-',
              },
            ]}
            actions={
              <MobileCardButton onClick={() => onGrab(release)} variant="primary">
                Grab
              </MobileCardButton>
            }
          />
        );
      })}
    </div>
  );
}

export default ReleasesMobileView;
