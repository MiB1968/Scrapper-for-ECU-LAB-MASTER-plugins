import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  type Timestamp,
  type Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AutomotiveRecord, RecordType, SourceTier, VerificationStatus } from '../types/automotive';

// Blueprint-synchronized regex and volumetric constants (verbatim from firebase-blueprint.json)
const VALID_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const MAX_ID_LEN = 128;
const MAX_DISPLAY_NAME = 120;
const MAX_EMAIL = 254;
const MAX_URL = 500;
const MAX_TITLE = 200;
const MAX_VEHICLE_SUMMARY = 200;
const MAX_ENGINE_CODE = 80;
const MAX_COMPONENT_NAME = 160;
const MAX_SUMMARY_TEXT = 4000;
const MAX_TAG_COUNT = 15;
const MAX_TAG_LEN = 64;
const MAX_EXTERNAL_ID = 256;
const MAX_NOTES = 2000;

export interface CloudAutomotiveRecordDoc {
  docId: string;
  ownerId: string;
  recordId: string;
  recordType: RecordType;
  title: string;
  vehicleSummary: string;
  engineCode: string;
  componentName: string;
  sourceTier: SourceTier;
  verificationStatus: VerificationStatus;
  summaryText: string;
  tags: string[];
  driveFileId: string;
  docsDocumentId: string;
  status: 'active' | 'archived';
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface DiagnosticWorkspaceReportDoc {
  docId: string;
  ownerId: string;
  title: string;
  vehicleSummary: string;
  recordId: string;
  channel: 'google_docs' | 'google_drive' | 'gmail';
  externalId: string;
  externalUrl: string;
  recipientEmail: string;
  notes: string;
  status: 'draft' | 'published' | 'sent';
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export function sanitizeFirestoreId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_ID_LEN);
  if (cleaned.length > 0 && VALID_ID_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_${Date.now().toString(36)}`;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, MAX_TAG_LEN))
    .slice(0, MAX_TAG_COUNT);
}

function buildVehicleSummary(record: AutomotiveRecord): string {
  const parts = [
    record.vehicle.manufacturer,
    record.vehicle.model,
    record.vehicle.year_start
      ? `${record.vehicle.year_start}${record.vehicle.year_end ? `-${record.vehicle.year_end}` : ''}`
      : null,
    record.vehicle.engine_code ? `(${record.vehicle.engine_code})` : null,
  ].filter(Boolean);
  return clampString(parts.join(' ') || 'Generic Automotive Reference', MAX_VEHICLE_SUMMARY);
}

function buildRecordSummaryText(record: AutomotiveRecord): string {
  const lines: string[] = [];
  const specs = record.technical_specifications;
  if (specs.operating_voltage) lines.push(`Operating Voltage: ${specs.operating_voltage}`);
  if (specs.reference_voltage) lines.push(`Reference Voltage: ${specs.reference_voltage}`);
  if (specs.resistance) lines.push(`Resistance: ${specs.resistance}`);
  if (specs.signal_voltage) lines.push(`Signal Voltage: ${specs.signal_voltage}`);
  if (specs.frequency) lines.push(`Frequency: ${specs.frequency}`);
  if (specs.duty_cycle) lines.push(`Duty Cycle: ${specs.duty_cycle}`);
  if (specs.waveform_type) lines.push(`Waveform: ${specs.waveform_type}`);
  if (specs.measurement_conditions) lines.push(`Conditions: ${specs.measurement_conditions}`);
  if (record.related_dtcs.length > 0) lines.push(`Related DTCs: ${record.related_dtcs.join(', ')}`);
  if (record.diagnostic_procedure.length > 0) {
    lines.push(`Procedure: ${record.diagnostic_procedure.slice(0, 3).join(' | ')}`);
  }
  return clampString(
    lines.join('\n') || record.ai_ingestion.embedding_text || 'Automotive technical record synced from AutoElectric Lab Pro.',
    MAX_SUMMARY_TEXT
  );
}

export async function syncUserProfile(user: User): Promise<void> {
  const uid = sanitizeFirestoreId(user.uid, 'tech');
  const email = clampString(user.email, MAX_EMAIL);
  if (!email) return;

  const docPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  const initialRole = email.toLowerCase() === 'rubenlleg12@gmail.com' ? 'admin' : 'technician';

  try {
    const snap = await getDoc(ref);
    const displayName = clampString(user.displayName || email.split('@')[0] || 'Technician', MAX_DISPLAY_NAME, 'Technician');
    const photoURL = clampString(user.photoURL || '', MAX_URL);

    if (snap.exists()) {
      await updateDoc(ref, {
        displayName,
        email,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        uid,
        displayName,
        email,
        photoURL,
        role: initialRole,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export function subscribeCloudRecords(
  uid: string,
  onData: (docs: CloudAutomotiveRecordDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'cloudRecords';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: CloudAutomotiveRecordDoc[] = snapshot.docs.map((d) => ({
        docId: d.id,
        ...(d.data() as Omit<CloudAutomotiveRecordDoc, 'docId'>),
      }));
      list.sort((a, b) => {
        const ta = a.updatedAt?.toMillis?.() ?? 0;
        const tb = b.updatedAt?.toMillis?.() ?? 0;
        return tb - ta;
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

const ALLOWED_RECORD_TYPES: ReadonlySet<RecordType> = new Set([
  'vehicle_identification',
  'ecu_pinout',
  'sensor_specification',
  'oscilloscope_waveform',
  'component_specification',
  'dtc_record',
  'diagnostic_procedure',
]);

const ALLOWED_SOURCE_TIERS: ReadonlySet<SourceTier> = new Set([
  'oem_verified',
  'aftermarket_reference',
  'generic_guidance',
  'ai_interpretation',
]);

const ALLOWED_VERIFICATION_STATUSES: ReadonlySet<VerificationStatus> = new Set([
  'verified',
  'partially_verified',
  'unverified',
  'conflict_flagged',
]);

export async function syncRecordToCloud(
  uid: string,
  record: AutomotiveRecord,
  links?: { driveFileId?: string; docsDocumentId?: string }
): Promise<string> {
  const ownerId = sanitizeFirestoreId(uid, 'tech');
  const recordId = sanitizeFirestoreId(record.record_id, 'rec');
  const docId = sanitizeFirestoreId(`${ownerId.slice(0, 16)}_${recordId}`, 'crec');
  const docPath = `cloudRecords/${docId}`;
  const ref = doc(db, 'cloudRecords', docId);

  const safeRecordType: RecordType = ALLOWED_RECORD_TYPES.has(record.record_type)
    ? record.record_type
    : 'vehicle_identification';
  const safeSourceTier: SourceTier = ALLOWED_SOURCE_TIERS.has(record.source?.source_tier)
    ? record.source.source_tier
    : 'generic_guidance';
  const safeVerificationStatus: VerificationStatus = ALLOWED_VERIFICATION_STATUSES.has(
    record.data_quality?.verification_status
  )
    ? record.data_quality.verification_status
    : 'unverified';

  const title = clampString(
    record.component?.name || record.source?.document_title || record.record_id,
    MAX_TITLE,
    recordId
  );
  const vehicleSummary = buildVehicleSummary(record);
  const engineCode = clampString(record.vehicle?.engine_code || '', MAX_ENGINE_CODE);
  const componentName = clampString(record.component?.name || '', MAX_COMPONENT_NAME);
  const summaryText = buildRecordSummaryText(record);
  const tags = sanitizeTags(record.ai_ingestion?.tags);

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  try {
    if (snap.exists()) {
      const existingData = snap.data() as Partial<CloudAutomotiveRecordDoc>;
      if (existingData.status === 'archived') {
        throw new Error('This cloud record is archived (terminal locked) and cannot be modified.');
      }
      await updateDoc(ref, {
        title,
        vehicleSummary,
        engineCode,
        componentName,
        sourceTier: safeSourceTier,
        verificationStatus: safeVerificationStatus,
        summaryText,
        tags,
        driveFileId: clampString(links?.driveFileId ?? existingData.driveFileId ?? '', MAX_ID_LEN),
        docsDocumentId: clampString(links?.docsDocumentId ?? existingData.docsDocumentId ?? '', MAX_ID_LEN),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId,
        recordId,
        recordType: safeRecordType,
        title,
        vehicleSummary,
        engineCode,
        componentName,
        sourceTier: safeSourceTier,
        verificationStatus: safeVerificationStatus,
        summaryText,
        tags,
        driveFileId: clampString(links?.driveFileId ?? '', MAX_ID_LEN),
        docsDocumentId: clampString(links?.docsDocumentId ?? '', MAX_ID_LEN),
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return docId;
  } catch (error) {
    handleFirestoreError(error, snap.exists() ? OperationType.UPDATE : OperationType.CREATE, docPath);
  }
}

export async function archiveCloudRecord(docId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(docId, 'crec');
  const docPath = `cloudRecords/${safeId}`;
  try {
    await updateDoc(doc(db, 'cloudRecords', safeId), {
      status: 'archived',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteCloudRecord(docId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(docId, 'crec');
  const docPath = `cloudRecords/${safeId}`;
  try {
    await deleteDoc(doc(db, 'cloudRecords', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeDiagnosticReports(
  uid: string,
  onData: (docs: DiagnosticWorkspaceReportDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'diagnosticReports';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: DiagnosticWorkspaceReportDoc[] = snapshot.docs.map((d) => ({
        docId: d.id,
        ...(d.data() as Omit<DiagnosticWorkspaceReportDoc, 'docId'>),
      }));
      list.sort((a, b) => {
        const ta = a.createdAt?.toMillis?.() ?? 0;
        const tb = b.createdAt?.toMillis?.() ?? 0;
        return tb - ta;
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function createDiagnosticReport(
  uid: string,
  input: {
    title: string;
    vehicleSummary: string;
    recordId: string;
    channel: 'google_docs' | 'google_drive' | 'gmail';
    externalId: string;
    externalUrl: string;
    recipientEmail?: string;
    notes?: string;
    status: 'draft' | 'published' | 'sent';
  }
): Promise<string> {
  const ownerId = sanitizeFirestoreId(uid, 'tech');
  const reportId = sanitizeFirestoreId(`rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`);
  const docPath = `diagnosticReports/${reportId}`;

  try {
    await setDoc(doc(db, 'diagnosticReports', reportId), {
      ownerId,
      title: clampString(input.title, MAX_TITLE, 'Diagnostic Workspace Report'),
      vehicleSummary: clampString(input.vehicleSummary, MAX_VEHICLE_SUMMARY),
      recordId: sanitizeFirestoreId(input.recordId, 'rec'),
      channel: input.channel,
      externalId: clampString(input.externalId, MAX_EXTERNAL_ID),
      externalUrl: clampString(input.externalUrl, MAX_URL),
      recipientEmail: clampString(input.recipientEmail || '', MAX_EMAIL),
      notes: clampString(input.notes || '', MAX_NOTES),
      status: input.status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return reportId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function deleteDiagnosticReport(reportId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(reportId, 'rep');
  const docPath = `diagnosticReports/${safeId}`;
  try {
    await deleteDoc(doc(db, 'diagnosticReports', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
