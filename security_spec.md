# Firestore Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants & Relationship Mapping
- **Master Source of Truth**: Authenticated Google user identity (`request.auth.uid`) with verified email (`request.auth.token.email_verified == true`).
- **`/users/{userId}`**: Contains private PII (`email`, `displayName`, `photoURL`). Strictly readable and writable ONLY by the matching owner (`request.auth.uid == userId`). `allow list` is explicitly denied (`false`) to prevent user directory scraping. `role` is restricted to `'technician'` on creation and immutable on update.
- **`/cloudRecords/{recordDocId}`**: Owned by `ownerId == request.auth.uid`. Every `get`, `list`, `create`, `update`, and `delete` verifies ownership. Once `status == 'archived'`, the document is terminal-locked and cannot be updated further.
- **`/diagnosticReports/{reportId}`**: Owned by `ownerId == request.auth.uid`. Records Google Docs, Google Drive, and Gmail dispatches. Once `status == 'sent'`, the document is terminal-locked and cannot be updated further.
- **Temporal Integrity**: All `createdAt` and `updatedAt` fields must equal `request.time` on creation; `createdAt` is immutable on update and `updatedAt` must equal `request.time`.
- **Volumetric & ID Guards**: Every document ID on single-doc operations matches `^[a-zA-Z0-9_\-]+$` (length <= 128). Every string has an explicit `.size()` bound. `tags` array is bounded to `<= 15` entries with element type verification.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Reading `/cloudRecords/rec-1` or creating a record when `request.auth == null`.
2. **Unverified Email Write**: Creating `/cloudRecords/rec-1` when `request.auth.token.email_verified == false`.
3. **Cross-Tenant PII Read**: Authenticated User B attempting `get` on `/users/{userA}` or `list` on `/users`.
4. **Privilege Escalation on Profile Create**: User A creating `/users/{userA}` with `{ "role": "admin" }`.
5. **Shadow Ghost Field Injection**: Creating `/cloudRecords/rec-1` with an extra undeclared field `{ "isVerifiedByOem": true }`.
6. **Identity Spoofing on Create**: User A creating `/cloudRecords/rec-1` with `{ "ownerId": "userB" }`.
7. **Owner Hijack on Update**: User A updating `/cloudRecords/rec-1` to change `ownerId` or `createdAt`.
8. **ID Poisoning**: Creating `/cloudRecords/../../evil$id!` or a 200-character document ID.
9. **Array Overflow / Type Poisoning**: Creating `/cloudRecords/rec-1` with 16 tags or `tags: [12345]`.
10. **Terminal State Bypass (Cloud Record)**: Attempting to update `/cloudRecords/rec-1` after `status` is `'archived'`.
11. **Terminal State Bypass (Diagnostic Report)**: Attempting to modify `/diagnosticReports/rep-1` after `status` is `'sent'`.
12. **Client Timestamp Forgery**: Creating `/diagnosticReports/rep-1` with a spoofed past `createdAt` timestamp instead of `request.time`.
