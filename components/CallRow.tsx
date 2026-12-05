import { cssVars } from '@/lib/client/css';
import { callerName, callSentence, outcomeLabel, outcomeTone, textNote, textPill } from '@/lib/client/describe';
import { ago, whenMedium } from '@/lib/client/format';
import { useAppear } from '@/lib/client/hooks';
import type { CallRow as Call } from '@/lib/client/types';
import { Avatar } from './Avatar';
import { Pill } from './Pill';

interface Props {
  call: Call;
  timezone: string;
  index: number;
  isNew: boolean;
  onOpen: (call: Call) => void;
}

export function CallRow({ call, timezone, index, isNew, onOpen }: Props) {
  const { appear, onAnimationEnd } = useAppear(isNew);
  const name = callerName(call);
  const text = textPill(call, timezone);
  const note = textNote(call);

  return (
    <li className={`row ${call.outcome}${appear ? ' appear' : ''}`} style={cssVars({ '--n': index })} onAnimationEnd={onAnimationEnd}>
      <Avatar name={name} />
      <button type="button" className="row-open" onClick={() => onOpen(call)}>
        <strong>{name}</strong>
        <span className="sub">{`${whenMedium(timezone, call.receivedAt)} (${ago(call.receivedAt)}). ${callSentence(call)}`}</span>
        <span className="meta">
          <Pill text={outcomeLabel(call)} tone={outcomeTone(call)} className={call.outcome === 'live' ? 'live' : ''} />
          {text && <Pill text={text.text} tone={text.tone} />}
        </span>
        {note && <span className="row-note">{note}</span>}
      </button>
    </li>
  );
}
