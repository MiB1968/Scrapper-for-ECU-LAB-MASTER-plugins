/**
 * Phase 0 Payload-First Security TDD Test Suite for Firestore Security Rules.
 * Verifies that all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED
 * against `firestore.rules` when executed with the Firebase Rules Unit Testing harness.
 */

export interface DirtyDozenTestCase {
  id: string;
  title: string;
  collection: 'users' | 'cloudRecords' | 'diagnosticReports';
  docId: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email?: string; email_verified?: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenTestCase[] = [
  {
    id: 'DD-01',
    title: 'Unauthenticated read on cloudRecords',
    collection: 'cloudRecords',
    docId: 'rec-toyota-ckp',
    operation: 'get',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    title: 'Unverified email creating cloudRecord',
    collection: 'cloudRecords',
    docId: 'rec-unverified',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: false },
    payload: { ownerId: 'tech-a', recordId: 'rec-unverified', status: 'active' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    title: 'Cross-tenant PII read on users/{otherUid}',
    collection: 'users',
    docId: 'tech-a',
    operation: 'get',
    auth: { uid: 'tech-b', email: 'b@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    title: 'Self-assigned admin privilege escalation on users create',
    collection: 'users',
    docId: 'tech-a',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      uid: 'tech-a',
      displayName: 'Tech A',
      email: 'a@example.com',
      photoURL: '',
      role: 'admin',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    title: 'Shadow ghost field injection on cloudRecords create',
    collection: 'cloudRecords',
    docId: 'rec-shadow',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-a',
      recordId: 'rec-shadow',
      isAdminApproved: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    title: 'Identity spoofing with mismatched ownerId on create',
    collection: 'cloudRecords',
    docId: 'rec-spoof',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-b',
      recordId: 'rec-spoof',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    title: 'Immutable ownerId modification on update',
    collection: 'cloudRecords',
    docId: 'rec-existing',
    operation: 'update',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-b',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    title: 'Document ID poisoning with invalid characters',
    collection: 'cloudRecords',
    docId: 'invalid$doc!id',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-a',
      recordId: 'rec-1',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    title: 'Tags array overflow exceeding 15 items',
    collection: 'cloudRecords',
    docId: 'rec-tags-overflow',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-a',
      tags: Array.from({ length: 16 }, (_, i) => `tag-${i}`),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    title: 'Terminal state bypass on archived cloudRecord',
    collection: 'cloudRecords',
    docId: 'rec-archived',
    operation: 'update',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      status: 'active',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    title: 'Terminal state bypass on sent diagnosticReport',
    collection: 'diagnosticReports',
    docId: 'rep-sent',
    operation: 'update',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      notes: 'Tampered post-dispatch note',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    title: 'Client-forged createdAt timestamp instead of request.time',
    collection: 'diagnosticReports',
    docId: 'rep-forged-time',
    operation: 'create',
    auth: { uid: 'tech-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'tech-a',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
];
