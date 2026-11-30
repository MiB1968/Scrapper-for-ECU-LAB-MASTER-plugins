import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudUpload,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderTree,
  HardDrive,
  LogOut,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  authFetch,
  clearCachedAccessToken,
  firebaseProjectConfig,
  googleSignIn,
  logout,
} from '../firebase';
import {
  archiveCloudRecord,
  createDiagnosticReport,
  deleteCloudRecord,
  deleteDiagnosticReport,
  subscribeCloudRecords,
  subscribeDiagnosticReports,
  syncRecordToCloud,
  syncUserProfile,
  type CloudAutomotiveRecordDoc,
  type DiagnosticWorkspaceReportDoc,
} from '../services/firestoreSync';
import {
  appendToGoogleDoc,
  createGmailDraft,
  createTechnicalSpecDraftWithAttachment,
  downloadDriveJsonFile,
  DRIVE_DATABASE_ROOT_FOLDER,
  exportTroubleshootingGuideToGoogleDoc,
  formatRecordAsDiagnosticReportText,
  getGoogleDocContent,
  listDriveFiles,
  listGmailMessages,
  listGoogleDocs,
  sendGmailReport,
  sendTechnicalSpecEmailWithAttachment,
  syncRecordsToGoogleDriveDatabase,
  trashDriveFile,
  uploadJsonToDrive,
  type DriveDatabaseSyncResult,
  type DriveFileSummary,
  type DriveSyncProgress,
  type GmailMessageSummary,
  type GoogleDocDetail,
} from '../services/workspaceApi';
import type { AutomotiveRecord, UserRole } from '../types/automotive';
import {
  buildStructuredDatabaseTree,
  type TrustClassificationTier,
} from '../utils/contentClassifier';
import { RoleManagerPanel } from './RoleManagerPanel';

interface CloudWorkspaceViewProps {
  records: AutomotiveRecord[];
  user: User | null;
  userRole?: UserRole | null;
  accessToken: string | null;
  authReady: boolean;
  onAuthChange: (user: User | null, token: string | null) => void;
  onRefreshAll: () => Promise<void>;
  onJumpToRecord: (recordId: string) => void;
}

interface ConfirmDialogState {
  title: string;
  description: string;
  details: string[];
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}

const GoogleSignInButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}> = ({ onClick, disabled, label = 'Sign in with Google' }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className="inline-flex items-center gap-3 px-4 py-2 bg-white hover:bg-slate-100 disabled:opacity-60 text-[#1F1F1F] text-xs font-medium rounded-md border border-slate-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
  >
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="w-4 h-4 shrink-0 block"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
    <span>{label}</span>
  </button>
);

function formatTimestamp(ts?: { toDate?: () => Date } | null): string {
  if (!ts?.toDate) return 'Just now';
  try {
    return ts.toDate().toLocaleString();
  } catch {
    return '—';
  }
}

