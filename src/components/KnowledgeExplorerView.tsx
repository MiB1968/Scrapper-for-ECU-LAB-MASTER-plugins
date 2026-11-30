import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  Mail,
  Paperclip,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { clearCachedAccessToken, googleSignIn } from '../firebase';
import { createDiagnosticReport, syncRecordToCloud, syncUserProfile } from '../services/firestoreSync';
import {
  createTechnicalSpecDraftWithAttachment,
  exportTroubleshootingGuideToGoogleDoc,
  formatRecordAsDiagnosticReportText,
  sendTechnicalSpecEmailWithAttachment,
} from '../services/workspaceApi';
import type { AutomotiveRecord, RecordType, SourceTier, UserRole } from '../types/automotive';
import { classifyAutomotiveRecord, type TrustClassificationTier } from '../utils/contentClassifier';
import type { UnitDisplaySystem } from '../utils/unitNormalizer';
import { CsvDatabaseExplorer } from './CsvDatabaseExplorer';
import { D3OscilloscopeOverlay } from './D3OscilloscopeOverlay';
import { ConvertedValueDisplay, UnitConverter } from './UnitConverter';

interface KnowledgeExplorerViewProps {
  records: AutomotiveRecord[];
  selectedRecordId: string | null;
  onSelectRecord: (id: string) => void;
  loading: boolean;
  user: User | null;
  userRole?: UserRole | null;
  accessToken: string | null;
  onAuthChange: (user: User | null, token: string | null) => void;
}

const RECORD_TYPE_LABELS: Record<RecordType | 'all', string> = {
  all: 'All Records',
  vehicle_identification: 'Vehicles',
  ecu_pinout: 'ECU Pinouts',
  sensor_specification: 'Sensors',
  oscilloscope_waveform: 'Waveforms',
  component_specification: 'Components',
  dtc_record: 'DTCs',
  diagnostic_procedure: 'Procedures',
};

const TIER_LABELS: Record<SourceTier, string> = {
  oem_verified: 'OEM Verified',
  aftermarket_reference: 'Aftermarket Reference',
  generic_guidance: 'Generic Guidance',
  ai_interpretation: 'AI Interpretation',
};

