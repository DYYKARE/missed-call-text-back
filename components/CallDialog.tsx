import { useEffect, useState } from 'react';
import { api } from '@/lib/client/api';
import { outcomeLabel, outcomeTone, textNote, textPill } from '@/lib/client/describe';
import { ago, formatPhone, lengthOf, whenMedium } from '@/lib/client/format';
import type { CallDetail } from '@/lib/client/types';
import { Modal } from './Modal';
import { Pill } from './Pill';
import { RollButton } from './Roll';
import { useToast } from './Toast';

interface Props {
  callId: string | null;
  timezone: string;
  onClose: () => void;
}

export function CallDialog({ callId, timezone, onClose }: Props) {
  return (
    <Modal open={callId !== null} onClose={onClose}>
      {callId && <Detail key={callId} callId={callId} timezone={timezone} onClose={onClose} />}
    </Modal>
  );
}

function Detail({ callId, timezone, onClose }: { callId: string; timezone: string; onClose: () => void }) {
  const { attempt } = useToast();
  const [call, setCall] = useState<CallDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    attempt(() => api<CallDetail>(`/api/admin/calls/${encodeURIComponent(callId)}`)).then((result) => {
      if (cancelled) return;
      if (result.ok) setCall(result.value);
      else onClose();
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, callId, onClose]);

  const text = call && textPill(call, timezone);
  const note = call && textNote(call);

  return (
    <>
      <div className="dialog-head">
        <div>
          <p className="eyebrow">Call</p>
          <h2>{call ? (call.phoneFull ? formatPhone(call.phoneFull) : 'Hidden number') : 'Loading'}</h2>
        </div>
        <RollButton className="btn-ghost btn-sm" text="Close" onClick={onClose} />
      </div>
      {call && (
        <div className="dialog-body">
          <dl className="details">
            <div>
              <dt>Outcome</dt>
              <dd>
                <Pill text={outcomeLabel(call)} tone={outcomeTone(call)} />
                {call.optedOut && <Pill text="Opted out" tone="warn" />}
              </dd>
            </div>
            <div>
              <dt>Received</dt>
              <dd>{whenMedium(timezone, call.receivedAt)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{call.durationSeconds === null ? 'Not recorded' : lengthOf(call.durationSeconds)}</dd>
            </div>
            <div>
              <dt>Text</dt>
              <dd>{text ? <Pill text={text.text} tone={text.tone} /> : 'Not decided yet'}</dd>
            </div>
            {note && (
              <div>
                <dt>Text reason</dt>
                <dd>{note}</dd>
              </div>
            )}
            {call.note && (
              <div>
                <dt>Note</dt>
                <dd>{call.note}</dd>
              </div>
            )}
          </dl>

          <section>
            <h3>{call.phoneFull ? 'Calls from this number' : 'This call'}</h3>
            <ul className="mini">
              {call.history.map((past) => {
                const pastText = textPill(past, timezone);
                return (
                  <li key={past.id}>
                    <span>{whenMedium(timezone, past.receivedAt)}</span>
                    <Pill text={outcomeLabel(past)} tone={outcomeTone(past)} />
                    {pastText && <Pill text={pastText.text} tone={pastText.tone} />}
                  </li>
                );
              })}
            </ul>
          </section>

          <section>
            <h3>Replies from this caller</h3>
            {call.replies.length === 0 ? (
              <p className="dialog-note">No replies yet.</p>
            ) : (
              <ul className="mini">
                {call.replies.map((reply) => (
                  <li key={reply.id}>
                    <span className="when">{`${ago(reply.receivedAt)}, ${whenMedium(timezone, reply.receivedAt)}`}</span>
                    <span className="reply-text">{reply.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}
