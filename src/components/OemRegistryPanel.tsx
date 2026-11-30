import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../firebase';
import type { OemRegistryEntry, SourceTier, UserRole } from '../types/automotive';

interface Props {
  userRole: UserRole | null;
  isSignedIn: boolean;
  onRequestSignIn?: () => void;
  onRegistryUpdated?: () => void;
}

export function OemRegistryPanel({
  userRole,
  isSignedIn,
  onRequestSignIn,
  onRegistryUpdated,
}: Props) {
  const isAdmin = userRole === 'admin';
  const [entries, setEntries] = useState<OemRegistryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyDomain, setBusyDomain] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add/Edit form state (Admin only)
  const [showForm, setShowForm] = useState(false);
  const [domainInput, setDomainInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [familyInput, setFamilyInput] = useState('');
  const [tierInput, setTierInput] = useState<SourceTier>('oem_verified');
  const [prefixesInput, setPrefixesInput] = useState('/');
  const [rpsInput, setRpsInput] = useState('0.25');
  const [delayInput, setDelayInput] = useState('4');
  const [notesInput, setNotesInput] = useState('');

  // Quick URL allowlist test
  const [testUrl, setTestUrl] = useState('');
  const [testResult, setTestResult] = useState<{
    authorized: boolean;
    reason: string;
    entry: OemRegistryEntry | null;
  } | null>(null);

  const loadEntries = useCallback(async () => {
    try {
      const res = await fetch('/api/oem-registry');
      if (!res.ok) throw new Error('Failed to load OEM Registry.');
      const data = await res.json();
      setEntries((data.entries ?? []) as OemRegistryEntry[]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load OEM Registry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleTestUrl = async () => {
    if (!testUrl.trim()) return;
    setErrorMsg(null);
    try {
      const res = await fetch('/api/oem-registry/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: testUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Check failed.');
      setTestResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Check failed.');
    }
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyDomain(domainInput.trim() || '__new__');
    try {
      const prefixes = prefixesInput
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const res = await authFetch('/api/oem-registry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: domainInput.trim(),
          label: labelInput.trim() || domainInput.trim(),
          manufacturer_family: familyInput.trim() || 'Automotive OEM',
          source_tier: tierInput,
          allowed_path_prefixes: prefixes.length > 0 ? prefixes : ['/'],
          requests_per_second: Number(rpsInput) || 0.25,
          crawl_delay_sec: delayInput.trim() === '' ? null : Number(delayInput),
          enabled: true,
          notes: notesInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Unable to save OEM domain.');
      setEntries((data.entries ?? []) as OemRegistryEntry[]);
      setStatusMsg(`Saved authorized OEM domain "${data.entry?.domain ?? domainInput.trim()}".`);
      setDomainInput('');
      setLabelInput('');
      setFamilyInput('');
      setPrefixesInput('/');
      setNotesInput('');
      setShowForm(false);
      onRegistryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save OEM domain.');
    } finally {
      setBusyDomain(null);
    }
  };

  const handleToggleEnabled = async (entry: OemRegistryEntry) => {
    if (!isAdmin) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyDomain(entry.domain);
    try {
      const res = await authFetch(`/api/oem-registry/${encodeURIComponent(entry.domain)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: entry.label,
          manufacturer_family: entry.manufacturer_family,
          source_tier: entry.source_tier,
          allowed_path_prefixes: entry.allowed_path_prefixes,
          requests_per_second: entry.requests_per_second,
          crawl_delay_sec: entry.crawl_delay_sec,
          enabled: !entry.enabled,
          notes: entry.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Update failed.');
      setEntries((data.entries ?? []) as OemRegistryEntry[]);
      setStatusMsg(
        `${entry.domain} ${!entry.enabled ? 'enabled' : 'disabled'} in Strict OEM Registry.`
      );
      onRegistryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to toggle domain.');
    } finally {
      setBusyDomain(null);
    }
  };

  const handleDelete = async (domain: string) => {
    if (!isAdmin) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyDomain(domain);
    try {
      const res = await authFetch(`/api/oem-registry/${encodeURIComponent(domain)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Delete failed.');
      setEntries((data.entries ?? []) as OemRegistryEntry[]);
      setStatusMsg(`Removed "${domain}" from OEM Registry.`);
      onRegistryUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete domain.');
    } finally {
      setBusyDomain(null);
    }
  };

  const enabledCount = entries.filter((e) => e.enabled).length;

  return (
    <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Strict OEM Registry Allowlist
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Only enabled domains and path prefixes below may be crawled or followed during recursive discovery ({enabledCount}/{entries.length} enabled).
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isAdmin ? (
            <button
              type="button"
              onClick={() => setShowForm((prev) => !prev)}
              className="px-3 py-1.5 text-xs font-semibold rounded-md bg-cyan-400 text-slate-950 hover:bg-cyan-300 transition-colors"
            >
              {showForm ? 'Close Form' : 'Add Authorized OEM Domain'}
            </button>
          ) : (
            <div className="text-xs text-slate-400 font-mono">
              {isSignedIn ? (
                <span>Role: TECHNICIAN (Read-only allowlist)</span>
              ) : (
                <button
                  type="button"
                  onClick={onRequestSignIn}
                  className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                >
                  Sign in as Admin to edit allowlist
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Quick URL Allowlist Verifier */}
      <div className="px-5 py-3 bg-[#0B0E17]/60 border-b border-[#1E293B] flex flex-wrap items-center gap-2">
        <input
          type="url"
          value={testUrl}
          onChange={(e) => setTestUrl(e.target.value)}
          placeholder="Test URL against Strict OEM Registry (e.g. https://charm.li/Toyota/2018/)"
          className="flex-1 min-w-[260px] px-3 py-1.5 text-xs font-mono bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
        />
        <button
          type="button"
          onClick={handleTestUrl}
          className="px-3 py-1.5 text-xs font-medium rounded border border-[#334155] text-slate-200 hover:border-cyan-400 hover:text-cyan-300 transition-colors"
        >
          Verify URL
        </button>
        {testResult && (
          <div
            className={`w-full text-xs font-mono px-3 py-2 rounded border ${
              testResult.authorized
                ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300'
                : 'bg-rose-950/30 border-rose-800/60 text-rose-300'
            }`}
          >
            {testResult.authorized ? 'AUTHORIZED: ' : 'BLOCKED: '}
            {testResult.reason}
          </div>
        )}
      </div>

      {/* Admin Add Domain Form */}
      {isAdmin && showForm && (
        <form
          onSubmit={handleSaveEntry}
          className="px-5 py-4 bg-[#0B0E17]/80 border-b border-[#1E293B] grid grid-cols-1 md:grid-cols-3 gap-3"
        >
          <div>
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Domain (e.g. techinfo.toyota.com)
            </label>
            <input
              type="text"
              required
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              placeholder="domain.com"
              className="w-full px-3 py-1.5 text-xs font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Display Label
            </label>
            <input
              type="text"
              required
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              placeholder="Toyota TIS Service Portal"
              className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Manufacturer Family
            </label>
            <input
              type="text"
              required
              value={familyInput}
              onChange={(e) => setFamilyInput(e.target.value)}
              placeholder="Toyota / Lexus"
              className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Source Tier
            </label>
            <select
              value={tierInput}
              onChange={(e) => setTierInput(e.target.value as SourceTier)}
              className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="oem_verified">OEM Verified</option>
              <option value="aftermarket_reference">Aftermarket Reference</option>
              <option value="generic_guidance">Generic Guidance</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Allowed Path Prefixes (comma-separated)
            </label>
            <input
              type="text"
              value={prefixesInput}
              onChange={(e) => setPrefixesInput(e.target.value)}
              placeholder="/, /library"
              className="w-full px-3 py-1.5 text-xs font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Max RPS
              </label>
              <input
                type="number"
                step="0.05"
                min="0.05"
                max="5"
                value={rpsInput}
                onChange={(e) => setRpsInput(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Delay (sec)
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="60"
                value={delayInput}
                onChange={(e) => setDelayInput(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-100"
              />
            </div>
          </div>
          <div className="md:col-span-2">
            <label className="block text-[11px] font-mono text-slate-400 mb-1">
              Governance Notes
            </label>
            <input
              type="text"
              value={notesInput}
              onChange={(e) => setNotesInput(e.target.value)}
              placeholder="Public technical documentation scope and licensing notes"
              className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded text-slate-100"
            />
          </div>
          <div className="flex items-end justify-end">
            <button
              type="submit"
              disabled={busyDomain !== null}
              className="px-4 py-1.5 text-xs font-semibold rounded bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {busyDomain ? 'Saving...' : 'Save OEM Domain'}
            </button>
          </div>
        </form>
      )}

      {(statusMsg || errorMsg) && (
        <div
          className={`px-5 py-2.5 text-xs border-b border-[#1E293B] ${
            errorMsg ? 'bg-rose-950/30 text-rose-300' : 'bg-emerald-950/20 text-emerald-300'
          }`}
        >
          {errorMsg ?? statusMsg}
        </div>
      )}

      {/* Registry Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[#1E293B] bg-[#0B0E17]/60 text-slate-400 font-mono">
              <th className="py-2.5 px-4 font-medium">Domain</th>
              <th className="py-2.5 px-3 font-medium">Manufacturer / Label</th>
              <th className="py-2.5 px-3 font-medium">Tier</th>
              <th className="py-2.5 px-3 font-medium">Allowed Prefixes</th>
              <th className="py-2.5 px-3 font-medium">Rate Limit</th>
              <th className="py-2.5 px-3 font-medium">State</th>
              {isAdmin && <th className="py-2.5 px-4 font-medium text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E293B]">
            {loading ? (
              <tr>
                <td colSpan={isAdmin ? 7 : 6} className="py-6 text-center text-slate-500 font-mono">
                  Loading OEM Registry...
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={isAdmin ? 7 : 6} className="py-6 text-center text-slate-500 font-mono">
                  No authorized OEM domains configured.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.domain} className="hover:bg-[#1E293B]/30">
                  <td className="py-2.5 px-4 font-mono text-cyan-300 whitespace-nowrap">
                    {entry.domain}
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="text-slate-100 font-medium">{entry.label}</div>
                    <div className="text-[11px] text-slate-400">{entry.manufacturer_family}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">
                    {entry.source_tier}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-400">
                    {entry.allowed_path_prefixes.join(', ')}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                    {entry.requests_per_second} rps
                    {entry.crawl_delay_sec != null ? ` / ${entry.crawl_delay_sec}s` : ''}
                  </td>
                  <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                    <span className={entry.enabled ? 'text-emerald-400' : 'text-amber-400'}>
                      {entry.enabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                  </td>
                  {isAdmin && (
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        disabled={busyDomain === entry.domain}
                        onClick={() => handleToggleEnabled(entry)}
                        className="px-2 py-1 text-[11px] font-mono rounded border border-[#334155] text-slate-200 hover:border-cyan-400 hover:text-cyan-300 disabled:opacity-50"
                      >
                        {entry.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={busyDomain === entry.domain}
                        onClick={() => handleDelete(entry.domain)}
                        className="px-2 py-1 text-[11px] font-mono rounded border border-rose-900/70 text-rose-300 hover:bg-rose-950/50 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
