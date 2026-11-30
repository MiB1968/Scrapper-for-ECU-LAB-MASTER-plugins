import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../firebase';
import type { UserRole, UserRoleRecord } from '../types/automotive';

interface Props {
  userRole: UserRole | null;
  currentEmail: string | null;
}

export function RoleManagerPanel({ userRole, currentEmail }: Props) {
  const isAdmin = userRole === 'admin';
  const [roles, setRoles] = useState<UserRoleRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [roleInput, setRoleInput] = useState<UserRole>('technician');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRoles = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/roles');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to load RBAC role directory.');
      setRoles((data.roles ?? []) as UserRoleRecord[]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load roles.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isAdmin) {
      void loadRoles();
    }
  }, [isAdmin, loadRoles]);

  const handleAssignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !emailInput.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/admin/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailInput.trim().toLowerCase(),
          role: roleInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Role update failed.');
      setRoles((data.roles ?? []) as UserRoleRecord[]);
      setStatusMsg(`Updated ${emailInput.trim().toLowerCase()} to ${roleInput.toUpperCase()}.`);
      setEmailInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Role update failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Role-Based Access Control (RBAC)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Admin: full OEM Registry, Quarantine promotion/purge, CSV rebuild, and role governance. Technician: authorized recursive scraping and diagnostic access.
          </p>
        </div>
        <div className="text-xs font-mono text-slate-300">
          Verified Role:{' '}
          <span className={isAdmin ? 'text-emerald-400 font-semibold' : 'text-cyan-400 font-semibold'}>
            {(userRole ?? 'guest').toUpperCase()}
          </span>
        </div>
      </div>

      {!isAdmin ? (
        <div className="px-5 py-3 text-xs text-slate-400 font-mono">
          Signed in as {currentEmail ?? 'unauthenticated'}. Contact a system Admin to request elevated OEM Registry or Quarantine governance permissions.
        </div>
      ) : (
        <div className="p-5 space-y-4">
          <form onSubmit={handleAssignRole} className="flex flex-wrap items-center gap-2">
            <input
              type="email"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="technician@domain.com"
              className="flex-1 min-w-[220px] px-3 py-1.5 text-xs font-mono bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
            <select
              value={roleInput}
              onChange={(e) => setRoleInput(e.target.value as UserRole)}
              className="px-3 py-1.5 text-xs font-mono bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="technician">TECHNICIAN</option>
              <option value="admin">ADMIN</option>
            </select>
            <button
              type="submit"
              disabled={saving}
              className="px-3.5 py-1.5 text-xs font-semibold rounded bg-cyan-400 text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Assign Role'}
            </button>
          </form>

          {(statusMsg || errorMsg) && (
            <div
              className={`px-3 py-2 text-xs rounded border ${
                errorMsg
                  ? 'bg-rose-950/30 border-rose-800/60 text-rose-300'
                  : 'bg-emerald-950/20 border-emerald-800/60 text-emerald-300'
              }`}
            >
              {errorMsg ?? statusMsg}
            </div>
          )}

          <div className="overflow-x-auto border border-[#1E293B] rounded">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="bg-[#0B0E17]/70 border-b border-[#1E293B] text-slate-400">
                  <th className="py-2 px-3 font-medium">Email</th>
                  <th className="py-2 px-3 font-medium">Role</th>
                  <th className="py-2 px-3 font-medium">Updated By</th>
                  <th className="py-2 px-3 font-medium">Updated At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {loading ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-slate-500">
                      Loading roles...
                    </td>
                  </tr>
                ) : (
                  roles.map((r) => (
                    <tr key={r.email} className="hover:bg-[#1E293B]/30">
                      <td className="py-2 px-3 text-slate-200">{r.email}</td>
                      <td
                        className={`py-2 px-3 font-semibold ${
                          r.role === 'admin' ? 'text-emerald-400' : 'text-cyan-400'
                        }`}
                      >
                        {r.role.toUpperCase()}
                      </td>
                      <td className="py-2 px-3 text-slate-400">{r.updated_by ?? 'system'}</td>
                      <td className="py-2 px-3 text-slate-500">
                        {new Date(r.updated_at).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