export const KnowledgeExplorerView: React.FC<KnowledgeExplorerViewProps> = ({
  records,
  selectedRecordId,
  onSelectRecord,
  loading,
  user,
  userRole = null,
  accessToken,
  onAuthChange,
}) => {
  const [explorerMode, setExplorerMode] = useState<'records' | 'csv_database'>('records');
  const [showFieldProvenance, setShowFieldProvenance] = useState(false);
  const [typeFilter, setTypeFilter] = useState<RecordType | 'all'>('all');
  const [tierFilter, setTierFilter] = useState<SourceTier | 'all'>('all');
  const [trustFilter, setTrustFilter] = useState<'all' | TrustClassificationTier>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showRawJson, setShowRawJson] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [unitSystem, setUnitSystem] = useState<UnitDisplaySystem>('dual');
  const [showLinkedScope, setShowLinkedScope] = useState(false);
  const [showEvidenceDetail, setShowEvidenceDetail] = useState(true);

  // Direct Workspace Modal & Action State
  const [workspaceNotice, setWorkspaceNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
    docUrl?: string;
  } | null>(null);
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [copiedDocUrl, setCopiedDocUrl] = useState(false);

  // Email Spec (.json Attachment) Modal State
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [emailConfirmMode, setEmailConfirmMode] = useState<'send' | 'draft' | null>(null);

  // Export Formatted Google Doc Modal State
  const [docsModalOpen, setDocsModalOpen] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docNotes, setDocNotes] = useState('');
  const [docsConfirmReady, setDocsConfirmReady] = useState(false);

  const classificationsById = useMemo(() => {
    const map: Record<string, ReturnType<typeof classifyAutomotiveRecord>> = {};
    for (const rec of records) {
      map[rec.record_id] = classifyAutomotiveRecord(rec);
    }
    return map;
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((rec) => {
      if (typeFilter !== 'all' && rec.record_type !== typeFilter) return false;
      if (tierFilter !== 'all' && rec.source.source_tier !== tierFilter) return false;
      if (trustFilter !== 'all' && classificationsById[rec.record_id]?.tier !== trustFilter) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        rec.record_id,
        rec.component.name ?? '',
        rec.component.component_type ?? '',
        rec.vehicle.manufacturer ?? '',
        rec.vehicle.model ?? '',
        rec.vehicle.engine_code ?? '',
        rec.dtc_details?.obd2_code ?? '',
        rec.related_dtcs.join(' '),
        rec.ai_ingestion.search_keywords.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [records, typeFilter, tierFilter, trustFilter, classificationsById, searchQuery]);

  const activeRecord = useMemo(() => {
    if (selectedRecordId) {
      const exact = records.find((r) => r.record_id === selectedRecordId);
      if (exact) return exact;
    }
    return filteredRecords[0] ?? records[0] ?? null;
  }, [records, filteredRecords, selectedRecordId]);

  const activeClassification = useMemo(
    () => (activeRecord ? classificationsById[activeRecord.record_id] ?? classifyAutomotiveRecord(activeRecord) : null),
    [activeRecord, classificationsById]
  );

  const activeJsonByteSize = useMemo(() => {
    if (!activeRecord) return 0;
    return new TextEncoder().encode(JSON.stringify(activeRecord, null, 2)).length;
  }, [activeRecord]);

  // Match a reference oscilloscope waveform record from the JSON knowledge base for non-waveform records
  const matchedReferenceWaveform = useMemo(() => {
    if (!activeRecord || activeRecord.waveform_profile) return null;
    const waveformRecords = records.filter((r) => Boolean(r.waveform_profile));
    if (waveformRecords.length === 0) return null;

    // 1. Direct linked record ID
    for (const relId of activeRecord.ai_ingestion.related_record_ids) {
      const direct = waveformRecords.find((w) => w.record_id === relId);
      if (direct) return direct;
    }

    // 2. Match by component type / engine code / keyword overlap
    const needle = `${activeRecord.component.component_type ?? ''} ${activeRecord.component.name ?? ''} ${activeRecord.technical_specifications.waveform_type ?? ''}`.toLowerCase();
    const scored = waveformRecords
      .map((w) => {
        let score = 0;
        const hay = `${w.component.name ?? ''} ${w.component.component_type ?? ''} ${w.waveform_profile?.signal_type ?? ''}`.toLowerCase();
        if (activeRecord.vehicle.engine_code && w.vehicle.engine_code === activeRecord.vehicle.engine_code) score += 4;
        if (activeRecord.component.component_type && hay.includes(activeRecord.component.component_type.toLowerCase())) score += 5;
        for (const kw of ['ckp', 'cmp', 'maf', 'map', 'o2', 'oxygen', 'injector', 'ignition', 'can', 'lin', 'alternator', 'pwm']) {
          if (needle.includes(kw) && hay.includes(kw)) score += 3;
        }
        return { w, score };
      })
      .sort((a, b) => b.score - a.score);

    return scored[0]?.score ? scored[0].w : waveformRecords[0];
  }, [activeRecord, records]);

  const handleCopyJson = async (rec: AutomotiveRecord) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(rec, null, 2));
      setCopiedId(rec.record_id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard API restricted in some iframes
    }
  };

  const formatVehicle = (rec: AutomotiveRecord) => {
    const parts = [
      rec.vehicle.manufacturer,
      rec.vehicle.model,
      rec.vehicle.engine_code,
      rec.vehicle.year_start && rec.vehicle.year_end
        ? `${rec.vehicle.year_start}–${rec.vehicle.year_end}`
        : rec.vehicle.year_start,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : 'Universal / Generic Platform';
  };

  const handleInlineGoogleConnect = async () => {
    setIsConnectingGoogle(true);
    setWorkspaceNotice(null);
    try {
      const res = await googleSignIn();
      onAuthChange(res.user, res.accessToken);
      await syncUserProfile(res.user);
      if (!emailTo && res.user.email) {
        setEmailTo(res.user.email);
      }
    } catch (err) {
      setWorkspaceNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Google Workspace sign-in was cancelled or failed.',
      });
    } finally {
      setIsConnectingGoogle(false);
    }
  };

  const handleOpenEmailModal = (rec: AutomotiveRecord) => {
    const veh = [rec.vehicle.manufacturer, rec.vehicle.model, rec.vehicle.engine_code]
      .filter(Boolean)
      .join(' ');
    setEmailTo((prev) => prev || user?.email || '');
    setEmailSubject(
      `Technical Spec: ${veh || 'Automotive'} — ${rec.component.name || rec.record_id}`
    );
    setEmailBody(formatRecordAsDiagnosticReportText(rec));
    setEmailConfirmMode(null);
    setEmailModalOpen(true);
  };

  const handleOpenDocsModal = (rec: AutomotiveRecord) => {
    const veh = [rec.vehicle.manufacturer, rec.vehicle.model, rec.vehicle.engine_code]
      .filter(Boolean)
      .join(' ');
    const prefix =
      rec.record_type === 'diagnostic_procedure' ? 'Troubleshooting Guide' : 'Technical Guide';
    setDocTitle(`${prefix} — ${veh || 'Vehicle'} ${rec.component.name || rec.record_id}`);
    setDocNotes('');
    setDocsConfirmReady(false);
    setDocsModalOpen(true);
  };

  const handleExecuteEmailDispatch = async (mode: 'send' | 'draft') => {
    if (!activeRecord || !accessToken) return;
    setWorkspaceBusy(true);
    setWorkspaceNotice(null);
    try {
      const result =
        mode === 'draft'
          ? await createTechnicalSpecDraftWithAttachment(accessToken, {
              to: emailTo.trim(),
              subject: emailSubject.trim(),
              body: emailBody,
              record: activeRecord,
            })
          : await sendTechnicalSpecEmailWithAttachment(accessToken, {
              to: emailTo.trim(),
              subject: emailSubject.trim(),
              body: emailBody,
              record: activeRecord,
            });

      if (user) {
        try {
          await createDiagnosticReport(user.uid, {
            title: emailSubject.trim(),
            vehicleSummary: formatVehicle(activeRecord),
            recordId: activeRecord.record_id,
            channel: 'gmail',
            externalId: result.id,
            externalUrl: '',
            recipientEmail: emailTo.trim(),
            notes: `${mode === 'draft' ? 'Saved Gmail Draft' : 'Sent via Gmail'} with attachment ${result.attachmentFileName}`,
            status: mode === 'draft' ? 'draft' : 'sent',
          });
        } catch {
          // Non-fatal if Firestore audit log fails after Gmail succeeds
        }
      }

      setEmailModalOpen(false);
      setEmailConfirmMode(null);
      setWorkspaceNotice({
        kind: 'success',
        text:
          mode === 'draft'
            ? `Saved Gmail draft with attached ${result.attachmentFileName} for ${emailTo.trim()}.`
            : `Sent technical spec email with attached ${result.attachmentFileName} to ${emailTo.trim()}.`,
      });
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401) {
        clearCachedAccessToken();
        onAuthChange(user, null);
        setWorkspaceNotice({
          kind: 'error',
          text: 'Your Google Workspace session expired. Click "Sign in with Google" to reconnect.',
        });
      } else {
        setWorkspaceNotice({
          kind: 'error',
          text: e.message || 'Failed to dispatch Gmail technical spec.',
        });
      }
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const handleExecuteDocsExport = async () => {
    if (!activeRecord || !accessToken) return;
    setWorkspaceBusy(true);
    setWorkspaceNotice(null);
    try {
      const created = await exportTroubleshootingGuideToGoogleDoc(accessToken, activeRecord, {
        customTitle: docTitle,
        technicianNotes: docNotes,
        classification: activeClassification ?? undefined,
      });

      if (user) {
        try {
          await syncRecordToCloud(user.uid, activeRecord, { docsDocumentId: created.documentId });
          await createDiagnosticReport(user.uid, {
            title: created.title,
            vehicleSummary: formatVehicle(activeRecord),
            recordId: activeRecord.record_id,
            channel: 'google_docs',
            externalId: created.documentId,
            externalUrl: created.url,
            notes: docNotes.trim() || `Formatted guide (${created.classification.tier})`,
            status: 'published',
          });
        } catch {
          // Non-fatal if Firestore sync fails (e.g., archived cloud record)
        }
      }

      setDocsModalOpen(false);
      setDocsConfirmReady(false);
      setWorkspaceNotice({
        kind: 'success',
        text: `Exported formatted troubleshooting guide "${created.title}" to Google Docs.`,
        docUrl: created.url,
      });
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401) {
        clearCachedAccessToken();
        onAuthChange(user, null);
        setWorkspaceNotice({
          kind: 'error',
          text: 'Your Google Workspace session expired. Click "Sign in with Google" to reconnect.',
        });
      } else {
        setWorkspaceNotice({
          kind: 'error',
          text: e.message || 'Failed to export Google Doc troubleshooting guide.',
        });
      }
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const handleCopyDocUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedDocUrl(true);
      setTimeout(() => setCopiedDocUrl(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-mode Toggle: Technical Record Inspector vs Organized CSV Database */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1E293B] bg-[#111827] rounded-lg px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setExplorerMode('records')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              explorerMode === 'records'
                ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-100 border border-transparent'
            }`}
          >
            Technical Record Inspector ({records.length})
          </button>
          <button
            type="button"
            onClick={() => setExplorerMode('csv_database')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              explorerMode === 'csv_database'
                ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-100 border border-transparent'
            }`}
          >
            Organized CSV Database (Brand / Model / Year)
          </button>
        </div>
        <span className="text-[11px] font-mono text-slate-500">
          Zero-Fabrication · Field-Level Provenance Enabled
        </span>
      </div>

      {explorerMode === 'csv_database' ? (
        <CsvDatabaseExplorer userRole={userRole} />
      ) : (
        <>
      {/* Filter & Search Toolbar */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-xl">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by engine code (2ZR-FE, R18Z1), sensor (CKP, MAF), DTC (P0335), or pin..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="trust-filter" className="text-xs text-slate-400">
              Trust Rating
            </label>
            <select
              id="trust-filter"
              value={trustFilter}
              onChange={(e) => setTrustFilter(e.target.value as 'all' | TrustClassificationTier)}
              className="bg-[#0B0E17] border border-[#1E293B] rounded-md px-2.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="all">All Ratings</option>
              <option value="OEM Verified">OEM Verified</option>
              <option value="Unverified">Unverified</option>
              <option value="Low Rating">Low Rating</option>
            </select>

            <label htmlFor="tier-filter" className="text-xs text-slate-400 ml-1">
              Provenance
            </label>
            <select
              id="tier-filter"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as SourceTier | 'all')}
              className="bg-[#0B0E17] border border-[#1E293B] rounded-md px-2.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="all">All Source Tiers</option>
              <option value="oem_verified">OEM Verified Only</option>
              <option value="aftermarket_reference">Aftermarket Reference</option>
              <option value="generic_guidance">Generic Guidance</option>
            </select>
          </div>
        </div>

        {/* Interactive Segmented Domain Filter Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {(Object.keys(RECORD_TYPE_LABELS) as Array<RecordType | 'all'>).map((key) => {
            const count =
              key === 'all' ? records.length : records.filter((r) => r.record_type === key).length;
            const active = typeFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTypeFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-[#151D2E] border border-transparent'
                }`}
              >
                {RECORD_TYPE_LABELS[key]}{' '}
                <span className="font-mono tabular-nums opacity-75">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Asymmetric Split Console */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Catalog List */}
        <div className="lg:col-span-4 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Technical Records</h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {filteredRecords.length} shown
            </span>
          </div>

          {loading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-16 bg-[#151D2E] rounded animate-pulse" />
              ))}
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <p className="text-sm text-slate-300">No matching technical records.</p>
              <p className="text-xs text-slate-500">
                Adjust filters or queue a public documentation URL in Scraper Queue.
              </p>
              <button
                type="button"
                onClick={() => {
                  setTypeFilter('all');
                  setTierFilter('all');
                  setTrustFilter('all');
                  setSearchQuery('');
                }}
                className="mt-2 px-3 py-1.5 text-xs font-medium text-cyan-300 border border-cyan-500/40 rounded-md hover:bg-cyan-500/10"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#1E293B] max-h-[760px] overflow-y-auto">
              {filteredRecords.map((rec) => {
                const isSelected = activeRecord?.record_id === rec.record_id;
                const statusColor =
                  rec.data_quality.verification_status === 'verified'
                    ? 'text-emerald-400'
                    : rec.data_quality.verification_status === 'conflict_flagged'
                      ? 'text-amber-400'
                      : 'text-slate-400';

                return (
                  <button
                    key={rec.record_id}
                    type="button"
                    onClick={() => onSelectRecord(rec.record_id)}
                    className={`w-full text-left px-4 py-3 transition-colors block ${
                      isSelected ? 'bg-[#151D2E]' : 'hover:bg-[#131B2B]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-sm font-medium leading-snug ${
                          isSelected ? 'text-cyan-300' : 'text-slate-100'
                        }`}
                      >
                        {rec.dtc_details
                          ? `${rec.dtc_details.obd2_code} — ${rec.component.name ?? rec.dtc_details.description}`
                          : rec.component.name ?? rec.record_id}
                      </span>
                    </div>

                    <div className="mt-1 text-xs text-slate-400 truncate">
                      {formatVehicle(rec)}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                      {(() => {
                        const cls = classificationsById[rec.record_id];
                        const clsColor =
                          cls?.tier === 'OEM Verified'
                            ? 'text-emerald-400'
                            : cls?.tier === 'Unverified'
                              ? 'text-amber-300'
                              : 'text-rose-400';
                        return (
                          <span className={clsColor}>
                            {cls?.tier === 'OEM Verified'
                              ? '● OEM Verified'
                              : cls?.tier === 'Unverified'
                                ? '○ Unverified'
                                : '▲ Low Rating'}
                          </span>
                        );
                      })()}
                      <span aria-hidden="true">·</span>
                      <span className={statusColor}>{TIER_LABELS[rec.source.source_tier]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{RECORD_TYPE_LABELS[rec.record_type]}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right High-Precision Technical Inspector */}
        <div className="lg:col-span-8 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          {!activeRecord ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Select a technical record from the left catalog to inspect its electrical specifications and source provenance.
            </div>
          ) : (
            <div className="divide-y divide-[#1E293B]">
              {/* Record Header */}
              <div className="p-5 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-400">
                      <span className="text-cyan-400">{activeRecord.record_id}</span>
                      <span aria-hidden="true">·</span>
                      <span>{RECORD_TYPE_LABELS[activeRecord.record_type]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{TIER_LABELS[activeRecord.source.source_tier]}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          activeRecord.data_quality.verification_status === 'verified'
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }
                      >
                        {activeRecord.data_quality.verification_status.toUpperCase()}
                      </span>
                    </div>
                    <h2 className="text-xl font-semibold text-slate-100">
                      {activeRecord.dtc_details
                        ? `${activeRecord.dtc_details.obd2_code}: ${activeRecord.component.name ?? activeRecord.dtc_details.description}`
                        : activeRecord.component.name ?? activeRecord.record_id}
                    </h2>
                    <p className="text-sm text-slate-400">{formatVehicle(activeRecord)}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleOpenDocsModal(activeRecord)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5" /> Export to Docs
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEmailModal(activeRecord)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-300 border border-cyan-500/40 bg-[#0B0E17] hover:bg-cyan-500/10 rounded-md transition-colors whitespace-nowrap"
                    >
                      <Mail className="w-3.5 h-3.5" /> Email Spec
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRawJson((v) => !v)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 border border-[#1E293B] bg-[#0B0E17] rounded-md hover:border-slate-600 transition-colors whitespace-nowrap"
                    >
                      {showRawJson ? 'Formatted View' : 'Inspect JSON'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyJson(activeRecord)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 border border-[#1E293B] bg-[#0B0E17] rounded-md hover:border-cyan-500/50 transition-colors whitespace-nowrap"
                    >
                      {copiedId === activeRecord.record_id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copy JSON
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Inline Workspace Dispatch Notice (Docs Link / Email Sent / Errors) */}
                {workspaceNotice && (
                  <div
                    className={`mt-3 text-xs px-3.5 py-2.5 rounded-md border flex flex-wrap items-center justify-between gap-2 ${
                      workspaceNotice.kind === 'success'
                        ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                        : 'bg-rose-950/30 border-rose-800/60 text-rose-200'
                    }`}
                  >
                    <span>{workspaceNotice.text}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {workspaceNotice.docUrl && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCopyDocUrl(workspaceNotice.docUrl!)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-100 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded whitespace-nowrap"
                          >
                            {copiedDocUrl ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" /> Copy Link
                              </>
                            )}
                          </button>
                          <a
                            href={workspaceNotice.docUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 font-medium whitespace-nowrap"
                          >
                            Open in Google Docs <ExternalLink className="w-3 h-3" />
                          </a>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label="Dismiss notice"
                        onClick={() => setWorkspaceNotice(null)}
                        className="text-slate-400 hover:text-slate-200"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Content Trust Classification & Supporting Evidence Bar */}
                {activeClassification && (
                  <div className="mt-3 bg-[#0B0E17] border border-[#1E293B] rounded-md px-3.5 py-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                        <ShieldCheck className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span
                          className={
                            activeClassification.tier === 'OEM Verified'
                              ? 'text-emerald-400 font-semibold'
                              : activeClassification.tier === 'Unverified'
                                ? 'text-amber-300 font-semibold'
                                : 'text-rose-400 font-semibold'
                          }
                        >
                          {activeClassification.tier}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-300">Score {activeClassification.score}/100</span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400 truncate max-w-[340px]" title={activeClassification.folderPath.fullPath}>
                          Drive Path: {activeClassification.folderPath.brand} / {activeClassification.folderPath.model} / {activeClassification.folderPath.yearModel}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowEvidenceDetail((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-cyan-300 whitespace-nowrap"
                      >
                        {showEvidenceDetail ? (
                          <>
                            Hide Evidence <ChevronUp className="w-3 h-3" />
                          </>
                        ) : (
                          <>
                            Supporting Evidence ({activeClassification.supportingEvidence.length}){' '}
                            <ChevronDown className="w-3 h-3" />
                          </>
                        )}
                      </button>
                    </div>

                    {showEvidenceDetail && (
                      <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-slate-400">
                        {activeClassification.supportingEvidence.map((ev, i) => (
                          <li key={i}>{ev}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {showRawJson ? (
                <div className="p-5 bg-[#070A12]">
                  <pre className="text-xs font-mono text-slate-300 overflow-x-auto max-h-[640px] leading-relaxed">
                    {JSON.stringify(activeRecord, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="p-5 space-y-6">
                  {/* D3.js Oscilloscope Reference Waveform & Capture Screenshot Overlay */}
                  {activeRecord.waveform_profile ? (
                    <D3OscilloscopeOverlay
                      profile={activeRecord.waveform_profile}
                      title={activeRecord.component.name ?? 'Oscilloscope Reference Waveform'}
                      recordId={activeRecord.record_id}
                      vehicleLabel={formatVehicle(activeRecord)}
                    />
                  ) : matchedReferenceWaveform?.waveform_profile ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border border-[#1E293B] bg-[#0B0E17] rounded-md text-xs">
                        <div className="flex flex-wrap items-center gap-2 text-slate-300">
                          <Activity className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          <span>
                            Matched JSON Reference Waveform:{' '}
                            <span className="font-mono text-cyan-300">
                              {matchedReferenceWaveform.record_id}
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowLinkedScope((v) => !v)}
                          className="px-2.5 py-1 text-xs font-medium text-cyan-300 bg-cyan-500/10 border border-cyan-500/40 rounded hover:bg-cyan-500/20 whitespace-nowrap"
                        >
                          {showLinkedScope
                            ? 'Hide Scope Overlay'
                            : 'Open D3 Scope Capture Overlay'}
                        </button>
                      </div>
                      {showLinkedScope && (
                        <D3OscilloscopeOverlay
                          profile={matchedReferenceWaveform.waveform_profile}
                          title={matchedReferenceWaveform.component.name ?? 'Reference Waveform Overlay'}
                          recordId={matchedReferenceWaveform.record_id}
                          vehicleLabel={formatVehicle(matchedReferenceWaveform)}
                        />
                      )}
                    </div>
                  ) : null}

                  {/* Technical Specifications Grid powered by UnitConverter */}
                  <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-slate-200">
                      Electrical Specifications & Automatic Unit Conversion
                    </h3>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3 border border-[#1E293B] bg-[#0B0E17] rounded-md p-4 text-xs">
                      {[
                        ['Operating Voltage', activeRecord.technical_specifications.operating_voltage],
                        ['Reference Voltage', activeRecord.technical_specifications.reference_voltage],
                        ['Resistance', activeRecord.technical_specifications.resistance],
                        ['Signal Voltage', activeRecord.technical_specifications.signal_voltage],
                        ['Frequency', activeRecord.technical_specifications.frequency],
                        ['Duty Cycle', activeRecord.technical_specifications.duty_cycle],
                        ['Waveform Type', activeRecord.technical_specifications.waveform_type],
                        ['Current Draw', activeRecord.technical_specifications.current_consumption ?? null],
                        ['Ground Drop Limit', activeRecord.technical_specifications.ground_voltage_drop_limit ?? null],
                        [
                          'Fuse / Driver Rating',
                          activeRecord.technical_specifications.fuse_rating ??
                            activeRecord.technical_specifications.ecu_driver_max_current ??
                            null,
                        ],
                      ]
                        .filter(([, val], idx) => idx < 6 || val !== null)
                        .map(([label, value]) => (
                          <div key={String(label)} className="flex flex-col gap-0.5">
                            <span className="text-slate-500">{label}</span>
                            <ConvertedValueDisplay
                              rawValue={typeof value === 'string' ? value : null}
                              unitSystem={unitSystem}
                            />
                          </div>
                        ))}
                    </div>

                    {activeRecord.technical_specifications.measurement_conditions && (
                      <div className="text-xs text-slate-400 space-y-0.5">
                        <span className="text-slate-300 font-medium">Measurement Conditions: </span>
                        <ConvertedValueDisplay
                          rawValue={activeRecord.technical_specifications.measurement_conditions}
                          unitSystem={unitSystem}
                        />
                      </div>
                    )}

                    {/* Dedicated UnitConverter Utility Component */}
                    <UnitConverter
                      unitSystem={unitSystem}
                      onUnitSystemChange={setUnitSystem}
                      normalizedUnits={activeRecord.technical_specifications.normalized_units}
                    />
                  </section>

                  {/* DTC Details Section */}
                  {activeRecord.dtc_details && (
                    <section className="space-y-3">
                      <h3 className="text-sm font-semibold text-slate-200">
                        DTC {activeRecord.dtc_details.obd2_code} Analysis
                      </h3>
                      <p className="text-sm text-slate-300">{activeRecord.dtc_details.description}</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-3.5 space-y-2">
                          <h4 className="text-xs font-semibold text-slate-300">Possible Causes</h4>
                          <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4">
                            {activeRecord.dtc_details.possible_causes.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                        <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-3.5 space-y-2">
                          <h4 className="text-xs font-semibold text-slate-300">
                            Required Tools & Repair Verification
                          </h4>
                          <p className="text-xs text-slate-400">
                            <span className="text-slate-300">Tools: </span>
                            {activeRecord.dtc_details.required_tools.join(' · ')}
                          </p>
                          <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4 pt-1">
                            {activeRecord.dtc_details.repair_verification_procedure.map((step, i) => (
                              <li key={i}>{step}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </section>
                  )}

                  {/* Procedure Safety & Criteria */}
                  {activeRecord.procedure_metadata && (
                    <section className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-4 space-y-2 text-xs">
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-300">
                        <span>
                          <strong className="text-slate-200">Method:</strong>{' '}
                          {activeRecord.procedure_metadata.test_method.replace(/_/g, ' ')}
                        </span>
                        <span>
                          <strong className="text-slate-200">Instruments:</strong>{' '}
                          {activeRecord.procedure_metadata.required_instruments.join(', ')}
                        </span>
                      </div>
                      <div className="text-emerald-400">
                        Pass Criteria: {activeRecord.procedure_metadata.pass_criteria}
                      </div>
                      <div className="text-amber-400">
                        Fail Criteria: {activeRecord.procedure_metadata.fail_criteria}
                      </div>
                      {activeRecord.procedure_metadata.safety_precautions.length > 0 && (
                        <div className="pt-1 text-slate-400">
                          <span className="text-rose-400 font-medium">Safety Precautions: </span>
                          {activeRecord.procedure_metadata.safety_precautions.join(' ')}
                        </div>
                      )}
                    </section>
                  )}

                  {/* Pin Configuration Table */}
                  {activeRecord.pin_configuration.length > 0 && (
                    <section className="space-y-2.5">
                      <h3 className="text-sm font-semibold text-slate-200">
                        Connector Pinout & Terminal Voltages ({activeRecord.pin_configuration.length} pins)
                      </h3>
                      <div className="border border-[#1E293B] rounded-md overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                            <tr>
                              <th className="py-2.5 px-3 font-medium">Pin</th>
                              <th className="py-2.5 px-3 font-medium">Terminal</th>
                              <th className="py-2.5 px-3 font-medium">Wire</th>
                              <th className="py-2.5 px-3 font-medium">Function</th>
                              <th className="py-2.5 px-3 font-medium">Expected Reading</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                            {activeRecord.pin_configuration.map((pin, idx) => (
                              <tr key={idx} className="hover:bg-[#151D2E]/60">
                                <td className="py-2 px-3 text-cyan-300 whitespace-nowrap">
                                  {pin.connector_id ? `${pin.connector_id}-` : ''}
                                  {pin.pin_number ?? pin.pin ?? '—'}
                                </td>
                                <td className="py-2 px-3 text-slate-200 whitespace-nowrap">
                                  {pin.terminal_id ?? pin.terminal ?? '—'}
                                </td>
                                <td className="py-2 px-3 text-slate-400 font-sans whitespace-nowrap">
                                  {pin.wire_color ?? '—'}
                                  {pin.wire_gauge ? ` (${pin.wire_gauge})` : ''}
                                </td>
                                <td className="py-2 px-3 text-slate-300 font-sans">{pin.function}</td>
                                <td className="py-2 px-3 text-slate-200 whitespace-nowrap">
                                  {pin.expected_voltage_koeo ?? pin.expected_voltage ?? '—'}
                                  {pin.expected_voltage_idle ? ` / Idle: ${pin.expected_voltage_idle}` : ''}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* Step-by-Step Diagnostic Procedure & Expected Measurements */}
                  {activeRecord.diagnostic_procedure.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-200">
                        Verified Testing Procedure
                      </h3>
                      <ol className="space-y-1.5 text-xs text-slate-300 list-decimal pl-5 leading-relaxed">
                        {activeRecord.diagnostic_procedure.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>
                    </section>
                  )}

                  {activeRecord.expected_measurements.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-200">
                        Expected Measurements (Original & Normalized)
                      </h3>
                      <div className="border border-[#1E293B] rounded-md overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                            <tr>
                              <th className="py-2 px-3 font-medium">Condition</th>
                              <th className="py-2 px-3 font-medium">Parameter</th>
                              <th className="py-2 px-3 font-medium text-right">Original Value</th>
                              <th className="py-2 px-3 font-medium text-right">Normalized Equivalent</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1E293B]">
                            {activeRecord.expected_measurements.map((m, idx) => {
                              const rawPhrase = `${m.expected_value} ${m.unit ?? ''}`.trim();
                              const combinedPhrase = `${rawPhrase} (${m.condition})`;
                              return (
                                <tr key={idx}>
                                  <td className="py-2 px-3 text-slate-400">{m.condition}</td>
                                  <td className="py-2 px-3 text-slate-200">{m.parameter}</td>
                                  <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-100 whitespace-nowrap">
                                    {rawPhrase}
                                  </td>
                                  <td className="py-2 px-3 text-right whitespace-nowrap">
                                    <ConvertedValueDisplay
                                      rawValue={combinedPhrase}
                                      unitSystem={unitSystem}
                                      compact
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* Waveform Abnormal Characteristics & Diagnostic Interpretation */}
                  {activeRecord.waveform_profile && (
                    <section className="space-y-2 text-xs">
                      <h3 className="text-sm font-semibold text-slate-200">
                        Waveform Interpretation (Normal vs. Abnormal)
                      </h3>
                      <p className="text-slate-300 leading-relaxed">
                        {activeRecord.waveform_profile.normal_waveform_description}
                      </p>
                      {activeRecord.waveform_profile.abnormal_waveform_characteristics.length > 0 && (
                        <ul className="space-y-1 text-amber-300/90 list-disc pl-5">
                          {activeRecord.waveform_profile.abnormal_waveform_characteristics.map((ab, i) => (
                            <li key={i}>{ab}</li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}

                  {/* Field-Level Provenance Traceability */}
                  {activeRecord.field_provenance && Object.keys(activeRecord.field_provenance).length > 0 && (() => {
                    const provenanceList = Object.values(activeRecord.field_provenance);
                    return (
                      <section className="border border-[#1E293B] bg-[#0B0E17]/60 rounded-md overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowFieldProvenance((prev) => !prev)}
                          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-slate-200 hover:bg-[#1E293B]/30"
                        >
                          <span>
                            Field-Level Provenance ({provenanceList.length} traced fields)
                          </span>
                          {showFieldProvenance ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                          )}
                        </button>
                        {showFieldProvenance && (
                          <div className="border-t border-[#1E293B] overflow-x-auto max-h-64">
                            <table className="w-full text-left text-[11px] font-mono">
                              <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                                <tr>
                                  <th className="py-2 px-3 font-medium">Field Path</th>
                                  <th className="py-2 px-3 font-medium">Value</th>
                                  <th className="py-2 px-3 font-medium">Method / Doc</th>
                                  <th className="py-2 px-3 font-medium">Source Excerpt</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#1E293B]">
                                {provenanceList.map((fp, idx) => (
                                  <tr key={`${fp.field_path}-${idx}`}>
                                    <td className="py-1.5 px-3 text-cyan-300 whitespace-nowrap">
                                      {fp.field_path}
                                    </td>
                                    <td className="py-1.5 px-3 text-slate-200 max-w-[180px] truncate">
                                      {fp.value_preview}
                                    </td>
                                    <td className="py-1.5 px-3 text-slate-400 whitespace-nowrap">
                                      {fp.extraction_method} ({fp.document_type})
                                    </td>
                                    <td
                                      className="py-1.5 px-3 text-slate-400 max-w-[260px] truncate"
                                      title={fp.raw_excerpt ?? ''}
                                    >
                                      {fp.raw_excerpt ?? '—'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </section>
                    );
                  })()}

                  {/* Source Provenance & Data Quality Footer */}
                  <section className="pt-4 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
                    <div className="space-y-1">
                      <div>
                        <span className="text-slate-300 font-medium">Source: </span>
                        {activeRecord.source.source_name ?? 'Unknown'}
                        {activeRecord.source.document_title
                          ? ` — ${activeRecord.source.document_title}`
                          : ''}
                      </div>
                      <div className="font-mono tabular-nums text-[11px] text-slate-500">
                        Confidence: {activeRecord.data_quality.confidence_score ?? 'null'} ·
                        Completeness: {activeRecord.data_quality.completeness ?? 'null'} · Extracted:{' '}
                        {activeRecord.source.extracted_at ?? 'null'}
                      </div>
                    </div>

                    {activeRecord.source.source_url &&
                      /^https?:\/\//i.test(activeRecord.source.source_url) && (
                        <a
                          href={activeRecord.source.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
                        >
                          Source Reference <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
        </>
      )}

      {/* DIRECT GMAIL TECHNICAL SPEC + JSON ATTACHMENT MODAL */}
      {emailModalOpen && activeRecord && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="ke-email-modal-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-xl w-full border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1E293B] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-cyan-400" />
                <h3 id="ke-email-modal-title" className="text-sm font-semibold text-slate-100">
                  Email Technical Specification via Gmail
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEmailModalOpen(false);
                  setEmailConfirmMode(null);
                }}
                className="text-slate-400 hover:text-slate-200"
                aria-label="Close email modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {!accessToken ? (
                <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-5 text-center space-y-3">
                  <p className="text-xs text-slate-300">
                    Connect your Google Workspace account to send this specification and its JSON attachment via Gmail.
                  </p>
                  <button
                    type="button"
                    disabled={isConnectingGoogle}
                    onClick={() => void handleInlineGoogleConnect()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md"
                  >
                    {isConnectingGoogle ? 'Connecting...' : 'Sign in with Google'}
                  </button>
                </div>
              ) : emailConfirmMode ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold text-slate-100">
                        {emailConfirmMode === 'draft'
                          ? 'Confirm Saving Gmail Draft with JSON Attachment?'
                          : 'Confirm Sending Email via Gmail with JSON Attachment?'}
                      </h4>
                      <p className="text-xs text-slate-400">
                        {emailConfirmMode === 'draft'
                          ? 'This will create a draft in your Gmail account containing the summary body and attached Draft 2020-12 JSON file.'
                          : `This will immediately send an email from ${user?.email ?? 'your Gmail account'} with the attached JSON specification.`}
                      </p>
                    </div>
                  </div>

                  <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-3 space-y-1 text-[11px] font-mono text-slate-300">
                    <div>To: {emailTo.trim()}</div>
                    <div>Subject: {emailSubject.trim()}</div>
                    <div>
                      Attachment: {activeRecord.record_id}.json ({(activeJsonByteSize / 1024).toFixed(1)} KB · application/json)
                    </div>
                    <div>Body Summary: {emailBody.trim().length} characters</div>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={workspaceBusy}
                      onClick={() => setEmailConfirmMode(null)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md"
                    >
                      Back to Edit
                    </button>
                    <button
                      type="button"
                      disabled={workspaceBusy}
                      onClick={() => void handleExecuteEmailDispatch(emailConfirmMode)}
                      className={`px-3.5 py-2 text-xs font-semibold rounded-md ${
                        emailConfirmMode === 'send'
                          ? 'text-slate-950 bg-amber-400 hover:bg-amber-300'
                          : 'text-slate-950 bg-cyan-400 hover:bg-cyan-300'
                      }`}
                    >
                      {workspaceBusy
                        ? 'Processing...'
                        : emailConfirmMode === 'draft'
                          ? 'Confirm Save Draft'
                          : 'Confirm Send Email'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Paperclip className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span className="font-mono text-cyan-300 truncate">
                        {activeRecord.record_id}.json
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap">
                      {(activeJsonByteSize / 1024).toFixed(1)} KB · Draft 2020-12 JSON
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    <div>
                      <label htmlFor="ke-email-to" className="block text-[11px] text-slate-400 mb-1">
                        Recipient Email
                      </label>
                      <input
                        id="ke-email-to"
                        type="email"
                        value={emailTo}
                        onChange={(e) => setEmailTo(e.target.value)}
                        placeholder="technician@workshop.com"
                        className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label htmlFor="ke-email-subject" className="block text-[11px] text-slate-400 mb-1">
                        Subject
                      </label>
                      <input
                        id="ke-email-subject"
                        type="text"
                        value={emailSubject}
                        onChange={(e) => setEmailSubject(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
                      />
                    </div>

                    <div>
                      <label htmlFor="ke-email-body" className="block text-[11px] text-slate-400 mb-1">
                        Technical Summary Body (Sent alongside .json attachment)
                      </label>
                      <textarea
                        id="ke-email-body"
                        rows={8}
                        value={emailBody}
                        onChange={(e) => setEmailBody(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono bg-[#070A12] border border-[#1E293B] rounded-md text-slate-200 focus:outline-none focus:border-cyan-500 leading-relaxed"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setEmailModalOpen(false)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!emailTo.trim() || !emailSubject.trim() || !emailBody.trim()}
                      onClick={() => setEmailConfirmMode('draft')}
                      className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 rounded-md"
                    >
                      Save as Gmail Draft
                    </button>
                    <button
                      type="button"
                      disabled={!emailTo.trim() || !emailSubject.trim() || !emailBody.trim()}
                      onClick={() => setEmailConfirmMode('send')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
                    >
                      <Send className="w-3.5 h-3.5" /> Review &amp; Send via Gmail
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* FORMATTED GOOGLE DOCS TROUBLESHOOTING GUIDE EXPORT MODAL */}
      {docsModalOpen && activeRecord && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="ke-docs-modal-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1E293B] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-cyan-400" />
                <h3 id="ke-docs-modal-title" className="text-sm font-semibold text-slate-100">
                  Export Formatted Troubleshooting Guide to Google Docs
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDocsModalOpen(false);
                  setDocsConfirmReady(false);
                }}
                className="text-slate-400 hover:text-slate-200"
                aria-label="Close Google Docs modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {!accessToken ? (
                <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-5 text-center space-y-3">
                  <p className="text-xs text-slate-300">
                    Connect your Google Workspace account to generate an editable, formatted troubleshooting guide in Google Docs.
                  </p>
                  <button
                    type="button"
                    disabled={isConnectingGoogle}
                    onClick={() => void handleInlineGoogleConnect()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md"
                  >
                    {isConnectingGoogle ? 'Connecting...' : 'Sign in with Google'}
                  </button>
                </div>
              ) : docsConfirmReady ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold text-slate-100">
                        Confirm Creating Formatted Google Doc?
                      </h4>
                      <p className="text-xs text-slate-400">
                        Creates a new formatted Google Doc in your Drive with styled headings, trust classification &amp; supporting evidence, safety criteria, pinouts, and native numbered diagnostic steps.
                      </p>
                    </div>
                  </div>
                  <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-3 space-y-1 text-[11px] font-mono text-slate-300">
                    <div>Title: {docTitle.trim()}</div>
                    <div>Record: {activeRecord.record_id} ({activeRecord.record_type})</div>
                    <div>
                      Classification: {activeClassification?.tier ?? 'Unverified'} ({activeClassification?.score ?? 0}/100)
                    </div>
                    <div>
                      Steps Included: {activeRecord.diagnostic_procedure.length} · Pinouts: {activeRecord.pin_configuration.length} · Measurements: {activeRecord.expected_measurements.length}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={workspaceBusy}
                      onClick={() => setDocsConfirmReady(false)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={workspaceBusy}
                      onClick={() => void handleExecuteDocsExport()}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md"
                    >
                      {workspaceBusy ? 'Generating Guide...' : 'Confirm Export to Google Docs'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor="ke-doc-title" className="block text-[11px] text-slate-400 mb-1">
                      Google Doc Title
                    </label>
                    <input
                      id="ke-doc-title"
                      type="text"
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="ke-doc-notes" className="block text-[11px] text-slate-400 mb-1">
                      Technician Bench Notes (Optional)
                    </label>
                    <textarea
                      id="ke-doc-notes"
                      rows={3}
                      value={docNotes}
                      onChange={(e) => setDocNotes(e.target.value)}
                      placeholder="Add shop measurements, connector observations, or troubleshooting remarks..."
                      className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                    />
                  </div>

                  <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-3 text-[11px] text-slate-400 space-y-1">
                    <div className="text-slate-200 font-medium">Formatted Guide Sections Included:</div>
                    <div>
                      Title &amp; Platform Header · Trust Classification &amp; Supporting Evidence · Vehicle &amp; ECU ID ·{' '}
                      {activeRecord.procedure_metadata ? 'Safety Precautions & Pass/Fail Criteria · ' : ''}
                      Numbered Troubleshooting Steps ({activeRecord.diagnostic_procedure.length}) · Electrical Specs · Pinouts ({activeRecord.pin_configuration.length}) · Expected Measurements ({activeRecord.expected_measurements.length}) · Source Attribution
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setDocsModalOpen(false)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!docTitle.trim()}
                      onClick={() => setDocsConfirmReady(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
                    >
                      <FileText className="w-3.5 h-3.5" /> Review &amp; Export to Docs
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
