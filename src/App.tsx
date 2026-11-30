/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { User } from 'firebase/auth';
import { useCallback, useEffect, useState } from 'react';
import { CloudWorkspaceView } from './components/CloudWorkspaceView';
import { DiagnosticQaView } from './components/DiagnosticQaView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KnowledgeExplorerView } from './components/KnowledgeExplorerView';
import { PythonPackageStudioView } from './components/PythonPackageStudioView';
import { SchemaAndConflictsView } from './components/SchemaAndConflictsView';
import { ScraperQueueView } from './components/ScraperQueueView';
import { authFetch, initAuth } from './firebase';
import type {
  AutomotiveRecord,
  DomainPolicy,
  RagChunk,
  ScrapeJob,
  SpecConflict,
  UserRole,
} from './types/automotive';

type ActiveTab = 'knowledge' | 'scraper' | 'schema' | 'qa' | 'python' | 'cloud';

interface OverviewStats {
  total_records: number;
  oem_verified_records: number;
  total_rag_chunks: number;
  open_conflicts: number;
  quarantine_pending: number;
  authorized_domains: number;
  queued_jobs: number;
  completed_jobs: number;
  offline_mode: boolean;
}

const LOCAL_CACHE_KEY = 'autoelectric_lab_offline_records_v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('knowledge');
  const [records, setRecords] = useState<AutomotiveRecord[]>([]);
  const [jobs, setJobs] = useState<ScrapeJob[]>([]);
  const [domains, setDomains] = useState<DomainPolicy[]>([]);
  const [conflicts, setConflicts] = useState<SpecConflict[]>([]);
  const [chunks, setChunks] = useState<RagChunk[]>([]);
  const [overview, setOverview] = useState<OverviewStats>({
    total_records: 0,
    oem_verified_records: 0,
    total_rag_chunks: 0,
    open_conflicts: 0,
    quarantine_pending: 0,
    authorized_domains: 0,
    queued_jobs: 0,
    completed_jobs: 0,
    offline_mode: false,
  });
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);

  // Firebase Auth, RBAC role & in-memory Workspace OAuth token state
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [workspaceToken, setWorkspaceToken] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<UserRole | null>(null);

  useEffect(() => {
    const unsubscribe = initAuth((user, token) => {
      setFirebaseUser(user);
      setWorkspaceToken(token);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    if (!firebaseUser) {
      setUserRole(null);
      return;
    }
    void (async () => {
      try {
        const res = await authFetch('/api/auth/me');
        if (!active) return;
        if (res.ok) {
          const data = await res.json();
          const role = data.user?.role;
          if (role === 'admin' || role === 'technician') {
            setUserRole(role);
            return;
          }
        }
        setUserRole(
          firebaseUser.email?.toLowerCase() === 'rubenlleg12@gmail.com' ? 'admin' : 'technician'
        );
      } catch {
        if (active) {
          setUserRole(
            firebaseUser.email?.toLowerCase() === 'rubenlleg12@gmail.com' ? 'admin' : 'technician'
          );
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [firebaseUser]);

  const fetchAllData = useCallback(async () => {
    try {
      const [ovRes, recRes, jobRes, domRes, confRes, chunkRes] = await Promise.all([
        fetch('/api/overview'),
        fetch('/api/records'),
        fetch('/api/jobs'),
        fetch('/api/domains'),
        fetch('/api/conflicts'),
        fetch('/api/rag/chunks'),
      ]);

      if (!ovRes.ok || !recRes.ok) {
        throw new Error('Server API returned an error.');
      }

      const [ovData, recData, jobData, domData, confData, chunkData] = await Promise.all([
        ovRes.json(),
        recRes.json(),
        jobRes.json(),
        domRes.json(),
        confRes.json(),
        chunkRes.json(),
      ]);

      const fetchedRecords = (recData.records ?? []) as AutomotiveRecord[];
      setOverview(ovData as OverviewStats);
      setRecords(fetchedRecords);
      setJobs((jobData.jobs ?? []) as ScrapeJob[]);
      setDomains((domData.domains ?? []) as DomainPolicy[]);
      setConflicts((confData.conflicts ?? []) as SpecConflict[]);
      setChunks((chunkData.chunks ?? []) as RagChunk[]);
      setConnectionWarning(null);

      try {
        localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(fetchedRecords));
      } catch {
        // Ignore storage quota errors
      }
    } catch {
      // Offline browser fallback: serve cached records cleanly
      try {
        const cached = localStorage.getItem(LOCAL_CACHE_KEY);
        if (cached) {
          const parsed = JSON.parse(cached) as AutomotiveRecord[];
          setRecords(parsed);
          setConnectionWarning(
            'Running from local browser cache — previously collected automotive specifications remain searchable offline.'
          );
        }
      } catch {
        setConnectionWarning('Unable to reach backend API.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  const handleJumpToRecord = (recordId: string) => {
    setSelectedRecordId(recordId);
    setActiveTab('knowledge');
  };

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'knowledge', label: 'Knowledge' },
    { id: 'scraper', label: 'Scraper Queue' },
    { id: 'schema', label: 'Schema Lab' },
    { id: 'qa', label: 'Diagnostic Q&A' },
    { id: 'python', label: 'Python Package' },
  ];

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#0B0E17] text-[#E6ECF5] flex flex-col">
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="sticky top-0 z-30 bg-[#0B0E17]/95 backdrop-blur border-b border-[#1E293B]">
          <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
            {/* Zone 1: Single-line brand wordmark */}
            <button
              type="button"
              onClick={() => setActiveTab('knowledge')}
              className="text-base font-bold tracking-tight text-slate-100 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              AutoElectric Lab Pro
            </button>

            {/* Zone 2: 5 clean single-line text navigation links */}
            <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Primary Workspace">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-cyan-400 text-cyan-300'
                        : 'border-transparent text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: 1 primary action (Cloud & Google Workspace Hub) */}
            <div className="shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('cloud')}
                className={`inline-flex items-center px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'cloud'
                    ? 'text-slate-950 bg-cyan-300'
                    : 'text-slate-950 bg-cyan-400 hover:bg-cyan-300'
                }`}
              >
                {firebaseUser ? 'Cloud & Workspace' : 'Connect Google'}
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 space-y-6">
          {/* Calibrated Summary Strip (Real Live SQLite Counts) */}
          <section className="grid grid-cols-2 lg:grid-cols-4 border border-[#1E293B] bg-[#111827] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#1E293B]">
            <div className="px-5 py-3.5">
              <div className="text-xs text-slate-400">Validated Technical Records</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                  {overview.total_records}
                </span>
                <span className="text-xs font-mono tabular-nums text-emerald-400">
                  {overview.oem_verified_records} OEM verified
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5">
              <div className="text-xs text-slate-400">Indexed RAG Chunks</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                  {overview.total_rag_chunks}
                </span>
                <span className="text-xs font-mono text-slate-400">Draft 2020-12</span>
              </div>
            </div>

            <div className="px-5 py-3.5">
              <div className="text-xs text-slate-400">Specification Conflicts</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`text-2xl font-mono font-semibold tabular-nums ${
                    overview.open_conflicts > 0 ? 'text-amber-400' : 'text-slate-100'
                  }`}
                >
                  {overview.open_conflicts}
                </span>
                <span className="text-xs font-mono text-slate-400">
                  {overview.open_conflicts > 0 ? 'Pending review' : 'Zero conflicts'}
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5">
              <div className="text-xs text-slate-400">SQLite Scraper Queue</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                  {overview.queued_jobs}
                </span>
                <span
                  className={`text-xs font-mono ${
                    overview.offline_mode ? 'text-amber-400' : 'text-cyan-400'
                  }`}
                >
                  {overview.offline_mode ? 'Offline deferred' : `${overview.completed_jobs} completed`}
                </span>
              </div>
            </div>
          </section>

          {connectionWarning && (
            <div className="text-xs px-4 py-2.5 rounded-md bg-amber-950/30 border border-amber-800/60 text-amber-200">
              {connectionWarning}
            </div>
          )}

          {/* Active Workspace View */}
          {activeTab === 'knowledge' && (
            <KnowledgeExplorerView
              records={records}
              selectedRecordId={selectedRecordId}
              onSelectRecord={setSelectedRecordId}
              loading={loading}
              user={firebaseUser}
              userRole={userRole}
              accessToken={workspaceToken}
              onAuthChange={(u, t) => {
                setFirebaseUser(u);
                setWorkspaceToken(t);
              }}
            />
          )}

          {activeTab === 'scraper' && (
            <ScraperQueueView
              jobs={jobs}
              domains={domains}
              offlineMode={overview.offline_mode}
              userRole={userRole}
              isSignedIn={Boolean(firebaseUser)}
              onRequestSignIn={() => setActiveTab('cloud')}
              onRefreshAll={fetchAllData}
              onJumpToRecord={handleJumpToRecord}
            />
          )}

          {activeTab === 'schema' && (
            <SchemaAndConflictsView
              records={records}
              conflicts={conflicts}
              chunks={chunks}
              userRole={userRole}
              isSignedIn={Boolean(firebaseUser)}
              quarantinePending={overview.quarantine_pending}
              onRequestSignIn={() => setActiveTab('cloud')}
              onRefreshAll={fetchAllData}
              onJumpToRecord={handleJumpToRecord}
            />
          )}

          {activeTab === 'qa' && (
            <DiagnosticQaView
              offlineMode={overview.offline_mode}
              onJumpToRecord={handleJumpToRecord}
            />
          )}

          {activeTab === 'python' && <PythonPackageStudioView />}

          {activeTab === 'cloud' && (
            <CloudWorkspaceView
              records={records}
              user={firebaseUser}
              userRole={userRole}
              accessToken={workspaceToken}
              authReady={authReady}
              onAuthChange={(u, t) => {
                setFirebaseUser(u);
                setWorkspaceToken(t);
              }}
              onRefreshAll={fetchAllData}
              onJumpToRecord={handleJumpToRecord}
            />
          )}
        </main>
      </div>
    </ErrorBoundary>
  );
}
