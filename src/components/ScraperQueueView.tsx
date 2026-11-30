import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  ListPlus,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../firebase';
import type {
  CrawlPageRecord,
  DomainPolicy,
  ExtractMode,
  QueueWorkerStatus,
  RecordType,
  ScrapeJob,
  SourceTier,
  UserRole,
} from '../types/automotive';
import { parseBulkUrlsInput, type BulkDelimiterMode } from '../utils/bulkUrlParser';
import { OemRegistryPanel } from './OemRegistryPanel';

interface ScraperQueueViewProps {
  jobs: ScrapeJob[];
  domains: DomainPolicy[];
  offlineMode: boolean;
  userRole?: UserRole | null;
  isSignedIn?: boolean;
  onRequestSignIn?: () => void;
  onRefreshAll: () => Promise<void>;
  onJumpToRecord: (recordId: string) => void;
}

const PRESET_PUBLIC_URLS: Array<{ label: string; url: string; tier: SourceTier }> = [
  {
    label: 'OBD-Codes P0335',
    url: 'https://www.obd-codes.com/p0335',
    tier: 'generic_guidance',
  },
  {
    label: 'PicoScope CKP Guide',
    url: 'https://www.picoauto.com/library/automotive-guided-tests/crankshaft-sensor-inductive',
    tier: 'aftermarket_reference',
  },
  {
    label: 'OBD-Codes P0171',
    url: 'https://www.obd-codes.com/p0171',
    tier: 'generic_guidance',
  },
];

