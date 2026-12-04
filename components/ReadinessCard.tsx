import { useState } from 'react';
import { checkLabel, checkTone } from '@/lib/client/describe';
import type { Check } from '@/lib/client/types';
import { Pill } from './Pill';
import { RollButton } from './Roll';

interface Props {
  checks: Check[];
  checking: boolean;
  onRecheck: () => void;
}

export function ReadinessCard({ checks, checking, onRecheck }: Props) {
  const [expanded, setExpanded] = useState(false);
  const problems = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
  const allOk = problems === 0;
  const show = !allOk || expanded;

  return (
    <div className="card pad">
      <div className="readiness-head">
        <div className="readiness-title">
          <h2>Setup checks</h2>
          {allOk ? <Pill text="Everything is ready" tone="good" /> : <Pill text={`${problems} to look at`} tone="warn" />}
        </div>
        <div className="top-actions">
          {allOk && <RollButton className="btn-ghost btn-sm" text={expanded ? 'Hide details' : 'Show details'} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} />}
          <RollButton className="btn-ghost btn-sm" text="Check again" disabled={checking} onClick={onRecheck} />
        </div>
      </div>
      {show && (
        <ul className="check-list">
          {checks.map((check) => (
            <li key={check.id} className="check-row">
              <strong>{check.label}</strong>
              <Pill text={checkLabel(check.status)} tone={checkTone(check.status)} />
              <span>{check.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
