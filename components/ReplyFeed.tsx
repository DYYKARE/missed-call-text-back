import { useState } from 'react';
import { api } from '@/lib/client/api';
import { cssVars } from '@/lib/client/css';
import { keywordLabel } from '@/lib/client/describe';
import { ago } from '@/lib/client/format';
import { useAppear, useFreshKeys } from '@/lib/client/hooks';
import type { ReplyRow } from '@/lib/client/types';
import { Pill } from './Pill';
import { RollButton } from './Roll';
import { useToast } from './Toast';

type View = 'open' | 'handled';

interface Props {
  replies: ReplyRow[];
  loaded: boolean;
  onChanged: () => Promise<void>;
  onShowNumber: (reply: ReplyRow) => void;
}

function ReplyItem({ reply, index, isNew, onChanged, onShowNumber }: { reply: ReplyRow; index: number; isNew: boolean } & Pick<Props, 'onChanged' | 'onShowNumber'>) {
  const { attempt } = useToast();
  const { appear, onAnimationEnd } = useAppear(isNew);
  const [pending, setPending] = useState(false);
  const isOpen = reply.status === 'open';

  const toggle = async () => {
    setPending(true);
    const result = await attempt(() => api(`/api/admin/replies/${encodeURIComponent(reply.id)}/${isOpen ? 'handled' : 'reopen'}`, { method: 'POST' }));
    if (result.ok) await onChanged();
    setPending(false);
  };

  return (
    <li className={`feed-item${appear ? ' appear' : ''}`} style={cssVars({ '--n': index })} onAnimationEnd={onAnimationEnd}>
      <div className="feed-head">
        <strong>{reply.phone}</strong>
        <small>{ago(isOpen ? reply.receivedAt : (reply.handledAt ?? reply.receivedAt))}</small>
      </div>
      <p className="reply-text">{reply.text}</p>
      <div className="actions">
        <RollButton className={isOpen ? 'btn-primary btn-sm' : 'btn-ghost btn-sm'} text={isOpen ? 'Mark handled' : 'Reopen'} disabled={pending} onClick={toggle} />
        <RollButton className="btn-ghost btn-sm" text="Show number" onClick={() => onShowNumber(reply)} />
      </div>
    </li>
  );
}

export function ReplyFeed({ replies, loaded, onChanged, onShowNumber }: Props) {
  const [view, setView] = useState<View>('open');
  const open = replies.filter((r) => r.kind === 'reply' && r.status === 'open');
  const handled = replies.filter((r) => r.kind === 'reply' && r.status === 'handled');
  const keywords = replies.filter((r) => r.kind === 'keyword');
  const shown = view === 'open' ? open : handled;
  const fresh = useFreshKeys(shown.map((r) => `${view}:${r.id}`));

  return (
    <div className="feed-card rise" style={cssVars({ '--d': 5 })}>
      <div className="section-title">
        <div className="feed-title">
          <h2>Needs reply</h2>
          <Pill text={String(open.length)} tone={open.length > 0 ? 'warn' : ''} />
        </div>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={view === 'open'} className={view === 'open' ? 'on' : undefined} onClick={() => setView('open')}>
            Needs reply
          </button>
          <button type="button" role="tab" aria-selected={view === 'handled'} className={view === 'handled' ? 'on' : undefined} onClick={() => setView('handled')}>
            Handled
          </button>
        </div>
      </div>
      <ul className="feed">
        {shown.map((reply, n) => (
          <ReplyItem key={`${view}:${reply.id}`} reply={reply} index={n} isNew={fresh.has(`${view}:${reply.id}`)} onChanged={onChanged} onShowNumber={onShowNumber} />
        ))}
      </ul>
      {loaded && shown.length === 0 && <p className="muted">{view === 'open' ? 'No replies are waiting. Replies from callers show up here.' : 'No replies have been handled yet.'}</p>}

      <div className="feed-section">
        <h3>Left to Sent</h3>
        <p className="muted">Sent answers STOP, START and HELP itself, so nobody needs to reply to these.</p>
        <ul className="feed">
          {keywords.map((reply) => (
            <li key={reply.id} className="feed-item">
              <div className="feed-head">
                <strong>{reply.phone}</strong>
                <small>{ago(reply.receivedAt)}</small>
              </div>
              <p className="reply-text">{reply.text}</p>
              <div className="actions">
                <Pill text={keywordLabel(reply.keyword)} tone="info" />
              </div>
            </li>
          ))}
        </ul>
        {loaded && keywords.length === 0 && <p className="muted">No keyword messages yet.</p>}
      </div>
    </div>
  );
}