export const ScraperQueueView: React.FC<ScraperQueueViewProps> = ({
  jobs: initialJobs,
  domains,
  offlineMode,
  userRole = null,
  isSignedIn = false,
  onRequestSignIn,
  onRefreshAll,
  onJumpToRecord,
}) => {
  const [liveJobs, setLiveJobs] = useState<ScrapeJob[]>(initialJobs);
  const [worker, setWorker] = useState<QueueWorkerStatus | null>(null);
  const [expandedJobPages, setExpandedJobPages] = useState<Record<string, CrawlPageRecord[]>>({});
  const [openJobTreeId, setOpenJobTreeId] = useState<string | null>(null);
  const [loadingJobTreeId, setLoadingJobTreeId] = useState<string | null>(null);

  // Composer state (always unlocked even while worker is scraping!)
  const [inputMode, setInputMode] = useState<'single' | 'bulk'>('single');
  const [url, setUrl] = useState('');
  const [bulkUrlsText, setBulkUrlsText] = useState('');
  const [delimiterMode, setDelimiterMode] = useState<BulkDelimiterMode>('auto');
  const [selectedCsvColumn, setSelectedCsvColumn] = useState<number | 'all'>('all');
  const [uploadedCsvFileName, setUploadedCsvFileName] = useState<string | null>(null);
  const [showParsedPreview, setShowParsedPreview] = useState(false);
  const [isDragOverBulk, setIsDragOverBulk] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const [extractMode, setExtractMode] = useState<ExtractMode>('all_categories');
  const [recordType, setRecordType] = useState<RecordType>('sensor_specification');
  const [maxDepth, setMaxDepth] = useState<number>(2);
  const [maxPages, setMaxPages] = useState<number>(15);
  const [sourceTier, setSourceTier] = useState<SourceTier>('oem_verified');

  const existingQueueUrls = useMemo(() => {
    const set = new Set<string>();
    for (const j of liveJobs) {
      if (j.status === 'queued' || j.status === 'running' || j.status === 'deferred_offline') {
        set.add(j.url.trim().toLowerCase());
      }
    }
    return set;
  }, [liveJobs]);

  const parsedBulk = useMemo(
    () =>
      parseBulkUrlsInput(bulkUrlsText, {
        delimiterMode,
        selectedColumnIndex: selectedCsvColumn,
        existingQueueUrls,
      }),
    [bulkUrlsText, delimiterMode, selectedCsvColumn, existingQueueUrls]
  );

  const handleBulkFileLoad = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        setFeedback({ tone: 'error', message: `File "${file.name}" is empty.` });
        return;
      }
      setInputMode('bulk');
      setSelectedCsvColumn('all');
      setUploadedCsvFileName(file.name);
      setBulkUrlsText(content);
      setShowParsedPreview(true);
      setFeedback({
        tone: 'info',
        message: `Loaded "${file.name}" into Bulk CSV Separator. Review valid links below and click Enqueue.`,
      });
    };
    reader.onerror = () => {
      setFeedback({ tone: 'error', message: `Could not read "${file.name}".` });
    };
    reader.readAsText(file);
  };

  // Master Prompt editor state
  const [promptOpen, setPromptOpen] = useState(false);
  const [masterPrompt, setMasterPrompt] = useState('');
  const [promptDirty, setPromptDirty] = useState(false);
  const [promptSaving, setPromptSaving] = useState(false);

  // Secondary action states (never block URL submission!)
  const [submittingUrl, setSubmittingUrl] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'success' | 'error'; message: string } | null>(null);
  const [robotsResult, setRobotsResult] = useState<{
    domain: string;
    allowed: boolean;
    crawl_delay_sec: number | null;
    robots_url: string;
    rules_count: number;
    note: string;
  } | null>(null);
  const [rpsDrafts, setRpsDrafts] = useState<Record<string, { rps: string; delay: string }>>({});

  const prevCompletedCountRef = useRef<number>(
    initialJobs.filter((j) => j.status === 'completed').length
  );

  // Sync props when parent refreshes
  useEffect(() => {
    setLiveJobs(initialJobs);
  }, [initialJobs]);

  // Load persisted Master Prompt & initial worker status on mount
  useEffect(() => {
    fetch('/api/master-prompt')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.master_prompt === 'string') {
          setMasterPrompt(d.master_prompt);
        }
      })
      .catch(() => {});

    fetch('/api/worker/status')
      .then((r) => r.json())
      .then((d) => {
        if (d.worker) setWorker(d.worker as QueueWorkerStatus);
      })
      .catch(() => {});
  }, []);

  // Poll live queue progress every 2s strictly while jobs are actively running or queued
  const hasActiveOrQueued = useMemo(
    () =>
      Boolean(worker?.running) ||
      liveJobs.some((j) => j.status === 'running' || j.status === 'queued'),
    [worker, liveJobs]
  );

  useEffect(() => {
    if (!hasActiveOrQueued || offlineMode) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/jobs');
        if (!res.ok) return;
        const data = await res.json();
        const nextJobs = (data.jobs ?? []) as ScrapeJob[];
        setLiveJobs(nextJobs);
        if (data.worker) setWorker(data.worker as QueueWorkerStatus);

        const completedNow = nextJobs.filter((j) => j.status === 'completed').length;
        if (completedNow !== prevCompletedCountRef.current) {
          prevCompletedCountRef.current = completedNow;
          await onRefreshAll();
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [hasActiveOrQueued, offlineMode, onRefreshAll]);

  // Compute FIFO queue positions (#1, #2, #3...) for pending queued websites
  const queueOrderMap = useMemo(() => {
    const queuedSorted = liveJobs
      .filter((j) => j.status === 'queued')
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    const map = new Map<string, number>();
    queuedSorted.forEach((j, idx) => map.set(j.job_id, idx + 1));
    return map;
  }, [liveJobs]);

  const runningJob = useMemo(
    () => liveJobs.find((j) => j.status === 'running') ?? null,
    [liveJobs]
  );
  const queuedCount = queueOrderMap.size;
  const deferredCount = useMemo(
    () => liveJobs.filter((j) => j.status === 'deferred_offline').length,
    [liveJobs]
  );

  const handleToggleCrawlTree = async (jobId: string) => {
    if (openJobTreeId === jobId) {
      setOpenJobTreeId(null);
      return;
    }
    setOpenJobTreeId(jobId);
    setLoadingJobTreeId(jobId);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/pages`);
      if (res.ok) {
        const data = await res.json();
        setExpandedJobPages((prev) => ({
          ...prev,
          [jobId]: (data.pages ?? []) as CrawlPageRecord[],
        }));
      }
    } finally {
      setLoadingJobTreeId(null);
    }
  };

  const handleSaveMasterPrompt = async () => {
    setPromptSaving(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/master-prompt', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ master_prompt: masterPrompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to save Master Prompt.');
      setMasterPrompt(data.master_prompt);
      setPromptDirty(false);
      setFeedback({
        tone: 'success',
        message: 'Master Prompt saved. All newly queued websites will use this extraction prompt automatically.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setPromptSaving(false);
    }
  };

  const handleResetMasterPrompt = async () => {
    setPromptSaving(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/master-prompt/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reset failed.');
      setMasterPrompt(data.master_prompt);
      setPromptDirty(false);
      setFeedback({ tone: 'info', message: 'Master Prompt restored to default 7-category automotive template.' });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Reset failed.' });
    } finally {
      setPromptSaving(false);
    }
  };

  const handleToggleWorkerPause = async () => {
    const isPaused = Boolean(worker?.paused);
    setBusyAction('worker-pause');
    try {
      const res = await authFetch(isPaused ? '/api/worker/resume' : '/api/worker/pause', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign in required to control worker.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      setFeedback({
        tone: 'info',
        message: isPaused
          ? 'Auto-Queue Worker resumed — processing queued websites sequentially.'
          : 'Auto-Queue Worker paused — you can keep adding websites and resume anytime.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Worker toggle failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleOffline = async () => {
    setBusyAction('offline');
    setFeedback(null);
    try {
      const res = await authFetch('/api/offline-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offline_mode: !offlineMode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update offline mode.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      await onRefreshAll();
      setFeedback({
        tone: 'info',
        message: !offlineMode
          ? 'Offline Mode enabled: new URLs are stored in SQLite for deferred synchronization.'
          : 'Online Mode restored: sequential auto-queue worker resumed automatically.',
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Toggle failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckRobots = async () => {
    const target = inputMode === 'single' ? url.trim() : parsedBulk.validUrls[0] ?? '';
    if (!target) {
      setFeedback({
        tone: 'error',
        message: 'Enter or paste at least one valid public http:// or https:// URL first.',
      });
      return;
    }
    setBusyAction('robots');
    setFeedback(null);
    setRobotsResult(null);
    try {
      const res = await fetch('/api/robots/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'robots.txt preflight failed.');
      setRobotsResult(data);
      await onRefreshAll();
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Preflight failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  // Non-blocking single URL submit (can be called repeatedly while another site is scraping!)
  const handleEnqueueSingle = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setFeedback({ tone: 'error', message: 'Enter a target website URL (starting with http:// or https://).' });
      return;
    }

    setSubmittingUrl(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          extract_mode: extractMode,
          max_depth: maxDepth,
          max_pages: maxPages,
          target_record_type: recordType,
          source_tier: sourceTier,
          auto_start: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to enqueue website.');

      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      setUrl('');

      const jobsRes = await fetch('/api/jobs');
      if (jobsRes.ok) {
        const jobsData = await jobsRes.json();
        setLiveJobs((jobsData.jobs ?? []) as ScrapeJob[]);
        if (jobsData.worker) setWorker(jobsData.worker as QueueWorkerStatus);
      }

      if (data.duplicate) {
        setFeedback({
          tone: 'info',
          message: `URL is already active or queued (${data.job.job_id}).`,
        });
      } else if (data.job?.status === 'deferred_offline') {
        setFeedback({
          tone: 'info',
          message: `Saved offline in SQLite queue (${data.job.job_id}). It will auto-process when Online Mode is enabled.`,
        });
      } else {
        setFeedback({
          tone: 'success',
          message: runningJob
            ? `Queued "${data.job.domain}" right behind the current active scrape. You can keep adding more websites.`
            : `Started Master Prompt extraction for "${data.job.domain}". You can already queue the next website now.`,
        });
      }
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Enqueue failed.' });
    } finally {
      setSubmittingUrl(false);
    }
  };

  // Non-blocking multi-URL bulk enqueue (powered by CSV / multi-delimiter sanitizer)
  const handleEnqueueBulk = async (explicitUrls?: string[]) => {
    const rawList = explicitUrls ?? parsedBulk.validUrls;

    if (rawList.length === 0) {
      setFeedback({
        tone: 'error',
        message:
          parsedBulk.invalidEntries.length > 0
            ? `No valid http:// or https:// URLs found (${parsedBulk.invalidEntries.length} quarantined entry/entries). Inspect details below.`
            : 'Paste comma-, semicolon-, or newline-separated http:// or https:// URLs, or upload a .csv file.',
      });
      return;
    }

    setSubmittingUrl(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/jobs/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urls: rawList,
          extract_mode: extractMode,
          max_depth: maxDepth,
          max_pages: maxPages,
          target_record_type: recordType,
          source_tier: sourceTier,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk enqueue failed.');

      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      if (!explicitUrls) {
        setBulkUrlsText('');
        setUploadedCsvFileName(null);
        setSelectedCsvColumn('all');
        setShowParsedPreview(false);
      }

      const jobsRes = await fetch('/api/jobs');
      if (jobsRes.ok) {
        const jobsData = await jobsRes.json();
        setLiveJobs((jobsData.jobs ?? []) as ScrapeJob[]);
        if (jobsData.worker) setWorker(jobsData.worker as QueueWorkerStatus);
      }

      const parts: string[] = [
        `Queued ${data.enqueued?.length ?? 0} sanitized website(s) for sequential Master Prompt extraction`,
      ];
      const totalDupes = (data.duplicates?.length ?? 0) + (explicitUrls ? 0 : parsedBulk.duplicates.length);
      const totalInvalid = (data.invalid?.length ?? 0) + (explicitUrls ? 0 : parsedBulk.invalidEntries.length);
      if (totalDupes > 0) parts.push(`${totalDupes} duplicate(s) skipped`);
      if (totalInvalid > 0) parts.push(`${totalInvalid} invalid token(s) safely separated`);

      setFeedback({
        tone: (data.enqueued?.length ?? 0) > 0 ? 'success' : 'info',
        message: `${parts.join(' · ')}. You can keep adding more URLs while they process.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Bulk enqueue failed.' });
    } finally {
      setSubmittingUrl(false);
    }
  };

  const handleRunJob = async (jobId: string) => {
    setBusyAction(jobId);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/run`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Execution failed.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      await onRefreshAll();
      setFeedback({
        tone: data.job?.status === 'completed' ? 'success' : 'info',
        message: `Job ${jobId} finished (${data.job?.status}): ${data.job?.progress_stage ?? data.job?.error_message ?? 'Done'}.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Job run failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setBusyAction(`del-${jobId}`);
    try {
      const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to remove job.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      setLiveJobs((prev) => prev.filter((j) => j.job_id !== jobId));
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Delete failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncOffline = async () => {
    setBusyAction('sync');
    setFeedback(null);
    try {
      const res = await authFetch('/api/jobs/sync-offline', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      await onRefreshAll();
      setFeedback({
        tone: 'success',
        message: `Moved ${data.synced_count} deferred job(s) into the live sequential auto-queue.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Sync failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResumeFailed = async () => {
    setBusyAction('resume');
    try {
      const res = await authFetch('/api/jobs/resume', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign in required to resume jobs.');
      if (data.worker) setWorker(data.worker as QueueWorkerStatus);
      await onRefreshAll();
      setFeedback({
        tone: 'info',
        message: `Re-queued ${data.resumed_count} interrupted or retryable job(s) into the auto-worker.`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Resume failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveDomainPolicy = async (domain: string, fallbackRps: number, fallbackDelay: number | null) => {
    const draft = rpsDrafts[domain];
    const rps = Number(draft?.rps ?? fallbackRps);
    const delayStr = draft?.delay ?? (fallbackDelay !== null ? String(fallbackDelay) : '');
    setBusyAction(`domain-${domain}`);
    try {
      const res = await authFetch(`/api/domains/${encodeURIComponent(domain)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests_per_second: rps,
          crawl_delay_sec: delayStr === '' ? null : Number(delayStr),
          enabled: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update rate limit.');
      await onRefreshAll();
      setFeedback({ tone: 'success', message: `Updated rate limit for ${domain} to ${rps} req/s.` });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5">
      {!isSignedIn && (
        <div className="border border-amber-800/60 bg-amber-950/25 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
          <span>
            Sign in with Google (Technician or Admin role) to enqueue recursive OEM scrapes, control the worker, or modify the OEM Registry.
          </span>
          {onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="px-3 py-1 text-xs font-semibold rounded bg-cyan-400 text-slate-950 hover:bg-cyan-300"
            >
              Sign In with Google
            </button>
          )}
        </div>
      )}
      {/* 1. Live Sequential Auto-Queue Status Strip */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
            <span
              className={
                offlineMode
                  ? 'text-amber-400'
                  : worker?.paused
                    ? 'text-amber-300'
                    : runningJob || worker?.running
                      ? 'text-cyan-300'
                      : 'text-emerald-400'
              }
            >
              {offlineMode
                ? '▲ OFFLINE DEFERRED'
                : worker?.paused
                  ? '❚❚ AUTO-QUEUE PAUSED'
                  : runningJob || worker?.running
                    ? '● PROCESSING SEQUENTIALLY'
                    : '● AUTO-QUEUE READY'}
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-300">{queuedCount} waiting in queue</span>
            {deferredCount > 0 && (
              <>
                <span className="text-slate-600">·</span>
                <span className="text-amber-400">{deferredCount} deferred offline</span>
              </>
            )}
          </div>

          {runningJob ? (
            <div className="text-xs text-slate-300 font-mono truncate">
              Active: <span className="text-cyan-300">{runningJob.url}</span>{' '}
              <span className="text-slate-400">
                — {runningJob.progress_stage ?? 'Processing...'} ({runningJob.pages_crawled}/{runningJob.max_pages} pages)
              </span>
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              Add one or multiple websites below. New URLs are accepted anytime—even mid-scrape—and processed automatically one after another across all 7 automotive categories.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleWorkerPause}
            disabled={busyAction === 'worker-pause' || offlineMode}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 disabled:opacity-40 whitespace-nowrap"
          >
            {worker?.paused ? (
              <>
                <Play className="w-3.5 h-3.5 text-emerald-400" /> Resume Worker
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5 text-amber-400" /> Pause Worker
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleOffline}
            disabled={busyAction === 'offline'}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              offlineMode
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-[#0B0E17] text-slate-200 border-[#1E293B] hover:border-slate-600'
            }`}
          >
            {offlineMode ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5 text-emerald-400" />}
            {offlineMode ? 'Offline Queue Mode' : 'Online Mode'}
          </button>

          <button
            type="button"
            onClick={handleResumeFailed}
            disabled={busyAction === 'resume'}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-slate-600 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry Failed
          </button>

          {deferredCount > 0 && !offlineMode && (
            <button
              type="button"
              onClick={handleSyncOffline}
              disabled={busyAction === 'sync'}
              className="px-3 py-2 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap"
            >
              Sync Deferred ({deferredCount})
            </button>
          )}
        </div>
      </div>

      {/* 2. Always-Unlocked Non-Blocking Website Composer & Master Prompt Panel */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Master Prompt All-Category Website Scraper
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Single-pass Gemini 4 Hydrogen + HTML fallback extraction across all 7 Draft 2020-12 categories with automatic SI/Imperial unit normalization and robots.txt verification.
            </p>
          </div>

          {/* Single URL vs Bulk Multi-URL Toggle */}
          <div className="flex items-center bg-[#0B0E17] border border-[#1E293B] rounded-md p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setInputMode('single')}
              className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap ${
                inputMode === 'single'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Single URL
            </button>
            <button
              type="button"
              onClick={() => setInputMode('bulk')}
              className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap ${
                inputMode === 'bulk'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Bulk Queue (Multi-URL)
            </button>
          </div>
        </div>

        {/* Always-Unlocked Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (inputMode === 'single') {
              void handleEnqueueSingle();
            } else {
              void handleEnqueueBulk();
            }
          }}
          className="space-y-3"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
            <div className={extractMode === 'single_category' ? 'lg:col-span-5' : 'lg:col-span-6'}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label htmlFor="scrape-url" className="block text-xs text-slate-400">
                  {inputMode === 'single'
                    ? 'Authorized Website URL (Press Enter to queue immediately — even mid-scrape)'
                    : 'Bulk CSV / Delimited Links (Comma, Semicolon, Newline, or .CSV Upload)'}
                </label>
                {inputMode === 'bulk' && (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={csvFileInputRef}
                      type="file"
                      accept=".csv,.txt,text/csv,text/plain"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBulkFileLoad(file);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => csvFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-cyan-300 bg-[#0B0E17] border border-cyan-500/40 hover:bg-cyan-500/10 rounded whitespace-nowrap"
                    >
                      <Upload className="w-3 h-3" /> Upload .CSV / .TXT
                    </button>
                  </div>
                )}
              </div>

              {inputMode === 'single' ? (
                <input
                  id="scrape-url"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.obd-codes.com/p0335"
                  className="w-full px-3 py-2 text-sm font-mono bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              ) : (
                <div className="space-y-2">
                  {/* CSV Delimiter Mode & Column Selector Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0B0E17] border border-[#1E293B] rounded-md px-2.5 py-1.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-400">Separator:</span>
                      <select
                        aria-label="Bulk URL CSV delimiter mode"
                        value={delimiterMode}
                        onChange={(e) => setDelimiterMode(e.target.value as BulkDelimiterMode)}
                        className="bg-[#111827] border border-[#1E293B] rounded px-2 py-0.5 text-[11px] text-slate-200 focus:outline-none focus:border-cyan-500"
                      >
                        <option value="auto">Auto-Detect (CSV / , / ; / Newline)</option>
                        <option value="comma">Comma CSV (,)</option>
                        <option value="semicolon">Semicolon (;)</option>
                        <option value="newline">Newline Only</option>
                      </select>

                      {parsedBulk.isMultiColumnCsv && (
                        <select
                          aria-label="Select CSV URL column"
                          value={selectedCsvColumn === 'all' ? 'all' : String(selectedCsvColumn)}
                          onChange={(e) =>
                            setSelectedCsvColumn(e.target.value === 'all' ? 'all' : Number(e.target.value))
                          }
                          className="bg-[#111827] border border-cyan-500/40 rounded px-2 py-0.5 text-[11px] text-cyan-300 focus:outline-none"
                        >
                          <option value="all">
                            All URL Columns ({parsedBulk.detectedColumns.filter((c) => c.urlCount > 0).length})
                          </option>
                          {parsedBulk.detectedColumns.map((col) => (
                            <option key={col.index} value={col.index}>
                              {col.header} ({col.urlCount} URL{col.urlCount === 1 ? '' : 's'})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {uploadedCsvFileName && (
                      <div className="inline-flex items-center gap-1.5 text-cyan-300 font-mono">
                        <FileSpreadsheet className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[140px]">{uploadedCsvFileName}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setUploadedCsvFileName(null);
                            setBulkUrlsText('');
                            setSelectedCsvColumn('all');
                          }}
                          className="text-slate-400 hover:text-slate-200"
                          aria-label="Clear uploaded CSV"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Paste or Drag-Drop Bulk CSV Textarea */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragOverBulk(true);
                    }}
                    onDragLeave={() => setIsDragOverBulk(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragOverBulk(false);
                      const file = e.dataTransfer.files?.[0];
                      if (file) handleBulkFileLoad(file);
                    }}
                    className={`rounded-md transition-colors ${
                      isDragOverBulk ? 'ring-1 ring-cyan-400' : ''
                    }`}
                  >
                    <textarea
                      id="scrape-url"
                      rows={4}
                      value={bulkUrlsText}
                      onChange={(e) => setBulkUrlsText(e.target.value)}
                      placeholder={
                        'Paste CSV or comma/semicolon/newline URLs, or drop a .csv file here:\nhttps://www.obd-codes.com/p0335, https://www.obd-codes.com/p0171;\n"https://www.picoauto.com/library/automotive-guided-tests/crankshaft-sensor-inductive"'
                      }
                      className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 leading-relaxed"
                    />
                  </div>

                  {/* Live Sanitizer Counters & Quarantine Inspector */}
                  {bulkUrlsText.trim().length > 0 && (
                    <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md px-3 py-2 space-y-2 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3 h-3" /> {parsedBulk.validUrls.length} Valid Ready
                          </span>
                          {parsedBulk.duplicates.length > 0 && (
                            <span className="text-amber-300">
                              ○ {parsedBulk.duplicates.length} Duplicate{parsedBulk.duplicates.length === 1 ? '' : 's'} Skipped
                            </span>
                          )}
                          {parsedBulk.invalidEntries.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-rose-400">
                              <AlertTriangle className="w-3 h-3" /> {parsedBulk.invalidEntries.length} Invalid Quarantined
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          {parsedBulk.validUrls.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setBulkUrlsText(parsedBulk.validUrls.join('\n'));
                                setDelimiterMode('newline');
                                setSelectedCsvColumn('all');
                                setUploadedCsvFileName(null);
                              }}
                              className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
                              title="Replace textarea with clean one-per-line valid URLs"
                            >
                              <Sparkles className="w-3 h-3" /> Clean &amp; Format List
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setShowParsedPreview((v) => !v)}
                            className="text-slate-400 hover:text-slate-200 underline underline-offset-2 whitespace-nowrap"
                          >
                            {showParsedPreview ? 'Hide Details' : 'Inspect Parsed Links'}
                          </button>
                        </div>
                      </div>

                      {showParsedPreview && (
                        <div className="border-t border-[#1E293B] pt-2 space-y-2 max-h-40 overflow-y-auto font-mono">
                          {parsedBulk.validUrls.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-emerald-400 font-sans font-medium">
                                Valid URLs to Enqueue ({parsedBulk.validUrls.length}):
                              </div>
                              {parsedBulk.validUrls.map((u, idx) => (
                                <div key={idx} className="text-slate-300 truncate">
                                  {idx + 1}. {u}
                                </div>
                              ))}
                            </div>
                          )}

                          {parsedBulk.duplicates.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-amber-300 font-sans font-medium">
                                Duplicates Skipped ({parsedBulk.duplicates.length}):
                              </div>
                              {parsedBulk.duplicates.map((d, idx) => (
                                <div key={idx} className="text-slate-400 truncate">
                                  {d.url} — {d.reason}
                                </div>
                              ))}
                            </div>
                          )}

                          {parsedBulk.invalidEntries.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-rose-400 font-sans font-medium">
                                Quarantined Non-URL / Invalid Tokens ({parsedBulk.invalidEntries.length}):
                              </div>
                              {parsedBulk.invalidEntries.map((inv, idx) => (
                                <div key={idx} className="text-rose-300/90 truncate">
                                  &quot;{inv.raw}&quot; — {inv.reason}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="extract-mode" className="block text-xs text-slate-400 mb-1">
                Extraction Mode
              </label>
              <select
                id="extract-mode"
                value={extractMode}
                onChange={(e) => setExtractMode(e.target.value as ExtractMode)}
                className="w-full px-2.5 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="all_categories">All 7 Categories (Auto)</option>
                <option value="single_category">Single Schema Only</option>
              </select>
            </div>

            {extractMode === 'single_category' && (
              <div className="lg:col-span-2">
                <label htmlFor="target-type" className="block text-xs text-slate-400 mb-1">
                  Schema Override
                </label>
                <select
                  id="target-type"
                  value={recordType}
                  onChange={(e) => setRecordType(e.target.value as RecordType)}
                  className="w-full px-2.5 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
                >
                  <option value="sensor_specification">Sensor Spec</option>
                  <option value="ecu_pinout">ECU Pinout</option>
                  <option value="oscilloscope_waveform">Oscilloscope Waveform</option>
                  <option value="component_specification">Component Spec</option>
                  <option value="dtc_record">OBD-II DTC</option>
                  <option value="diagnostic_procedure">Procedure</option>
                  <option value="vehicle_identification">Vehicle ID</option>
                </select>
              </div>
            )}

            <div className={extractMode === 'single_category' ? 'lg:col-span-3' : 'lg:col-span-2'}>
              <label htmlFor="crawl-depth" className="block text-xs text-slate-400 mb-1">
                Recursive Crawl Scope
              </label>
              <select
                id="crawl-depth"
                value={`${maxDepth}:${maxPages}`}
                onChange={(e) => {
                  const [d, p] = e.target.value.split(':').map(Number);
                  setMaxDepth(Number.isFinite(d) ? d : 2);
                  setMaxPages(Number.isFinite(p) ? p : 15);
                }}
                className="w-full px-2.5 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="0:1">Depth 0 · Exact Page (1)</option>
                <option value="1:5">Depth 1 · Same-Family (5)</option>
                <option value="2:15">Depth 2 · Same-Family (15 · Default)</option>
                <option value="3:30">Depth 3 · Deep Family (30)</option>
              </select>
            </div>

            {extractMode === 'all_categories' && (
              <div className="lg:col-span-2">
                <label htmlFor="source-tier" className="block text-xs text-slate-400 mb-1">
                  Source Tier
                </label>
                <select
                  id="source-tier"
                  value={sourceTier}
                  onChange={(e) => setSourceTier(e.target.value as SourceTier)}
                  className="w-full px-2.5 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
                >
                  <option value="oem_verified">OEM Verified</option>
                  <option value="aftermarket_reference">Aftermarket Ref</option>
                  <option value="generic_guidance">Generic Guidance</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
              <span>Quick examples:</span>
              {PRESET_PUBLIC_URLS.map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  onClick={() => {
                    if (inputMode === 'single') {
                      setUrl(preset.url);
                    } else {
                      setBulkUrlsText((prev) => (prev ? `${prev}\n${preset.url}` : preset.url));
                    }
                    setSourceTier(preset.tier);
                  }}
                  className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                >
                  {preset.label}
                </button>
              ))}
              <span aria-hidden="true" className="text-slate-600">·</span>
              <button
                type="button"
                disabled={submittingUrl}
                onClick={() => handleEnqueueBulk(PRESET_PUBLIC_URLS.map((p) => p.url))}
                className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2 whitespace-nowrap"
              >
                Queue All 3 Sequentially
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCheckRobots}
                disabled={busyAction === 'robots'}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                {busyAction === 'robots' ? 'Checking...' : 'Check robots.txt'}
              </button>

              <button
                type="submit"
                disabled={submittingUrl || (inputMode === 'bulk' && parsedBulk.validUrls.length === 0)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <ListPlus className="w-3.5 h-3.5" />
                {submittingUrl
                  ? 'Adding...'
                  : inputMode === 'bulk'
                    ? `Enqueue Valid URLs (${parsedBulk.validUrls.length})`
                    : runningJob
                      ? 'Add Next to Queue'
                      : 'Add & Auto-Scrape'}
              </button>
            </div>
          </div>
        </form>

        {/* Collapsible Pre-Loaded Editable Master Prompt Section */}
        <div className="border-t border-[#1E293B] pt-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-400 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-200">Active Master Prompt</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-mono text-[11px] text-cyan-400">
                  Vehicle · ECU Pinout · Sensor · Waveform · Component · DTC · Procedure
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500">
                  {masterPrompt.length} chars
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPromptOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/40 whitespace-nowrap"
            >
              {promptOpen ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" /> Hide Master Prompt
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" /> Edit Master Prompt
                </>
              )}
            </button>
          </div>

          {promptOpen && (
            <div className="space-y-2.5 bg-[#0B0E17] border border-[#1E293B] rounded-md p-3.5">
              <textarea
                rows={10}
                value={masterPrompt}
                onChange={(e) => {
                  setMasterPrompt(e.target.value);
                  setPromptDirty(true);
                }}
                spellCheck={false}
                className="w-full p-3 text-xs font-mono bg-[#070A12] border border-[#1E293B] rounded-md text-slate-200 focus:outline-none focus:border-cyan-500 leading-relaxed"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Saved in SQLite and automatically applied to every newly queued website. Zero-fabrication and Draft 2020-12 schema gates remain enforced.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={promptSaving}
                    onClick={handleResetMasterPrompt}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-300 bg-[#111827] border border-[#1E293B] rounded hover:border-slate-500 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Reset Default
                  </button>
                  <button
                    type="button"
                    disabled={promptSaving || !promptDirty}
                    onClick={handleSaveMasterPrompt}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" /> {promptSaving ? 'Saving...' : 'Save Master Prompt'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {feedback && (
          <div
            className={`text-xs px-3.5 py-2.5 rounded-md border ${
              feedback.tone === 'error'
                ? 'bg-rose-950/30 border-rose-800/60 text-rose-200'
                : feedback.tone === 'success'
                  ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                  : 'bg-[#0B0E17] border-[#1E293B] text-slate-300'
            }`}
          >
            {feedback.message}
          </div>
        )}

        {robotsResult && (
          <div className="text-xs font-mono tabular-nums bg-[#0B0E17] border border-[#1E293B] rounded-md p-3.5 space-y-1">
            <div className="flex flex-wrap items-center gap-3">
              <span className={robotsResult.allowed ? 'text-emerald-400' : 'text-rose-400'}>
                {robotsResult.allowed ? '● ALLOWED BY ROBOTS.TXT' : '✖ DISALLOWED BY ROBOTS.TXT'}
              </span>
              <span className="text-slate-400">Domain: {robotsResult.domain}</span>
              <span className="text-slate-400">
                Crawl-delay: {robotsResult.crawl_delay_sec !== null ? `${robotsResult.crawl_delay_sec}s` : 'Default'}
              </span>
              <span className="text-slate-400">Rules parsed: {robotsResult.rules_count}</span>
            </div>
            <div className="text-slate-400 font-sans">{robotsResult.note}</div>
          </div>
        )}
      </div>

      {/* 3. Continuous Sequential SQLite Job Queue Table */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">
            Sequential SQLite Scraping Queue & Extracted Records
          </h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {liveJobs.length} total · {queuedCount} queued ·{' '}
            {liveJobs.filter((j) => j.status === 'completed').length} completed
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Website & Live Stage</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Mode / Depth</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Queue Status</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Engine / HTTP</th>
                <th className="py-2.5 px-3 font-medium">Extracted Records</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B] align-top">
              {liveJobs.map((job) => {
                const queuePos = queueOrderMap.get(job.job_id);
                const statusClass =
                  job.status === 'completed'
                    ? 'text-emerald-400'
                    : job.status === 'blocked_robots' ||
                        job.status === 'blocked_registry' ||
                        job.status === 'failed'
                      ? 'text-rose-400'
                      : job.status === 'deferred_offline'
                        ? 'text-amber-400'
                        : job.status === 'running'
                          ? 'text-cyan-300'
                          : 'text-slate-300';

                const recordIds =
                  job.created_record_ids?.length > 0
                    ? job.created_record_ids
                    : job.created_record_id
                      ? [job.created_record_id]
                      : [];
                const isTreeOpen = openJobTreeId === job.job_id;
                const treePages = expandedJobPages[job.job_id] ?? [];

                return (
                  <React.Fragment key={job.job_id}>
                    <tr
                      className={job.status === 'running' ? 'bg-[#151D2E]' : 'hover:bg-[#151D2E]/50'}
                    >
                      <td className="py-3 px-4 max-w-sm">
                        <div className="font-mono text-slate-200 truncate" title={job.url}>
                          {job.url}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {job.progress_stage ?? job.job_id}
                        </div>
                        {job.error_message && (
                          <div className="text-[11px] text-amber-300/90 mt-0.5 break-words">
                            {job.error_message}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 font-mono tabular-nums text-[11px] text-slate-300 whitespace-nowrap">
                        <div>{job.extract_mode === 'all_categories' ? 'All 7 Categories' : job.target_record_type}</div>
                        <div className="text-slate-500">
                          Depth {job.max_depth ?? 2} · {job.pages_crawled}/{job.max_pages} pg
                        </div>
                      </td>

                      <td className={`py-3 px-3 font-mono whitespace-nowrap ${statusClass}`}>
                        {job.status === 'running'
                          ? '● Processing Now'
                          : job.status === 'queued' && queuePos
                            ? `○ Queued (#${queuePos})`
                            : job.status === 'completed'
                              ? '● Completed'
                              : job.status === 'blocked_robots'
                                ? '✖ Blocked (robots)'
                                : job.status === 'blocked_registry'
                                  ? '✖ Blocked (OEM Registry)'
                                  : job.status === 'failed'
                                    ? '✖ Failed'
                                    : '▲ Deferred Offline'}
                      </td>

                      <td className="py-3 px-3 font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap">
                        <div>
                          {job.extraction_engine === 'gemini_hybrid'
                            ? 'Gemini Hybrid'
                            : job.extraction_engine === 'html_fallback'
                              ? 'Multi-Format Parser'
                              : 'Pending'}
                        </div>
                        <div className="text-slate-500">
                          HTTP {job.http_status ?? '—'}
                          {job.etag ? ' · ETag' : ''}
                          {job.retry_count > 0 ? ` · retry ${job.retry_count}/${job.max_retries}` : ''}
                        </div>
                      </td>

                      <td className="py-3 px-3 font-mono text-[11px]">
                        {recordIds.length > 0 ? (
                          <div className="space-y-1">
                            <div className="text-emerald-400 tabular-nums">
                              {recordIds.length} valid
                              {(job.quarantined_count ?? 0) > 0 && (
                                <span className="text-amber-400 ml-1.5">
                                  · {job.quarantined_count} quarantined
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-x-2 gap-y-0.5 max-w-[230px]">
                              {recordIds.slice(0, 4).map((rid) => (
                                <button
                                  key={rid}
                                  type="button"
                                  onClick={() => onJumpToRecord(rid)}
                                  className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2 truncate max-w-[140px]"
                                  title={rid}
                                >
                                  {rid}
                                </button>
                              ))}
                              {recordIds.length > 4 && (
                                <span className="text-slate-500">+{recordIds.length - 4} more</span>
                              )}
                            </div>
                          </div>
                        ) : (job.quarantined_count ?? 0) > 0 ? (
                          <span className="text-amber-400 tabular-nums">
                            {job.quarantined_count} quarantined
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleCrawlTree(job.job_id)}
                            className={`px-2 py-1 text-[11px] font-mono rounded border ${
                              isTreeOpen
                                ? 'border-cyan-400 text-cyan-300 bg-cyan-950/30'
                                : 'border-[#1E293B] text-slate-300 bg-[#0B0E17] hover:border-cyan-500/50'
                            }`}
                          >
                            {isTreeOpen ? 'Hide Tree' : 'Crawl Tree'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRunJob(job.job_id)}
                            disabled={busyAction === job.job_id || job.status === 'running'}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded hover:border-cyan-500/50 disabled:opacity-40"
                          >
                            <Play className="w-3 h-3" />
                            {job.status === 'running' ? 'Active' : busyAction === job.job_id ? 'Running...' : 'Run'}
                          </button>
                          {job.status !== 'running' && (
                            <button
                              type="button"
                              onClick={() => handleDeleteJob(job.job_id)}
                              disabled={busyAction === `del-${job.job_id}`}
                              aria-label={`Remove job ${job.job_id}`}
                              className="p-1.5 text-slate-400 hover:text-rose-300 bg-[#0B0E17] border border-[#1E293B] rounded hover:border-rose-800/60"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isTreeOpen && (
                      <tr className="bg-[#0B0E17]/80">
                        <td colSpan={6} className="px-5 py-3">
                          <div className="text-[11px] font-mono text-slate-400 mb-2">
                            PERSISTENT RECURSIVE CRAWL TREE ({treePages.length} logged page/document hops)
                          </div>
                          {loadingJobTreeId === job.job_id ? (
                            <div className="text-xs font-mono text-slate-500 py-2">Loading crawl hops...</div>
                          ) : treePages.length === 0 ? (
                            <div className="text-xs font-mono text-slate-500 py-2">
                              No crawled pages logged yet for this job.
                            </div>
                          ) : (
                            <div className="space-y-1.5 max-h-60 overflow-y-auto">
                              {treePages.map((pg) => (
                                <div
                                  key={pg.page_id}
                                  style={{ paddingLeft: `${Math.min(pg.depth, 3) * 16}px` }}
                                  className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono border-l border-[#1E293B] pl-3 py-1"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="text-cyan-400 mr-2">D{pg.depth}</span>
                                    <span className="text-slate-300 uppercase mr-2">[{pg.document_type}]</span>
                                    <span className="text-slate-200 break-all">{pg.url}</span>
                                    {pg.title && (
                                      <span className="text-slate-500 ml-2">— {pg.title}</span>
                                    )}
                                  </div>
                                  <div className="text-slate-400 shrink-0 tabular-nums">
                                    HTTP {pg.http_status ?? '—'} · {pg.status} · {pg.records_extracted} rec
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3b. Strict OEM Registry Allowlist (Admin-Editable) */}
      <OemRegistryPanel
        userRole={userRole}
        isSignedIn={isSignedIn}
        onRequestSignIn={onRequestSignIn}
        onRegistryUpdated={() => {
          void onRefreshAll();
        }}
      />

      {/* 4. Domain Rate Limits & Compliance Table */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#1E293B]">
          <h3 className="text-sm font-semibold text-slate-100">
            Per-Domain Rate Limits &amp; Robots.txt Telemetry
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Domain & Source</th>
                <th className="py-2.5 px-3 font-medium">Robots Status</th>
                <th className="py-2.5 px-3 font-medium">Rate Limit (req/s)</th>
                <th className="py-2.5 px-3 font-medium">Crawl-Delay (s)</th>
                <th className="py-2.5 px-4 font-medium text-right">Update</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]">
              {domains.map((d) => {
                const draft = rpsDrafts[d.domain] ?? {
                  rps: String(d.requests_per_second),
                  delay: d.crawl_delay_sec !== null ? String(d.crawl_delay_sec) : '',
                };
                return (
                  <tr key={d.domain}>
                    <td className="py-3 px-4">
                      <div className="font-mono text-slate-200">{d.domain}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {d.name} · {d.license_note}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono whitespace-nowrap">
                      <span
                        className={
                          d.robots_status === 'allowed'
                            ? 'text-emerald-400'
                            : d.robots_status === 'disallowed'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        }
                      >
                        {d.robots_status}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <input
                        type="number"
                        step="0.05"
                        min="0.05"
                        max="5"
                        value={draft.rps}
                        onChange={(e) =>
                          setRpsDrafts((prev) => ({
                            ...prev,
                            [d.domain]: { ...draft, rps: e.target.value },
                          }))
                        }
                        className="w-20 px-2 py-1 font-mono tabular-nums bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100"
                      />
                    </td>
                    <td className="py-3 px-3">
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="60"
                        value={draft.delay}
                        placeholder="Auto"
                        onChange={(e) =>
                          setRpsDrafts((prev) => ({
                            ...prev,
                            [d.domain]: { ...draft, delay: e.target.value },
                          }))
                        }
                        className="w-20 px-2 py-1 font-mono tabular-nums bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100"
                      />
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleSaveDomainPolicy(d.domain, d.requests_per_second, d.crawl_delay_sec)}
                        disabled={busyAction === `domain-${d.domain}`}
                        className="px-3 py-1 text-xs font-medium text-cyan-300 border border-cyan-500/40 rounded hover:bg-cyan-500/10"
                      >
                        Save
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
