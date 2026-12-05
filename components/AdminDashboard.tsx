'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client/api';
import { cssVars } from '@/lib/client/css';
import { CALL_FILTERS, type CallFilter, matchesFilter, usageLine } from '@/lib/client/describe';
import { errorMessage } from '@/lib/client/format';
import { useConfig, useDocumentTitle, useFreshKeys } from '@/lib/client/hooks';
import type { CallRow as Call, Check, ReplyRow, Settings, Summary } from '@/lib/client/types';
import { CallDialog } from './CallDialog';
import { CallRow } from './CallRow';
import { NumberDialog } from './NumberDialog';
import { ReadinessCard } from './ReadinessCard';
import { ReplyFeed } from './ReplyFeed';
import { RollButton } from './Roll';
import { SettingsGrid } from './SettingsGrid';
import { ToastProvider, useToast } from './Toast';
import { ModeBadge, Topbar } from './Topbar';

const REFRESH_MS = 4000;

export function AdminDashboard({ signOutAvailable }: { signOutAvailable: boolean }) {
  return (
    <ToastProvider>
      <Dashboard signOutAvailable={signOutAvailable} />
    </ToastProvider>
  );
}

function Dashboard({ signOutAvailable }: { signOutAvailable: boolean }) {
  const { showError, attempt } = useToast();
  const config = useConfig();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [calls, setCalls] = useState<Call[]>([]);
  const [replies, setReplies] = useState<ReplyRow[]>([]);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [filter, setFilter] = useState<CallFilter>('all');
  const [callId, setCallId] = useState<string | null>(null);
  const [numberFor, setNumberFor] = useState<ReplyRow | null>(null);
  const requests = useRef(0);

  useDocumentTitle(config && `${config.businessName} admin`);

  const refresh = useCallback(async () => {
    const id = ++requests.current;
    try {
      const [nextSummary, nextCalls, nextReplies] = await Promise.all([api<Summary>('/api/admin/summary'), api<Call[]>('/api/admin/calls'), api<ReplyRow[]>('/api/admin/replies')]);
      if (id !== requests.current) return;
      setSummary(nextSummary);
      setCalls(nextCalls);
      setReplies(nextReplies);
    } catch (err) {
      showError(errorMessage(err));
    }
  }, [showError]);

  useEffect(() => {
    void refresh();
    api<Check[]>('/api/admin/readiness').then(setChecks, (err) => showError(errorMessage(err)));
    api<Settings>('/api/admin/settings').then(setSettings, (err) => showError(errorMessage(err)));
  }, [refresh, showError]);

  const dialogOpen = callId !== null || numberFor !== null;

  useEffect(() => {
    if (dialogOpen) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, dialogOpen]);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && !dialogOpen) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [refresh, dialogOpen]);

  const recheck = async () => {
    setChecking(true);
    const result = await attempt(() => api<Check[]>('/api/admin/readiness?refresh=1'));
    if (result.ok) setChecks(result.value);
    setChecking(false);
  };

  const signOut = async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => undefined);
    window.location.href = '/admin/login';
  };

  const closeCall = useCallback(() => setCallId(null), []);
  const closeNumber = useCallback(() => setNumberFor(null), []);

  const rows = calls.filter((call) => matchesFilter(call, filter));
  const freshRows = useFreshKeys(rows.map((call) => call.id));
  const loaded = summary !== null;
  const current = CALL_FILTERS.find((item) => item.key === filter);

  return (
    <>
      <Topbar business={config?.businessName ?? 'Missed call text-back'} tag="Admin">
        <div className="top-actions">
          {config && <ModeBadge sandbox={config.sandbox} />}
          {signOutAvailable && <RollButton className="btn-ghost btn-sm" text="Sign out" onClick={signOut} />}
        </div>
      </Topbar>

      <main className="frame">
        <section className="band pad hero">
          <div className="rise" style={cssVars({ '--d': 0 })}>
            <p className="eyebrow">Dashboard</p>
            <h1 style={{ marginTop: 14 }}>
              Missed calls
              <br />
              and replies
            </h1>
          </div>
          <p className="lede rise" style={cssVars({ '--d': 2 })}>
            Every missed call gets one text. Replies wait here until somebody handles them.
          </p>
        </section>

        <section className="band tight">
          <section className="stats rise" style={cssVars({ '--d': 3 })} aria-label="Summary">
            <div className="stat">
              <span>{summary?.today.missed ?? 0}</span>
              <small>Missed today</small>
            </div>
            <div className="stat good">
              <span>{summary?.today.texted ?? 0}</span>
              <small>Texted today</small>
            </div>
            <div className={`stat warn${summary && summary.repliesOpen > 0 ? ' hot' : ''}`}>
              <span>{summary?.repliesOpen ?? 0}</span>
              <small>Needs reply</small>
            </div>
            <div className="stat warn">
              <span>{summary?.allTime.failed ?? 0}</span>
              <small>Text problems</small>
            </div>
          </section>
          {summary && <p className="muted stats-note">{usageLine(summary)}</p>}
        </section>

        {checks && (
          <section className="band tight">
            <ReadinessCard checks={checks} checking={checking} onRecheck={recheck} />
          </section>
        )}

        <section className="band split wide">
          <div className="pane rise" style={cssVars({ '--d': 4 })}>
            <div className="section-title">
              <h2>Calls</h2>
              <div className="tabs" role="tablist">
                {CALL_FILTERS.map((item) => (
                  <button key={item.key} type="button" role="tab" aria-selected={filter === item.key} className={filter === item.key ? 'on' : undefined} onClick={() => setFilter(item.key)}>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <ul className="list">
              {config && rows.map((call, n) => <CallRow key={call.id} call={call} timezone={config.timezone} index={n} isNew={freshRows.has(call.id)} onOpen={(row) => setCallId(row.id)} />)}
            </ul>
            {loaded && rows.length === 0 && (
              <div className="empty">
                <span>{current?.empty}</span>
              </div>
            )}
          </div>

          <aside className="panel top">
            <ReplyFeed replies={replies} loaded={loaded} onChanged={refresh} onShowNumber={setNumberFor} />
          </aside>
        </section>

        {settings && (
          <section className="band pad">
            <div className="section-title">
              <h2>Settings</h2>
            </div>
            <p className="muted" style={{ marginBottom: 22 }}>
              These come from the environment of the server. Change them there and restart the app.
            </p>
            <SettingsGrid settings={settings} alerts={summary?.alerts} />
          </section>
        )}
      </main>

      {config && <CallDialog callId={callId} timezone={config.timezone} onClose={closeCall} />}
      {config && <NumberDialog reply={numberFor} calls={calls} timezone={config.timezone} onClose={closeNumber} />}
    </>
  );
}
