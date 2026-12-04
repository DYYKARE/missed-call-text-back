import { settingsRows } from '@/lib/client/describe';
import type { Settings, Summary } from '@/lib/client/types';

export function SettingsGrid({ settings, alerts }: { settings: Settings; alerts?: Summary['alerts'] }) {
  return (
    <dl className="details">
      {settingsRows(settings, alerts).map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
