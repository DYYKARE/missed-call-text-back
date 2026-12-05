import { useEffect, useState } from 'react';
import { api } from '@/lib/client/api';
import { formatPhone, whenMedium } from '@/lib/client/format';
import type { CallRow, ReplyDetail, ReplyRow } from '@/lib/client/types';
import { Modal } from './Modal';
import { RollButton } from './Roll';
import { useToast } from './Toast';

interface Props {
  reply: ReplyRow | null;
  calls: CallRow[];
  timezone: string;
  onClose: () => void;
}

export function NumberDialog({ reply, calls, timezone, onClose }: Props) {
  return (
    <Modal open={reply !== null} onClose={onClose}>
      {reply && <Detail key={reply.id} reply={reply} calls={calls} timezone={timezone} onClose={onClose} />}
    </Modal>
  );
}

function Detail({ reply, calls, timezone, onClose }: Omit<Props, 'reply'> & { reply: ReplyRow }) {
  const { attempt } = useToast();
  const [full, setFull] = useState<ReplyDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    attempt(() => api<ReplyDetail>(`/api/admin/replies/${encodeURIComponent(reply.id)}`)).then((result) => {
      if (cancelled) return;
      if (result.ok) setFull(result.value);
      else onClose();
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, reply.id, onClose]);

  const call = calls.find((c) => c.id === reply.callId);

  return (
    <>
      <div className="dialog-head">
        <div>
          <p className="eyebrow">Reply from</p>
          <h2>{full ? formatPhone(full.phoneFull) : 'Loading'}</h2>
        </div>
        <RollButton className="btn-ghost btn-sm" text="Close" onClick={onClose} />
      </div>
      <div className="dialog-body">
        <dl className="details">
          <div>
            <dt>Replied</dt>
            <dd>{whenMedium(timezone, reply.receivedAt)}</dd>
          </div>
          {call && (
            <div>
              <dt>Original call</dt>
              <dd>{whenMedium(timezone, call.receivedAt)}</dd>
            </div>
          )}
        </dl>
        <p className="reply-text">{reply.text}</p>
      </div>
    </>
  );
}
