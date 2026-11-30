import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../firebase';
import type { QuarantineItem, UserRole } from '../types/automotive';

interface Props {
  userRole: UserRole | null;
  isSignedIn: boolean;
  onRequestSignIn?: () => void;
  onPromoted?: () => void;
}

export function QuarantineConsole({
  userRole,
  isSignedIn,
  onRequestSignIn,
  onPromoted,
}: Props) {
  const isAdmin = userRole === 'admin';
  const [statusFilter, setStatusFilter] = useState<'pending' | 'promoted' | 'purged' | 'all'>('pending');
  const [items, setItems] = useState<QuarantineItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editableJson, setEditableJson] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string; details?: string[] } | null>(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/quarantine?status=${encodeURIComponent(statusFilter)}`);
      if (!res.ok) throw new Error('Unable to fetch quarantine queue.');
      const data = await res.json();
      const loaded = (data.items ?? []) as QuarantineItem[];
      setItems(loaded);
      if (loaded.length > 0) {
        const keep = loaded.find((i) => i.quarantine_id === selectedId) ?? loaded[0];
        setSelectedId(keep.quarantine_id);
        setEditableJson(JSON.stringify(keep.payload, null, 2));
      } else {
        setSelectedId(null);
        setEditableJson('');
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to fetch quarantine queue.',
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, selectedId]);

  useEffect(() => {
    void loadItems();
  }, [statusFilter]);

  const activeItem = items.find((i) => i.quarantine_id === selectedId) ?? null;

  const handleSelectItem = (item: QuarantineItem) => {
    setSelectedId(item.quarantine_id);
    setEditableJson(JSON.stringify(item.payload, null, 2));
    setFeedback(null);
  };

  const handlePromote = async () => {
    if (!activeItem || !isAdmin) return;
    setFeedback(null);
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(editableJson);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    setBusyAction('promote');
    try {
      const res = await authFetch(
        `/api/quarantine/${encodeURIComponent(activeItem.quarantine_id)}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payload: parsedPayload }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          type: 'err',
          text: data.error ?? 'Promotion blocked by validator.',
          details: Array.isArray(data.errors) ? data.errors : undefined,
        });
        return;
      }
      setFeedback({
        type: 'ok',
        text: `Promoted record "${data.record?.record_id ?? activeItem.quarantine_id}" into SQLite and rebuilt CSV database.`,
      });
      await loadItems();
      onPromoted?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Promotion request failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePurge = async (quarantineId: string) => {
    if (!isAdmin) return;
    setBusyAction('purge');
    setFeedback(null);
    try {
      const res = await authFetch(`/api/quarantine/${encodeURIComponent(quarantineId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Purge failed.');
      setFeedback({ type: 'ok', text: `Purged quarantine entry ${quarantineId}.` });
      await loadItems();
      onPromoted?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Purge failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1E293B] bg-[#111827] rounded-lg px-5 py-3.5">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Zero-Fabrication Quarantine Queue
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Records failing Draft 2020-12 schema checks, containing fabricated placeholders, or originating from unauthorized domains are isolated here before ingestion.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {(['pending', 'promoted', 'purged', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-mono rounded border transition-colors ${
                statusFilter === tab
                  ? 'border-cyan-400 text-cyan-300 bg-cyan-950/30'
                  : 'border-[#1E293B] text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {!isAdmin && (
        <div className="px-4 py-2.5 text-xs border border-[#1E293B] bg-[#0B0E17] rounded-md text-slate-300 flex items-center justify-between gap-3">
          <span>
            {isSignedIn
              ? 'Read-only Quarantine view (Role: TECHNICIAN). Admin approval is required to edit, re-validate, promote, or purge quarantined entries.'
              : 'Sign in with an Admin account to edit, re-validate, promote, or purge quarantined items.'}
          </span>
          {!isSignedIn && onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="text-cyan-400 hover:text-cyan-300 font-mono whitespace-nowrap"
            >
              Sign In
            </button>
          )}
        </div>
      )}

      {feedback && (
        <div
          className={`px-4 py-3 text-xs rounded-md border ${
            feedback.type === 'ok'
              ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300'
              : 'bg-rose-950/30 border-rose-800/60 text-rose-300'
          }`}
        >
          <div className="font-medium">{feedback.text}</div>
          {feedback.details && feedback.details.length > 0 && (
            <ul className="mt-2 list-disc list-inside space-y-1 font-mono text-[11px] text-rose-200">
              {feedback.details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left List */}
        <div className="lg:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#1E293B] bg-[#0B0E17]/60 flex items-center justify-between text-xs font-mono text-slate-400">
            <span>QUARANTINED ITEMS ({items.length})</span>
            <button
              type="button"
              onClick={() => void loadItems()}
              className="text-cyan-400 hover:text-cyan-300"
            >
              Refresh
            </button>
          </div>

          <div className="divide-y divide-[#1E293B] max-h-[540px] overflow-y-auto">
            {loading ? (
              <div className="p-6 text-center text-xs font-mono text-slate-500">
                Loading quarantine items...
              </div>
            ) : items.length === 0 ? (
              <div className="p-6 text-center text-xs font-mono text-slate-500">
                No {statusFilter === 'all' ? '' : statusFilter} quarantine items found.
              </div>
            ) : (
              items.map((item) => {
                const selected = item.quarantine_id === selectedId;
                return (
                  <button
                    key={item.quarantine_id}
                    type="button"
                    onClick={() => handleSelectItem(item)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      selected ? 'bg-cyan-950/25 border-l-2 border-cyan-400' : 'hover:bg-[#1E293B]/30'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono text-slate-100 truncate">
                        {item.quarantine_id}
                      </span>
                      <span
                        className={`text-[11px] font-mono ${
                          item.rejection_reason === 'placeholder_detected'
                            ? 'text-amber-400'
                            : item.rejection_reason === 'unauthorized_domain'
                              ? 'text-rose-400'
                              : 'text-orange-300'
                        }`}
                      >
                        {item.rejection_reason}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] font-mono text-slate-400 truncate">
                      {item.source_url ?? 'Manual submission'} · {item.record_type}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 line-clamp-1">
                      {item.errors[0] ?? 'Validation rejected'}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Inspector / Editor */}
        <div className="lg:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden flex flex-col">
          {!activeItem ? (
            <div className="p-10 text-center text-xs font-mono text-slate-500">
              Select a quarantined entry to inspect violations and raw payload.
            </div>
          ) : (
            <>
              <div className="px-5 py-3.5 border-b border-[#1E293B] bg-[#0B0E17]/60 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-mono text-cyan-300">{activeItem.quarantine_id}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                    Status: {activeItem.status.toUpperCase()} · Detected:{' '}
                    {new Date(activeItem.created_at).toLocaleString()}
                  </div>
                </div>
                {isAdmin && activeItem.status === 'pending' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handlePromote}
                      className="px-3 py-1.5 text-xs font-semibold rounded bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                    >
                      {busyAction === 'promote' ? 'Validating...' : 'Re-Validate & Promote'}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handlePurge(activeItem.quarantine_id)}
                      className="px-3 py-1.5 text-xs font-medium rounded border border-rose-900/70 text-rose-300 hover:bg-rose-950/50 disabled:opacity-50"
                    >
                      Purge
                    </button>
                  </div>
                )}
              </div>

              <div className="p-4 space-y-3 border-b border-[#1E293B]">
                <div className="text-xs font-mono text-slate-300">
                  Rejection Reason:{' '}
                  <span className="text-amber-300">{activeItem.rejection_reason}</span>
                </div>
                {activeItem.offending_fields.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-400">
                    Offending Paths: {activeItem.offending_fields.join(', ')}
                  </div>
                )}
                <ul className="space-y-1 text-xs font-mono text-rose-300 bg-rose-950/20 border border-rose-900/50 rounded p-3">
                  {activeItem.errors.map((err, idx) => (
                    <li key={idx}>• {err}</li>
                  ))}
                </ul>
              </div>

              <div className="p-4 flex-1 flex flex-col">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-mono text-slate-400">
                    {isAdmin && activeItem.status === 'pending'
                      ? 'Editable Candidate JSON (replace fabricated placeholders with null or verified source values before promoting)'
                      : 'Quarantined Payload Snapshot (Read-Only)'}
                  </span>
                </div>
                <textarea
                  value={editableJson}
                  readOnly={!isAdmin || activeItem.status !== 'pending'}
                  onChange={(e) => setEditableJson(e.target.value)}
                  rows={14}
                  className="w-full flex-1 font-mono text-xs bg-[#0B0E17] border border-[#1E293B] rounded p-3 text-slate-200 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
