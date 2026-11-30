import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import type { UserRole, UserRoleRecord } from '../types/automotive';
import { db } from './database';

export const BOOTSTRAP_ADMIN_EMAIL = 'rubenlleg12@gmail.com';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let certCache: CertCache | null = null;

function loadFirebaseProjectId(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
    if (parsed.projectId) return parsed.projectId;
  } catch {
    // Fallback to env if config missing
  }
  return process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0089645355';
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
  role: UserRole;
}

export interface AuthenticatedRequest extends Request {
  authUser?: VerifiedAuthUser;
}

function base64UrlDecodeToBuffer(segment: string): Buffer {
  const padLen = (4 - (segment.length % 4)) % 4;
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(base64, 'base64');
}

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && now < certCache.expiresAtMs) {
    return certCache.certs;
  }

  const res = await fetch(FIREBASE_CERTS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public signing keys (HTTP ${res.status}).`);
  }

  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;

  certCache = {
    certs,
    expiresAtMs: now + ttlMs,
  };
  return certs;
}

/**
 * Cryptographically verifies a Firebase Auth ID Token (RS256) against Google's official X.509 certificates.
 * Needs zero privileged IAM credentials and works on Starter Tier Firebase projects.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<{
  uid: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
}> {
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Bearer ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  try {
    header = JSON.parse(base64UrlDecodeToBuffer(headerB64).toString('utf-8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(base64UrlDecodeToBuffer(payloadB64).toString('utf-8')) as typeof payload;
  } catch {
    throw new Error('Unable to parse Firebase ID token payload.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported ID token algorithm or missing key identifier.');
  }

  let certs = await getFirebasePublicCerts();
  let certPem = certs[header.kid];
  if (!certPem) {
    // Key rotation: invalidate cache once and retry
    certCache = null;
    certs = await getFirebasePublicCerts();
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Firebase ID token signing key not recognized.');
  }

  const signedContent = Buffer.from(`${headerB64}.${payloadB64}`, 'utf-8');
  const signature = base64UrlDecodeToBuffer(signatureB64);

  const validSig = crypto.verify('RSA-SHA256', signedContent, certPem, signature);
  if (!validSig) {
    throw new Error('Firebase ID token cryptographic signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('ID token audience does not match this Firebase project.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('ID token issuer is invalid.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('ID token subject (UID) is missing or invalid.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired. Please refresh or sign in again.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('ID token issue timestamp is invalid.');
  }
  if (!payload.email || payload.email_verified !== true) {
    throw new Error('A verified Google email account is required.');
  }

  return {
    uid: payload.sub,
    email: payload.email.trim().toLowerCase(),
    displayName: typeof payload.name === 'string' ? payload.name.trim().slice(0, 120) : null,
    emailVerified: true,
  };
}

export function resolveAndSyncUserRole(identity: {
  uid: string;
  email: string;
  displayName: string | null;
}): UserRole {
  const normalizedEmail = identity.email.trim().toLowerCase();
  const now = new Date().toISOString();

  const existing = db
    .prepare('SELECT email, uid, role FROM user_roles WHERE email = ?')
    .get(normalizedEmail) as { email: string; uid: string | null; role: string } | undefined;

  if (existing) {
    const resolvedRole: UserRole =
      normalizedEmail === BOOTSTRAP_ADMIN_EMAIL
        ? 'admin'
        : existing.role === 'admin'
          ? 'admin'
          : 'technician';

    if (existing.uid !== identity.uid || existing.role !== resolvedRole) {
      db.prepare(
        `UPDATE user_roles SET uid = ?, display_name = COALESCE(?, display_name), role = ?, updated_at = ? WHERE email = ?`
      ).run(identity.uid, identity.displayName, resolvedRole, now, normalizedEmail);
    }
    return resolvedRole;
  }

  const initialRole: UserRole = normalizedEmail === BOOTSTRAP_ADMIN_EMAIL ? 'admin' : 'technician';
  db.prepare(`
    INSERT INTO user_roles (email, uid, display_name, role, updated_by, updated_at)
    VALUES (?, ?, ?, ?, 'auto_register', ?)
  `).run(normalizedEmail, identity.uid, identity.displayName, initialRole, now);

  return initialRole;
}

export function listUserRoles(): UserRoleRecord[] {
  const rows = db
    .prepare('SELECT uid, email, display_name, role, updated_by, updated_at FROM user_roles ORDER BY role ASC, email ASC')
    .all() as Array<{
      uid: string | null;
      email: string;
      display_name: string | null;
      role: string;
      updated_by: string | null;
      updated_at: string;
    }>;

  return rows.map((r) => ({
    uid: r.uid,
    email: r.email,
    display_name: r.display_name,
    role: r.role === 'admin' ? 'admin' : 'technician',
    updated_by: r.updated_by,
    updated_at: r.updated_at,
  }));
}

export function setUserRoleByEmail(
  targetEmail: string,
  role: UserRole,
  actorEmail: string
): UserRoleRecord {
  const cleanEmail = targetEmail.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail) || cleanEmail.length > 254) {
    throw new Error('Provide a valid email address.');
  }
  if (cleanEmail === BOOTSTRAP_ADMIN_EMAIL && role !== 'admin') {
    throw new Error('The primary project owner account must remain an Admin.');
  }
  if (role !== 'admin' && role !== 'technician') {
    throw new Error('Role must be either "admin" or "technician".');
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO user_roles (email, uid, display_name, role, updated_by, updated_at)
    VALUES (?, NULL, NULL, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      role = excluded.role,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(cleanEmail, role, actorEmail, now);

  const row = db
    .prepare('SELECT uid, email, display_name, role, updated_by, updated_at FROM user_roles WHERE email = ?')
    .get(cleanEmail) as UserRoleRecord;
  return row;
}

async function authenticateRequest(req: AuthenticatedRequest): Promise<VerifiedAuthUser | null> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;

  const verified = await verifyFirebaseIdToken(token);
  const role = resolveAndSyncUserRole(verified);
  const authUser: VerifiedAuthUser = {
    uid: verified.uid,
    email: verified.email,
    displayName: verified.displayName,
    emailVerified: verified.emailVerified,
    role,
  };
  req.authUser = authUser;
  return authUser;
}

export async function requireAuthenticatedUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = await authenticateRequest(req);
    if (!user) {
      res.status(401).json({
        error: 'Authentication required. Sign in with Google in Cloud & Workspace first.',
      });
      return;
    }
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
    });
  }
}

export async function requireTechnicianOrAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireAuthenticatedUser(req, res, () => {
    if (!req.authUser || (req.authUser.role !== 'admin' && req.authUser.role !== 'technician')) {
      res.status(403).json({ error: 'Technician or Admin role is required for this action.' });
      return;
    }
    next();
  });
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireAuthenticatedUser(req, res, () => {
    if (!req.authUser || req.authUser.role !== 'admin') {
      res.status(403).json({
        error: 'Admin role is required for this governance action (OEM Registry, Quarantine Promotion, Role Management, or CSV Rebuild).',
      });
      return;
    }
    next();
  });
}