export const CloudWorkspaceView: React.FC<CloudWorkspaceViewProps> = ({
  records,
  user,
  userRole = null,
  accessToken,
  authReady,
  onAuthChange,
  onRefreshAll,
  onJumpToRecord,
}) => {
  const [section, setSection] = useState<'firestore' | 'docs' | 'drive' | 'gmail'>('firestore');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  // Selected local record for syncing / exporting / emailing
  const [selectedRecordId, setSelectedRecordId] = useState<string>('');
  const selectedRecord = useMemo(
    () => records.find((r) => r.record_id === selectedRecordId) ?? records[0] ?? null,
    [records, selectedRecordId]
  );

  useEffect(() => {
    if (!selectedRecordId && records.length > 0) {
      setSelectedRecordId(records[0].record_id);
    }
  }, [records, selectedRecordId]);

  // Firestore real-time state
  const [cloudRecords, setCloudRecords] = useState<CloudAutomotiveRecordDoc[]>([]);
  const [reports, setReports] = useState<DiagnosticWorkspaceReportDoc[]>([]);
  const [firestoreError, setFirestoreError] = useState<string | null>(null);

  // Google Docs state
  const [docsList, setDocsList] = useState<DriveFileSummary[]>([]);
  const [docsSearch, setDocsSearch] = useState('');
  const [activeDoc, setActiveDoc] = useState<GoogleDocDetail | null>(null);
  const [docCustomTitle, setDocCustomTitle] = useState('');
  const [docNotes, setDocNotes] = useState('');
  const [appendText, setAppendText] = useState('');
  const [copiedDocLinkId, setCopiedDocLinkId] = useState<string | null>(null);

  // Google Drive state + Brand/Model/Year/Tier Sync Planner
  const [driveFiles, setDriveFiles] = useState<DriveFileSummary[]>([]);
  const [driveSearch, setDriveSearch] = useState('');
  const [driveJsonOnly, setDriveJsonOnly] = useState(false);
  const [syncTierFilter, setSyncTierFilter] = useState<'all' | TrustClassificationTier>('all');
  const [syncBrandFilter, setSyncBrandFilter] = useState<string>('all');
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<Record<string, boolean>>({});
  const [driveSyncProgress, setDriveSyncProgress] = useState<DriveSyncProgress | null>(null);
  const [lastDriveSyncResult, setLastDriveSyncResult] = useState<DriveDatabaseSyncResult | null>(null);

  // Gmail state
  const [gmailMessages, setGmailMessages] = useState<GmailMessageSummary[]>([]);
  const [gmailSearch, setGmailSearch] = useState('');
  const [emailTo, setEmailTo] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [attachActiveJson, setAttachActiveJson] = useState(true);

  const fullDatabaseTree = useMemo(() => buildStructuredDatabaseTree(records), [records]);

  const availableBrands = useMemo(
    () => fullDatabaseTree.brands.map((b) => b.brand),
    [fullDatabaseTree]
  );

  const filteredSyncRecords = useMemo(() => {
    return records.filter((rec) => {
      const cls = fullDatabaseTree.classificationsById[rec.record_id];
      if (!cls) return false;
      if (syncTierFilter !== 'all' && cls.tier !== syncTierFilter) return false;
      if (syncBrandFilter !== 'all' && cls.folderPath.brand !== syncBrandFilter) return false;
      return true;
    });
  }, [records, fullDatabaseTree, syncTierFilter, syncBrandFilter]);

  const filteredDatabaseTree = useMemo(
    () => buildStructuredDatabaseTree(filteredSyncRecords),
    [filteredSyncRecords]
  );

  // Attach Firestore onSnapshot listeners ONLY when auth is ready and user is signed in
  useEffect(() => {
    if (!authReady || !user) {
      setCloudRecords([]);
      setReports([]);
      setFirestoreError(null);
      return;
    }

    const unsubRecords = subscribeCloudRecords(
      user.uid,
      (docs) => {
        setCloudRecords(docs);
        setFirestoreError(null);
      },
      (err) => setFirestoreError(err.message)
    );

    const unsubReports = subscribeDiagnosticReports(
      user.uid,
      (docs) => {
        setReports(docs);
        setFirestoreError(null);
      },
      (err) => setFirestoreError(err.message)
    );

    return () => {
      unsubRecords();
      unsubReports();
    };
  }, [authReady, user]);

  // Pre-fill Gmail compose fields when selected record changes (if empty)
  useEffect(() => {
    if (selectedRecord && !emailSubject) {
      const veh = [selectedRecord.vehicle.manufacturer, selectedRecord.vehicle.model, selectedRecord.vehicle.engine_code]
        .filter(Boolean)
        .join(' ');
      setEmailSubject(
        `Diagnostic Report: ${veh || 'Automotive'} — ${selectedRecord.component.name || selectedRecord.record_id}`
      );
      setEmailBody(formatRecordAsDiagnosticReportText(selectedRecord));
    }
  }, [selectedRecord, emailSubject]);

  const handleApiError = useCallback((err: unknown, fallback: string) => {
    const e = err as Error & { status?: number };
    if (e?.status === 401) {
      clearCachedAccessToken();
      setBanner({
        kind: 'error',
        text: 'Your Google Workspace session token expired. Click "Sign in with Google" to reconnect.',
      });
      return;
    }
    setBanner({ kind: 'error', text: e?.message || fallback });
  }, []);

  const handleSignIn = async () => {
    setIsLoggingIn(true);
    setBanner(null);
    try {
      const result = await googleSignIn();
      onAuthChange(result.user, result.accessToken);
      await syncUserProfile(result.user);
      if (!emailTo && result.user.email) {
        setEmailTo(result.user.email);
      }
      setBanner({
        kind: 'success',
        text: `Connected as ${result.user.email} — Firebase Firestore and Google Workspace (Docs, Drive, Gmail) are active.`,
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.',
      });
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await logout();
      onAuthChange(null, null);
      setDocsList([]);
      setDriveFiles([]);
      setGmailMessages([]);
      setActiveDoc(null);
      setBanner({ kind: 'success', text: 'Signed out and cleared in-memory Workspace token.' });
    } finally {
      setBusy(false);
    }
  };

  // Workspace Data Loaders
  const loadDocs = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setBanner(null);
    try {
      const files = await listGoogleDocs(accessToken, docsSearch);
      setDocsList(files);
    } catch (err) {
      handleApiError(err, 'Failed to load Google Docs.');
    } finally {
      setBusy(false);
    }
  }, [accessToken, docsSearch, handleApiError]);

  const loadDrive = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setBanner(null);
    try {
      const files = await listDriveFiles(accessToken, {
        search: driveSearch,
        mimeType: driveJsonOnly ? 'application/json' : undefined,
      });
      setDriveFiles(files);
    } catch (err) {
      handleApiError(err, 'Failed to load Google Drive files.');
    } finally {
      setBusy(false);
    }
  }, [accessToken, driveSearch, driveJsonOnly, handleApiError]);

  const loadGmail = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setBanner(null);
    try {
      const msgs = await listGmailMessages(accessToken, { query: gmailSearch, maxResults: 12 });
      setGmailMessages(msgs);
    } catch (err) {
      handleApiError(err, 'Failed to load Gmail messages.');
    } finally {
      setBusy(false);
    }
  }, [accessToken, gmailSearch, handleApiError]);

  useEffect(() => {
    if (!accessToken) return;
    if (section === 'docs' && docsList.length === 0) void loadDocs();
    if (section === 'drive' && driveFiles.length === 0) void loadDrive();
    if (section === 'gmail' && gmailMessages.length === 0) void loadGmail();
  }, [section, accessToken, docsList.length, driveFiles.length, gmailMessages.length, loadDocs, loadDrive, loadGmail]);

  // Firestore Actions
  const handleSyncSingleRecord = async () => {
    if (!user || !selectedRecord) return;
    setBusy(true);
    setBanner(null);
    try {
      await syncRecordToCloud(user.uid, selectedRecord);
      setBanner({
        kind: 'success',
        text: `Synced "${selectedRecord.component.name || selectedRecord.record_id}" to Firebase Firestore.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Cloud sync failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncAllRecords = async () => {
    if (!user || records.length === 0) return;
    setBusy(true);
    setBanner(null);
    try {
      let count = 0;
      let skippedArchived = 0;
      for (const rec of records.slice(0, 25)) {
        try {
          await syncRecordToCloud(user.uid, rec);
          count++;
        } catch (innerErr) {
          if (innerErr instanceof Error && innerErr.message.includes('archived')) {
            skippedArchived++;
          } else {
            throw innerErr;
          }
        }
      }
      setBanner({
        kind: 'success',
        text: `Synced ${count} automotive technical record(s) to Firestore${
          skippedArchived > 0 ? ` (${skippedArchived} archived skipped)` : ''
        }.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Batch cloud sync failed.' });
    } finally {
      setBusy(false);
    }
  };

  const requestArchiveCloudRecord = (docItem: CloudAutomotiveRecordDoc) => {
    setConfirmDialog({
      title: 'Archive Cloud Record (Terminal Lock)?',
      description: `Archiving "${docItem.title}" permanently locks its status in Firestore so it can no longer be edited.`,
      details: [`Record ID: ${docItem.recordId}`, `Vehicle: ${docItem.vehicleSummary}`],
      confirmLabel: 'Archive Record',
      destructive: true,
      onConfirm: async () => {
        await archiveCloudRecord(docItem.docId);
        setBanner({ kind: 'success', text: `Archived "${docItem.title}" in Firestore.` });
      },
    });
  };

  const requestDeleteCloudRecord = (docItem: CloudAutomotiveRecordDoc) => {
    setConfirmDialog({
      title: 'Delete Cloud-Synced Record?',
      description: `Remove "${docItem.title}" from Firebase Firestore? Your local SQLite record will remain intact.`,
      details: [`Firestore Doc ID: ${docItem.docId}`, `Record ID: ${docItem.recordId}`],
      confirmLabel: 'Delete from Firestore',
      destructive: true,
      onConfirm: async () => {
        await deleteCloudRecord(docItem.docId);
        setBanner({ kind: 'success', text: `Deleted "${docItem.title}" from Firestore.` });
      },
    });
  };

  // Google Docs Actions (all mutating ops require confirmation modal)
  const requestCreateGoogleDoc = () => {
    if (!accessToken || !selectedRecord) return;
    const cls = fullDatabaseTree.classificationsById[selectedRecord.record_id];
    const targetTitle =
      docCustomTitle.trim() ||
      `${selectedRecord.record_type === 'diagnostic_procedure' ? 'Troubleshooting Guide' : 'AutoElectric Lab Spec'} — ${
        selectedRecord.vehicle.engine_code || selectedRecord.vehicle.model || 'Vehicle'
      } ${selectedRecord.component.name || selectedRecord.record_id}`;

    setConfirmDialog({
      title: 'Export Formatted Troubleshooting Guide to Google Docs?',
      description:
        'Creates a richly styled Google Doc with headings, trust rating & supporting evidence, safety criteria, pinouts, and numbered diagnostic steps ready to edit and share.',
      details: [
        `Document Title: ${targetTitle}`,
        `Source Record: ${selectedRecord.record_id} (${selectedRecord.record_type})`,
        `Classification: ${cls?.tier ?? 'Unverified'} (${cls?.score ?? 0}/100)`,
        docNotes.trim()
          ? `Includes technician notes (${docNotes.trim().length} chars)`
          : 'Includes editable Technician Bench Notes section',
      ],
      confirmLabel: 'Export to Google Docs',
      onConfirm: async () => {
        const created = await exportTroubleshootingGuideToGoogleDoc(accessToken, selectedRecord, {
          customTitle: docCustomTitle,
          technicianNotes: docNotes,
          classification: cls,
        });
        if (user) {
          await syncRecordToCloud(user.uid, selectedRecord, { docsDocumentId: created.documentId });
          await createDiagnosticReport(user.uid, {
            title: created.title,
            vehicleSummary: `${selectedRecord.vehicle.manufacturer ?? ''} ${selectedRecord.vehicle.model ?? ''} ${selectedRecord.vehicle.engine_code ?? ''}`.trim(),
            recordId: selectedRecord.record_id,
            channel: 'google_docs',
            externalId: created.documentId,
            externalUrl: created.url,
            notes: docNotes.trim() || `Formatted guide (${created.classification.tier})`,
            status: 'published',
          });
        }
        setDocCustomTitle('');
        setDocNotes('');
        await loadDocs();
        const detail = await getGoogleDocContent(accessToken, created.documentId);
        setActiveDoc(detail);
        setBanner({ kind: 'success', text: `Exported formatted Google Doc "${created.title}".` });
      },
    });
  };

  const handleCopyDocLink = async (documentId: string) => {
    try {
      await navigator.clipboard.writeText(`https://docs.google.com/document/d/${documentId}/edit`);
      setCopiedDocLinkId(documentId);
      setTimeout(() => setCopiedDocLinkId(null), 1800);
    } catch {
      // Clipboard blocked in iframe
    }
  };

  const handleOpenGoogleDoc = async (docId: string) => {
    if (!accessToken) return;
    setBusy(true);
    setBanner(null);
    try {
      const detail = await getGoogleDocContent(accessToken, docId);
      setActiveDoc(detail);
    } catch (err) {
      handleApiError(err, 'Failed to read Google Doc content.');
    } finally {
      setBusy(false);
    }
  };

  const requestAppendToGoogleDoc = () => {
    if (!accessToken || !activeDoc || !appendText.trim()) return;
    setConfirmDialog({
      title: `Append Bench Notes to "${activeDoc.title}"?`,
      description: 'This will modify your existing Google Doc by inserting a timestamped bench update at the end of the document.',
      details: [
        `Document ID: ${activeDoc.documentId}`,
        `Text Preview: ${appendText.trim().slice(0, 140)}${appendText.trim().length > 140 ? '…' : ''}`,
      ],
      confirmLabel: 'Append to Document',
      onConfirm: async () => {
        await appendToGoogleDoc(accessToken, activeDoc.documentId, appendText);
        setAppendText('');
        const refreshed = await getGoogleDocContent(accessToken, activeDoc.documentId);
        setActiveDoc(refreshed);
        setBanner({ kind: 'success', text: `Appended bench notes to "${activeDoc.title}".` });
      },
    });
  };

  // Google Drive Actions (all mutating ops require confirmation modal)
  const requestSyncDatabaseToDrive = () => {
    if (!accessToken || filteredSyncRecords.length === 0) return;
    const counts = filteredDatabaseTree.counts;
    const brandCount = filteredDatabaseTree.brands.length;
    const yearFolderCount = filteredDatabaseTree.brands.reduce(
      (acc, b) => acc + b.models.reduce((mAcc, m) => mAcc + m.yearModels.length, 0),
      0
    );

    setConfirmDialog({
      title: 'Sync Structured Database with Google Drive?',
      description:
        'Organizes and backs up your validated JSON records into dedicated nested folders by Vehicle Brand → Specific Model → Year Model → Trust Tier, updating existing files in place and writing _classification_summary.json evidence indexes.',
      details: [
        `Root Folder: ${DRIVE_DATABASE_ROOT_FOLDER}`,
        `Total Records to Sync: ${filteredSyncRecords.length} across ${brandCount} brand(s) & ${yearFolderCount} year-model folder(s)`,
        `Classifications: ${counts['OEM Verified']} OEM Verified · ${counts.Unverified} Unverified · ${counts['Low Rating']} Low Rating`,
        `Upsert Mode: Existing <record_id>.json files are updated in place without creating duplicates`,
      ],
      confirmLabel: `Sync ${filteredSyncRecords.length} Record(s) to Drive`,
      onConfirm: async () => {
        setDriveSyncProgress({
          completed: 0,
          total: filteredSyncRecords.length,
          currentPath: DRIVE_DATABASE_ROOT_FOLDER,
          currentRecordId: '',
          tier: 'OEM Verified',
        });
        try {
          const result = await syncRecordsToGoogleDriveDatabase(
            accessToken,
            filteredSyncRecords,
            (progress) => setDriveSyncProgress(progress)
          );
          setLastDriveSyncResult(result);

          if (user) {
            for (const synced of result.syncedFiles) {
              const matchedRec = filteredSyncRecords.find((r) => r.record_id === synced.recordId);
              if (matchedRec) {
                try {
                  await syncRecordToCloud(user.uid, matchedRec, { driveFileId: synced.file.id });
                } catch {
                  // Ignore archived cloud records during Drive linking
                }
              }
            }
            await createDiagnosticReport(user.uid, {
              title: `Drive Structured Sync (${result.syncedFiles.length} records)`,
              vehicleSummary: `${brandCount} brand(s) · ${result.tierCounts['OEM Verified']} OEM Verified · ${result.tierCounts.Unverified} Unverified · ${result.tierCounts['Low Rating']} Low Rating`,
              recordId: result.syncedFiles[0]?.recordId || 'drive_database_sync',
              channel: 'google_drive',
              externalId: result.rootFolderId,
              externalUrl: result.rootFolderUrl,
              notes: `Created ${result.createdCount}, updated ${result.updatedCount}, wrote ${result.manifestCount} evidence index manifest(s).`,
              status: 'published',
            });
          }

          await loadDrive();
          setBanner({
            kind: result.errors.length > 0 && result.syncedFiles.length === 0 ? 'error' : 'success',
            text: `Synced ${result.syncedFiles.length}/${result.totalProcessed} record(s) to "${DRIVE_DATABASE_ROOT_FOLDER}" (${result.createdCount} created, ${result.updatedCount} updated, ${result.manifestCount} evidence manifest(s)).`,
          });
        } finally {
          setDriveSyncProgress(null);
        }
      },
    });
  };

  const requestUploadRecordToDrive = () => {
    if (!accessToken || !selectedRecord) return;
    const fileName = `${selectedRecord.record_id}.json`;
    setConfirmDialog({
      title: 'Upload Automotive JSON Record to Google Drive?',
      description: `Upload "${fileName}" as a Draft 2020-12 JSON file into your Google Drive.`,
      details: [
        `File Name: ${fileName}`,
        `Component: ${selectedRecord.component.name || selectedRecord.record_id}`,
      ],
      confirmLabel: 'Upload to Drive',
      onConfirm: async () => {
        const uploaded = await uploadJsonToDrive(accessToken, fileName, selectedRecord);
        if (user) {
          await syncRecordToCloud(user.uid, selectedRecord, { driveFileId: uploaded.id });
          await createDiagnosticReport(user.uid, {
            title: `Drive Backup: ${uploaded.name}`,
            vehicleSummary: `${selectedRecord.vehicle.manufacturer ?? ''} ${selectedRecord.vehicle.model ?? ''} ${selectedRecord.vehicle.engine_code ?? ''}`.trim(),
            recordId: selectedRecord.record_id,
            channel: 'google_drive',
            externalId: uploaded.id,
            externalUrl: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
            notes: 'Single automotive record JSON backup',
            status: 'published',
          });
        }
        await loadDrive();
        setBanner({ kind: 'success', text: `Uploaded "${uploaded.name}" to Google Drive.` });
      },
    });
  };

  const requestBackupBundleToDrive = () => {
    if (!accessToken || records.length === 0) return;
    const fileName = `autoelectric_lab_bundle_${new Date().toISOString().slice(0, 10)}.json`;
    setConfirmDialog({
      title: 'Back Up Full Knowledge Base to Google Drive?',
      description: `Upload a single JSON archive containing all ${records.length} validated automotive records to your Google Drive.`,
      details: [`File Name: ${fileName}`, `Records Included: ${records.length}`],
      confirmLabel: 'Upload Full Backup',
      onConfirm: async () => {
        const uploaded = await uploadJsonToDrive(accessToken, fileName, {
          exported_at: new Date().toISOString(),
          total_records: records.length,
          records,
        });
        if (user) {
          await createDiagnosticReport(user.uid, {
            title: `Drive Bundle Backup (${records.length} records)`,
            vehicleSummary: `${records.length} automotive technical records`,
            recordId: records[0]?.record_id || 'knowledge_bundle',
            channel: 'google_drive',
            externalId: uploaded.id,
            externalUrl: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
            notes: `Full JSON archive uploaded as ${uploaded.name}`,
            status: 'published',
          });
        }
        await loadDrive();
        setBanner({ kind: 'success', text: `Backed up ${records.length} records to Drive as "${uploaded.name}".` });
      },
    });
  };

  const handleImportDriveJson = async (file: DriveFileSummary) => {
    if (!accessToken) return;
    setBusy(true);
    setBanner(null);
    try {
      const payload = await downloadDriveJsonFile(accessToken, file.id);
      const list = Array.isArray(payload)
        ? payload
        : payload && typeof payload === 'object' && Array.isArray((payload as { records?: unknown[] }).records)
          ? (payload as { records: unknown[] }).records
          : [payload];

      const CHUNK_SIZE = 100;
      let totalIngested = 0;
      let totalSkipped = 0;

      for (let i = 0; i < list.length; i += CHUNK_SIZE) {
        const chunk = list.slice(i, i + CHUNK_SIZE);
        const res = await authFetch('/api/records/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ records: chunk }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setBanner({
            kind: 'error',
            text:
              data.error ||
              (res.status === 413
                ? 'Drive JSON file chunk exceeded the server payload limit.'
                : 'Drive JSON import failed validation.'),
          });
          return;
        }
        totalIngested += Number(data.ingested_count ?? 0);
        totalSkipped += Number(data.skipped_count ?? 0);
      }

      await onRefreshAll();
      setBanner({
        kind: 'success',
        text: `Imported ${totalIngested} valid record(s) from Drive file "${file.name}" (${totalSkipped} skipped).`,
      });
    } catch (err) {
      handleApiError(err, `Failed to import "${file.name}" from Google Drive.`);
    } finally {
      setBusy(false);
    }
  };

  const requestTrashDriveFile = (file: DriveFileSummary) => {
    if (!accessToken) return;
    setConfirmDialog({
      title: `Move "${file.name}" to Google Drive Trash?`,
      description: 'This will move the selected file to Trash in your Google Drive.',
      details: [`File Name: ${file.name}`, `Drive File ID: ${file.id}`],
      confirmLabel: 'Move to Trash',
      destructive: true,
      onConfirm: async () => {
        await trashDriveFile(accessToken, file.id);
        await loadDrive();
        setBanner({ kind: 'success', text: `Moved "${file.name}" to Google Drive Trash.` });
      },
    });
  };

  // Gmail Actions (all mutating ops require confirmation modal)
  const handlePopulateEmailFromRecord = () => {
    if (!selectedRecord) return;
    const veh = [selectedRecord.vehicle.manufacturer, selectedRecord.vehicle.model, selectedRecord.vehicle.engine_code]
      .filter(Boolean)
      .join(' ');
    setEmailSubject(
      `Diagnostic Report: ${veh || 'Automotive'} — ${selectedRecord.component.name || selectedRecord.record_id}`
    );
    setEmailBody(formatRecordAsDiagnosticReportText(selectedRecord));
  };

  const requestSendGmail = (asDraft: boolean) => {
    if (!accessToken) return;
    if (!emailTo.trim() || !emailSubject.trim() || !emailBody.trim()) {
      setBanner({ kind: 'error', text: 'Provide recipient email, subject, and message body first.' });
      return;
    }

    const willAttachJson = Boolean(attachActiveJson && selectedRecord);
    const attachmentName = selectedRecord ? `${selectedRecord.record_id}.json` : null;

    setConfirmDialog({
      title: asDraft ? 'Save Diagnostic Email as Gmail Draft?' : 'Send Diagnostic Report via Gmail?',
      description: asDraft
        ? `Save this automotive technical report to your Gmail Drafts addressed to ${emailTo.trim()}.`
        : `Send this automotive technical report immediately from your Gmail account (${user?.email ?? 'signed-in account'}) to ${emailTo.trim()}.`,
      details: [
        `To: ${emailTo.trim()}`,
        `Subject: ${emailSubject.trim()}`,
        `Body Length: ${emailBody.trim().length} characters`,
        willAttachJson && attachmentName
          ? `JSON Attachment: ${attachmentName} (application/json)`
          : 'Attachment: None (plain text report only)',
      ],
      confirmLabel: asDraft ? 'Save Draft' : 'Send Email Now',
      destructive: !asDraft,
      onConfirm: async () => {
        let externalId = '';
        if (willAttachJson && selectedRecord) {
          const res = asDraft
            ? await createTechnicalSpecDraftWithAttachment(accessToken, {
                to: emailTo.trim(),
                subject: emailSubject.trim(),
                body: emailBody,
                record: selectedRecord,
              })
            : await sendTechnicalSpecEmailWithAttachment(accessToken, {
                to: emailTo.trim(),
                subject: emailSubject.trim(),
                body: emailBody,
                record: selectedRecord,
              });
          externalId = res.id;
        } else {
          const res = asDraft
            ? await createGmailDraft(accessToken, {
                to: emailTo.trim(),
                subject: emailSubject.trim(),
                body: emailBody,
              })
            : await sendGmailReport(accessToken, {
                to: emailTo.trim(),
                subject: emailSubject.trim(),
                body: emailBody,
              });
          externalId = res.id;
        }

        if (user) {
          await createDiagnosticReport(user.uid, {
            title: emailSubject.trim(),
            vehicleSummary: selectedRecord
              ? `${selectedRecord.vehicle.manufacturer ?? ''} ${selectedRecord.vehicle.model ?? ''} ${selectedRecord.vehicle.engine_code ?? ''}`.trim()
              : 'Diagnostic Dispatch',
            recordId: selectedRecord?.record_id || 'gmail_dispatch',
            channel: 'gmail',
            externalId,
            externalUrl: '',
            recipientEmail: emailTo.trim(),
            notes: `${asDraft ? 'Saved as Gmail Draft' : 'Sent via Gmail API'}${
              willAttachJson && attachmentName ? ` · Attached ${attachmentName}` : ''
            }`,
            status: asDraft ? 'draft' : 'sent',
          });
        }
        await loadGmail();
        setBanner({
          kind: 'success',
          text: asDraft
            ? `Saved Gmail draft "${emailSubject.trim()}"${willAttachJson && attachmentName ? ` with ${attachmentName}` : ''}.`
            : `Sent diagnostic report email to ${emailTo.trim()}${willAttachJson && attachmentName ? ` with ${attachmentName}` : ''}.`,
        });
      },
    });
  };

  const executeConfirmedAction = async () => {
    if (!confirmDialog) return;
    const action = confirmDialog.onConfirm;
    setConfirmDialog(null);
    setBusy(true);
    setBanner(null);
    try {
      await action();
    } catch (err) {
      handleApiError(err, 'Workspace action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Account & Service Status Bar */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Firebase Cloud Sync &amp; Google Workspace Hub
            </h2>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-xs font-mono text-slate-400">
              Project {firebaseProjectConfig.projectId}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Sync validated automotive technical records to Cloud Firestore, generate formatted diagnostic reports in Google Docs, back up or import JSON files with Google Drive, and dispatch reports via Gmail.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {user ? (
            <>
              <div className="text-right text-xs">
                <div className="font-medium text-slate-100">
                  {user.displayName || user.email}{' '}
                  <span
                    className={`ml-1.5 font-mono text-[11px] ${
                      userRole === 'admin' ? 'text-emerald-400' : 'text-cyan-400'
                    }`}
                  >
                    [{(userRole ?? 'technician').toUpperCase()}]
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  {accessToken ? 'Firestore + Docs/Drive/Gmail Connected' : 'Firestore Connected · Workspace Needs Sign-In'}
                </div>
              </div>
              {!accessToken && (
                <GoogleSignInButton
                  onClick={handleSignIn}
                  disabled={isLoggingIn}
                  label={isLoggingIn ? 'Connecting...' : 'Reconnect Workspace'}
                />
              )}
              <button
                type="button"
                disabled={busy}
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" /> Sign Out
              </button>
            </>
          ) : (
            <GoogleSignInButton
              onClick={handleSignIn}
              disabled={isLoggingIn}
              label={isLoggingIn ? 'Signing in...' : 'Sign in with Google'}
            />
          )}
        </div>
      </div>

      {/* Sub-navigation + Shared Active Record Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1E293B] bg-[#111827] rounded-lg px-4 py-3">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: 'firestore', label: `Cloud Firestore (${cloudRecords.length})`, icon: Cloud },
              { id: 'docs', label: 'Google Docs', icon: FileText },
              { id: 'drive', label: 'Google Drive', icon: HardDrive },
              { id: 'gmail', label: 'Gmail', icon: Mail },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  section === tab.id
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-100 border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-400 bg-[#0B0E17] border border-[#1E293B] rounded-md px-2.5 py-1.5">
          <span className="whitespace-nowrap">Active Record:</span>
          <select
            aria-label="Select automotive record for cloud or workspace action"
            value={selectedRecord?.record_id ?? ''}
            onChange={(e) => setSelectedRecordId(e.target.value)}
            className="bg-transparent text-xs font-mono text-slate-200 max-w-[260px] focus:outline-none"
          >
            {records.map((r) => (
              <option key={r.record_id} value={r.record_id} className="bg-[#0B0E17]">
                {r.vehicle.engine_code ? `[${r.vehicle.engine_code}] ` : ''}
                {r.component.name || r.record_id}
              </option>
            ))}
          </select>
        </label>
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-md border flex items-center justify-between gap-3 ${
            banner.kind === 'success'
              ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
              : 'bg-rose-950/30 border-rose-800/60 text-rose-200'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            aria-label="Dismiss status notice"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-slate-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {firestoreError && (
        <div className="text-xs px-4 py-2.5 rounded-md border bg-amber-950/30 border-amber-800/60 text-amber-200 font-mono">
          {firestoreError}
        </div>
      )}

      {/* Unauthenticated Gate */}
      {!user && (
        <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-8 text-center space-y-4">
          <div className="max-w-lg mx-auto space-y-2">
            <h3 className="text-base font-semibold text-slate-100">
              Sign in with Google to Enable Cloud Sync &amp; Workspace Tools
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Authenticate with your Google account to persist automotive specifications in your private Cloud Firestore database, export formatted reports to Google Docs, store JSON backups on Google Drive, and email diagnostic findings through Gmail.
            </p>
          </div>
          <div className="flex justify-center pt-1">
            <GoogleSignInButton
              onClick={handleSignIn}
              disabled={isLoggingIn}
              label={isLoggingIn ? 'Signing in...' : 'Sign in with Google'}
            />
          </div>
        </div>
      )}

      {/* SECTION 1: CLOUD FIRESTORE SYNC */}
      {user && section === 'firestore' && (
        <div className="space-y-5">
          <RoleManagerPanel userRole={userRole} currentEmail={user.email ?? null} />
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Cloud-Synced Automotive Records */}
          <div className="xl:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Cloud-Synced Automotive Records ({cloudRecords.length})
                </h3>
                <p className="text-xs text-slate-400">
                  Real-time Firestore collection scoped strictly to your technician account.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !selectedRecord}
                  onClick={handleSyncSingleRecord}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                >
                  <CloudUpload className="w-3.5 h-3.5" /> Sync Selected Record
                </button>
                <button
                  type="button"
                  disabled={busy || records.length === 0}
                  onClick={handleSyncAllRecords}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                >
                  Sync All ({records.length})
                </button>
              </div>
            </div>

            {cloudRecords.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 space-y-2">
                <p>No automotive records synced to Cloud Firestore yet.</p>
                <p className="text-slate-500">
                  Click &quot;Sync Selected Record&quot; or &quot;Sync All&quot; above to store your technical library in Firestore.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#1E293B]">
                {cloudRecords.map((item) => (
                  <div key={item.docId} className="p-4 space-y-2 hover:bg-[#151D2E]/40">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => onJumpToRecord(item.recordId)}
                          className="text-xs font-semibold text-slate-100 hover:text-cyan-300 text-left"
                        >
                          {item.title}
                        </button>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                          {item.vehicleSummary || 'Generic'} · {item.recordType} · {item.sourceTier}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-[11px] font-mono ${
                            item.status === 'archived' ? 'text-amber-400' : 'text-emerald-400'
                          }`}
                        >
                          {item.status === 'archived' ? 'ARCHIVED' : 'ACTIVE'}
                        </span>
                        {item.status !== 'archived' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => requestArchiveCloudRecord(item)}
                            title="Archive record"
                            className="p-1 text-slate-400 hover:text-amber-300"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => requestDeleteCloudRecord(item)}
                          title="Delete from Firestore"
                          className="p-1 text-slate-400 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-400 line-clamp-2 whitespace-pre-line font-mono">
                      {item.summaryText}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-500 tabular-nums">
                      <span>Updated {formatTimestamp(item.updatedAt)}</span>
                      {item.docsDocumentId && (
                        <a
                          href={`https://docs.google.com/document/d/${item.docsDocumentId}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300"
                        >
                          <ExternalLink className="w-3 h-3" /> Linked Google Doc
                        </a>
                      )}
                      {item.driveFileId && (
                        <a
                          href={`https://drive.google.com/file/d/${item.driveFileId}/view`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300"
                        >
                          <ExternalLink className="w-3 h-3" /> Linked Drive JSON
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Firestore Workspace Activity Audit Log */}
          <div className="xl:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1E293B]">
              <h3 className="text-sm font-semibold text-slate-100">
                Workspace Activity Log ({reports.length})
              </h3>
              <p className="text-xs text-slate-400">
                Persistent Firestore audit trail of exported Google Docs, Drive backups, and Gmail reports.
              </p>
            </div>

            {reports.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Export a Google Doc, back up JSON to Drive, or send a diagnostic email to log Workspace activity here.
              </div>
            ) : (
              <div className="divide-y divide-[#1E293B] max-h-[540px] overflow-y-auto">
                {reports.map((rep) => (
                  <div key={rep.docId} className="p-3.5 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-medium text-slate-100">{rep.title}</div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setConfirmDialog({
                            title: 'Delete Activity Log Entry?',
                            description: `Remove "${rep.title}" from your Firestore Workspace Activity Log? (Does not delete external Google files or sent emails.)`,
                            details: [`Channel: ${rep.channel}`, `Status: ${rep.status}`],
                            confirmLabel: 'Remove Entry',
                            destructive: true,
                            onConfirm: async () => {
                              await deleteDiagnosticReport(rep.docId);
                              setBanner({ kind: 'success', text: 'Removed activity log entry.' });
                            },
                          })
                        }
                        className="p-1 text-slate-500 hover:text-rose-400 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {rep.channel.replace('_', ' ')} · {rep.status.toUpperCase()} · {rep.recordId}
                    </div>
                    {rep.recipientEmail && (
                      <div className="text-[11px] font-mono text-slate-400">To: {rep.recipientEmail}</div>
                    )}
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-500 tabular-nums">
                      <span>{formatTimestamp(rep.createdAt)}</span>
                      {rep.externalUrl && (
                        <a
                          href={rep.externalUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300"
                        >
                          Open <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* WORKSPACE TOKEN NEEDED NOTICE FOR DOCS/DRIVE/GMAIL */}
      {user && !accessToken && section !== 'firestore' && (
        <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-8 text-center space-y-3">
          <p className="text-sm font-medium text-slate-100">
            Re-authorize Google Workspace Session
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Workspace OAuth tokens are stored strictly in browser memory for security. Click below to reconnect Google Docs, Drive, and Gmail for this session.
          </p>
          <div className="flex justify-center pt-1">
            <GoogleSignInButton
              onClick={handleSignIn}
              disabled={isLoggingIn}
              label={isLoggingIn ? 'Connecting...' : 'Sign in with Google'}
            />
          </div>
        </div>
      )}

      {/* SECTION 2: GOOGLE DOCS */}
      {user && accessToken && section === 'docs' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left: Create Report + Existing Docs List */}
          <div className="xl:col-span-5 space-y-4">
            <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-4 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Export Formatted Troubleshooting Guide (Google Docs)
              </h3>
              <p className="text-xs text-slate-400">
                Builds a styled Google Doc with headings, trust classification &amp; supporting evidence, safety criteria, pinouts, and numbered steps for{' '}
                <span className="font-mono text-cyan-300">{selectedRecord?.record_id ?? 'selected record'}</span>.
              </p>
              <input
                type="text"
                value={docCustomTitle}
                onChange={(e) => setDocCustomTitle(e.target.value)}
                placeholder="Optional custom troubleshooting guide title..."
                className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <textarea
                rows={3}
                value={docNotes}
                onChange={(e) => setDocNotes(e.target.value)}
                placeholder="Optional technician bench observations or scope test notes..."
                className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="button"
                disabled={busy || !selectedRecord}
                onClick={requestCreateGoogleDoc}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap"
              >
                <FilePlus2 className="w-3.5 h-3.5" /> Export Formatted Google Doc
              </button>
            </div>

            <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-[#1E293B] flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={docsSearch}
                    onChange={(e) => setDocsSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void loadDocs();
                    }}
                    placeholder="Search your Google Docs..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void loadDocs()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${busy ? 'animate-spin' : ''}`} /> Refresh
                </button>
              </div>

              <div className="divide-y divide-[#1E293B] max-h-[380px] overflow-y-auto">
                {docsList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    No Google Docs found matching your search.
                  </div>
                ) : (
                  docsList.map((d) => (
                    <div
                      key={d.id}
                      className={`px-4 py-3 flex items-center justify-between gap-2 hover:bg-[#151D2E]/50 ${
                        activeDoc?.documentId === d.id ? 'bg-cyan-950/20' : ''
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenGoogleDoc(d.id)}
                        className="text-left flex-1 min-w-0"
                      >
                        <div className="text-xs font-medium text-slate-100 truncate">{d.name}</div>
                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {d.modifiedTime ? new Date(d.modifiedTime).toLocaleString() : '—'}
                        </div>
                      </button>
                      {d.webViewLink && (
                        <a
                          href={d.webViewLink}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1 text-slate-400 hover:text-cyan-300 shrink-0"
                          title="Open in Google Docs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Right: Active Google Doc Reader & Append Bench Update */}
          <div className="xl:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {activeDoc ? activeDoc.title : 'Google Doc Preview & Bench Append'}
                </h3>
                <p className="text-xs font-mono text-slate-400">
                  {activeDoc ? `Document ID: ${activeDoc.documentId}` : 'Select a Google Doc on the left to inspect or append notes.'}
                </p>
              </div>
              {activeDoc && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyDocLink(activeDoc.documentId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
                  >
                    {copiedDocLinkId === activeDoc.documentId ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> Link Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy Share Link
                      </>
                    )}
                  </button>
                  <a
                    href={`https://docs.google.com/document/d/${activeDoc.documentId}/edit`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-cyan-300 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
                  >
                    Open in Docs <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}
            </div>

            {activeDoc ? (
              <div className="p-4 space-y-4">
                <pre className="text-xs font-mono text-slate-200 bg-[#070A12] border border-[#1E293B] rounded-md p-4 max-h-[360px] overflow-y-auto whitespace-pre-wrap leading-relaxed">
                  {activeDoc.plainText || '(Document is currently empty)'}
                </pre>

                <div className="space-y-2 pt-2 border-t border-[#1E293B]">
                  <label className="text-xs font-medium text-slate-200 block">
                    Append Bench Measurement or Repair Verification Note
                  </label>
                  <textarea
                    rows={3}
                    value={appendText}
                    onChange={(e) => setAppendText(e.target.value)}
                    placeholder="e.g., Verified 5.01 V reference on ECU pin B23; CKP coil measured 1,980 Ω at 22 °C — within OEM spec."
                    className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    disabled={busy || !appendText.trim()}
                    onClick={requestAppendToGoogleDoc}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Append to Google Doc
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-10 text-center text-xs text-slate-400">
                Select any document from your Google Docs list or generate a new technical report from the selected automotive record.
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 3: GOOGLE DRIVE — TRUST CLASSIFICATION & STRUCTURED BRAND/MODEL/YEAR SYNC */}
      {user && accessToken && section === 'drive' && (
        <div className="space-y-5">
          {/* Structured Database Sync & Trust Classification Planner */}
          <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <FolderTree className="w-4 h-4 text-cyan-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-slate-100">
                    Sync with Google Drive — Classified Brand / Model / Year Database
                  </h3>
                </div>
                <p className="text-xs text-slate-400">
                  Automatically classifies every record into <span className="text-emerald-400">OEM Verified</span>,{' '}
                  <span className="text-amber-300">Unverified</span>, or <span className="text-rose-400">Low Rating</span> with extracted supporting evidence and syncs into{' '}
                  <span className="font-mono text-cyan-300">
                    {DRIVE_DATABASE_ROOT_FOLDER} / &lt;Brand&gt; / &lt;Model&gt; / &lt;Year&gt; / &lt;Tier&gt;
                  </span>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busy || filteredSyncRecords.length === 0}
                  onClick={requestSyncDatabaseToDrive}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  Sync with Google Drive ({filteredSyncRecords.length})
                </button>
              </div>
            </div>

            {/* Trust Classification Summary Counters + Filters */}
            <div className="px-4 py-3 border-b border-[#1E293B] bg-[#0B0E17] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <span className="text-emerald-400">
                  ● OEM Verified: {fullDatabaseTree.counts['OEM Verified']}
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-amber-300">
                  ○ Unverified: {fullDatabaseTree.counts.Unverified}
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-rose-400">
                  ▲ Low Rating: {fullDatabaseTree.counts['Low Rating']}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter Drive sync by trust classification"
                  value={syncTierFilter}
                  onChange={(e) => setSyncTierFilter(e.target.value as 'all' | TrustClassificationTier)}
                  className="bg-[#111827] border border-[#1E293B] rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                >
                  <option value="all">All Classifications ({records.length})</option>
                  <option value="OEM Verified">OEM Verified ({fullDatabaseTree.counts['OEM Verified']})</option>
                  <option value="Unverified">Unverified ({fullDatabaseTree.counts.Unverified})</option>
                  <option value="Low Rating">Low Rating ({fullDatabaseTree.counts['Low Rating']})</option>
                </select>

                <select
                  aria-label="Filter Drive sync by vehicle brand"
                  value={syncBrandFilter}
                  onChange={(e) => setSyncBrandFilter(e.target.value)}
                  className="bg-[#111827] border border-[#1E293B] rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
                >
                  <option value="all">All Vehicle Brands ({availableBrands.length})</option>
                  {availableBrands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Drive Sync Progress Indicator */}
            {driveSyncProgress && (
              <div className="px-4 py-3 border-b border-[#1E293B] bg-cyan-950/20 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                  <span className="text-cyan-300">
                    Syncing {driveSyncProgress.completed} / {driveSyncProgress.total} — {driveSyncProgress.currentPath}
                  </span>
                  <span className="text-slate-400">
                    {Math.round((driveSyncProgress.completed / Math.max(1, driveSyncProgress.total)) * 100)}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#0B0E17] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-200"
                    style={{
                      width: `${Math.round((driveSyncProgress.completed / Math.max(1, driveSyncProgress.total)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Post-Sync Result Bar */}
            {lastDriveSyncResult && !driveSyncProgress && (
              <div className="px-4 py-2.5 border-b border-[#1E293B] bg-emerald-950/20 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-mono tabular-nums text-emerald-200">
                  Last Sync: {lastDriveSyncResult.syncedFiles.length} record(s) synced ({lastDriveSyncResult.createdCount} created, {lastDriveSyncResult.updatedCount} updated, {lastDriveSyncResult.manifestCount} evidence manifest(s))
                  {lastDriveSyncResult.errors.length > 0 ? ` · ${lastDriveSyncResult.errors.length} error(s)` : ''}
                </div>
                <a
                  href={lastDriveSyncResult.rootFolderUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 font-medium whitespace-nowrap"
                >
                  Open Drive Database Folder <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            )}

            {/* Structured Brand -> Model -> Year Model -> Classification Evidence Tree */}
            <div className="divide-y divide-[#1E293B] max-h-[380px] overflow-y-auto">
              {filteredDatabaseTree.brands.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No records match the selected trust classification and vehicle brand filters.
                </div>
              ) : (
                filteredDatabaseTree.brands.map((brandNode) => (
                  <div key={brandNode.brand} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                        <FolderOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span>{brandNode.brand}</span>
                        <span className="font-mono text-[11px] font-normal text-slate-500 tabular-nums">
                          ({brandNode.totalRecords} record{brandNode.totalRecords === 1 ? '' : 's'})
                        </span>
                      </div>
                      <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums">
                        {brandNode.counts['OEM Verified'] > 0 && (
                          <span className="text-emerald-400">{brandNode.counts['OEM Verified']} OEM</span>
                        )}
                        {brandNode.counts.Unverified > 0 && (
                          <span className="text-amber-300">{brandNode.counts.Unverified} Unverified</span>
                        )}
                        {brandNode.counts['Low Rating'] > 0 && (
                          <span className="text-rose-400">{brandNode.counts['Low Rating']} Low</span>
                        )}
                      </div>
                    </div>

                    <div className="pl-4 border-l border-[#1E293B] space-y-2">
                      {brandNode.models.map((modelNode) => (
                        <div key={`${brandNode.brand}-${modelNode.model}`} className="space-y-1.5">
                          {modelNode.yearModels.map((yearNode) => (
                            <div
                              key={`${brandNode.brand}-${modelNode.model}-${yearNode.yearModel}`}
                              className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-2.5 space-y-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                                <span className="text-slate-200">
                                  {modelNode.model} <span className="text-slate-500">/</span>{' '}
                                  <span className="text-cyan-300">{yearNode.yearModel}</span>
                                </span>
                                <span className="text-slate-500 tabular-nums">
                                  {yearNode.records.length} file{yearNode.records.length === 1 ? '' : 's'} + _classification_summary.json
                                </span>
                              </div>

                              <div className="divide-y divide-[#1E293B]/70">
                                {yearNode.records.map(({ record, classification }) => {
                                  const isOpen = Boolean(expandedEvidenceIds[record.record_id]);
                                  const tierColor =
                                    classification.tier === 'OEM Verified'
                                      ? 'text-emerald-400'
                                      : classification.tier === 'Unverified'
                                        ? 'text-amber-300'
                                        : 'text-rose-400';

                                  return (
                                    <div key={record.record_id} className="py-1.5 first:pt-1 last:pb-0">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedEvidenceIds((prev) => ({
                                              ...prev,
                                              [record.record_id]: !prev[record.record_id],
                                            }))
                                          }
                                          className="inline-flex items-center gap-1.5 text-left text-slate-200 hover:text-cyan-300 min-w-0"
                                        >
                                          {isOpen ? (
                                            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                          ) : (
                                            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                          )}
                                          <span className="font-mono text-[11px] truncate">
                                            {record.record_id}.json
                                          </span>
                                          <span className="text-slate-500 truncate hidden sm:inline">
                                            — {record.component.name || record.record_type}
                                          </span>
                                        </button>

                                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums shrink-0">
                                          <span className={tierColor}>{classification.tier}</span>
                                          <span className="text-slate-500">{classification.score}/100</span>
                                        </div>
                                      </div>

                                      {isOpen && (
                                        <div className="mt-2 ml-5 pl-3 border-l border-[#1E293B] space-y-1 text-[11px]">
                                          <div className="font-mono text-slate-400 break-all">
                                            Path: {classification.folderPath.fullPath}/{record.record_id}.json
                                          </div>
                                          <div className="text-slate-300 font-medium pt-0.5 flex items-center gap-1">
                                            <ShieldCheck className="w-3 h-3 text-cyan-400" /> Supporting Evidence:
                                          </div>
                                          <ul className="list-disc pl-4 space-y-0.5 text-slate-400">
                                            {classification.supportingEvidence.map((ev, idx) => (
                                              <li key={idx}>{ev}</li>
                                            ))}
                                          </ul>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Existing Google Drive File Browser & Manual Uploads */}
          <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Google Drive File Browser &amp; JSON Import
                </h3>
                <p className="text-xs text-slate-400">
                  Inspect recent Google Drive backups, upload a single JSON record or archive, or import validated JSON directly into SQLite.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !selectedRecord}
                  onClick={requestUploadRecordToDrive}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                >
                  <CloudUpload className="w-3.5 h-3.5 text-cyan-400" /> Upload Selected JSON
                </button>
                <button
                  type="button"
                  disabled={busy || records.length === 0}
                  onClick={requestBackupBundleToDrive}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-cyan-400" /> Backup Full Bundle ({records.length})
                </button>
              </div>
            </div>

          <div className="px-4 py-3 border-b border-[#1E293B] bg-[#0B0E17] flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={driveSearch}
                onChange={(e) => setDriveSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadDrive();
                }}
                placeholder="Search Google Drive files by name..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDriveJsonOnly((v) => !v);
                }}
                className={`px-2.5 py-1.5 text-xs font-mono rounded border whitespace-nowrap ${
                  driveJsonOnly
                    ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                    : 'bg-[#111827] text-slate-400 border-[#1E293B] hover:text-slate-200'
                }`}
              >
                {driveJsonOnly ? 'Filter: JSON Only' : 'Filter: All Files'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void loadDrive()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-200 bg-[#111827] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${busy ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                <tr>
                  <th className="py-2.5 px-4 font-medium">File Name</th>
                  <th className="py-2.5 px-4 font-medium">MIME Type</th>
                  <th className="py-2.5 px-4 font-medium">Modified</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {driveFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      No Google Drive files loaded. Click Refresh or upload an automotive JSON backup above.
                    </td>
                  </tr>
                ) : (
                  driveFiles.map((file) => {
                    const isJson =
                      file.mimeType === 'application/json' || file.name.toLowerCase().endsWith('.json');
                    return (
                      <tr key={file.id} className="hover:bg-[#151D2E]/40">
                        <td className="py-3 px-4 font-mono text-slate-100">{file.name}</td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-400">{file.mimeType}</td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                          {file.modifiedTime ? new Date(file.modifiedTime).toLocaleString() : '—'}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {isJson && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleImportDriveJson(file)}
                                className="px-2.5 py-1 text-[11px] font-medium text-cyan-300 bg-[#0B0E17] border border-cyan-500/40 hover:bg-cyan-500/10 rounded whitespace-nowrap"
                              >
                                Import JSON
                              </button>
                            )}
                            {file.webViewLink && (
                              <a
                                href={file.webViewLink}
                                target="_blank"
                                rel="noreferrer"
                                className="p-1 text-slate-400 hover:text-cyan-300"
                                title="Open in Google Drive"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => requestTrashDriveFile(file)}
                              className="p-1 text-slate-500 hover:text-rose-400"
                              title="Move to Drive Trash"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* SECTION 4: GMAIL */}
      {user && accessToken && section === 'gmail' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left: Compose & Dispatch Technical Report */}
          <div className="xl:col-span-6 border border-[#1E293B] bg-[#111827] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">
                Compose Diagnostic Report Email (Gmail)
              </h3>
              <button
                type="button"
                disabled={!selectedRecord}
                onClick={handlePopulateEmailFromRecord}
                className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
              >
                Fill from Active Record
              </button>
            </div>

            <div className="space-y-2.5">
              <input
                type="email"
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
                placeholder="Recipient email (e.g., shop.lead@example.com)"
                className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <input
                type="text"
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                placeholder="Email subject..."
                className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <textarea
                rows={12}
                value={emailBody}
                onChange={(e) => setEmailBody(e.target.value)}
                placeholder="Technical specifications, measurements, and diagnostic findings..."
                className="w-full px-3 py-2 text-xs font-mono bg-[#070A12] border border-[#1E293B] rounded-md text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 leading-relaxed"
              />
              {selectedRecord && (
                <label className="flex items-center gap-2 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded-md px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachActiveJson}
                    onChange={(e) => setAttachActiveJson(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <Paperclip className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="truncate">
                    Attach validated Draft 2020-12 JSON:{' '}
                    <span className="font-mono text-cyan-300">{selectedRecord.record_id}.json</span>
                  </span>
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy || !emailTo.trim() || !emailSubject.trim() || !emailBody.trim()}
                onClick={() => requestSendGmail(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" /> Send via Gmail
              </button>
              <button
                type="button"
                disabled={busy || !emailTo.trim() || !emailSubject.trim() || !emailBody.trim()}
                onClick={() => requestSendGmail(true)}
                className="px-3 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 rounded-md whitespace-nowrap"
              >
                Save as Gmail Draft
              </button>
            </div>
          </div>

          {/* Right: Recent Gmail Messages & Search */}
          <div className="xl:col-span-6 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E293B] flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={gmailSearch}
                  onChange={(e) => setGmailSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadGmail();
                  }}
                  placeholder="Search Gmail (e.g., OBD, TSB, ECU, wiring)..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void loadGmail()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${busy ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>

            <div className="divide-y divide-[#1E293B] max-h-[480px] overflow-y-auto">
              {gmailMessages.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No Gmail messages loaded. Click Refresh or enter a search filter above.
                </div>
              ) : (
                gmailMessages.map((msg) => (
                  <div key={msg.id} className="p-4 space-y-1 hover:bg-[#151D2E]/40">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-100">{msg.subject}</div>
                      <span className="text-[11px] font-mono text-slate-500 whitespace-nowrap shrink-0">
                        {msg.date ? msg.date.slice(0, 16) : ''}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-cyan-300/90 truncate">{msg.from}</div>
                    <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">
                      {msg.snippet}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for ALL Mutating / Destructive Operations */}
      {confirmDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="workspace-confirm-title"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full border border-[#1E293B] bg-[#111827] rounded-lg p-5 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  confirmDialog.destructive ? 'text-amber-400' : 'text-cyan-400'
                }`}
              />
              <div className="space-y-1.5">
                <h4 id="workspace-confirm-title" className="text-sm font-semibold text-slate-100">
                  {confirmDialog.title}
                </h4>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {confirmDialog.description}
                </p>
              </div>
            </div>

            {confirmDialog.details.length > 0 && (
              <div className="bg-[#0B0E17] border border-[#1E293B] rounded-md p-3 space-y-1 text-[11px] font-mono text-slate-300">
                {confirmDialog.details.map((line, i) => (
                  <div key={i} className="break-all">
                    {line}
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md ${
                  confirmDialog.destructive
                    ? 'text-slate-950 bg-amber-400 hover:bg-amber-300'
                    : 'text-slate-950 bg-cyan-400 hover:bg-cyan-300'
                }`}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
