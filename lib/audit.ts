import { prisma } from './prisma';

export interface AuditLogParams {
  actorId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'twofactorsecret',
  'secret',
  'renewalauthcode',
  'token',
  'challengetoken',
  'code',
  'authorizationcode',
  'rawtoken',
  'plainsecret',
  'apikey',
  'refreshtoken',
  'accesstoken',
  'bookingcode',
]);

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const MAX_STRING_LENGTH = 512;
const MAX_DEPTH = 6;

/**
 * Neutralizes untrusted strings before they are persisted in the audit trail.
 * Removes C0 control characters (including CR/LF/tab) so metadata cannot forge
 * additional log lines or embed terminal escape sequences when the record is
 * later displayed in a log viewer or terminal, and caps length so a single
 * field cannot bloat or truncate a structured log record.
 */
function sanitizeString(value: string): string {
  return value.replace(CONTROL_CHARS, '').replace(/[\r\n\t]+/g, ' ').slice(0, MAX_STRING_LENGTH);
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return sanitizeString(value);
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => sanitizeValue(entry, depth + 1));
  }

  const clone: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) continue;
    clone[sanitizeString(key)] = sanitizeValue(entry, depth + 1);
  }
  return clone;
}

function redact(obj: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!obj) return obj;
  return sanitizeValue(obj) as Record<string, unknown>;
}

/**
 * Persists an audit log or security event.
 * Audit logging must never fail the calling request.
 */
export async function writeAudit(params: AuditLogParams) {
  try {
    if (!prisma?.auditLog?.create) {
      return;
    }
    const targetType = params.targetType ?? params.action.split('.')[0];
    await prisma.auditLog.create({
      data: {
        actorId: params.actorId ?? null,
        action: params.action,
        targetType,
        targetId: params.targetId ?? null,
        metadata: redact(params.metadata) as any,
      },
    });
  } catch (err) {
    // Non-fatal: log error to stderr without interrupting business transaction
    console.error(`Failed to write audit log for action=${params.action}`, err);
  }
}

/**
 * Fail-closed audit for sensitive operations (PII export, permission
 * changes, admin creation, email change): if the audit record cannot be
 * persisted, the operation must not silently succeed unaudited.
 */
export async function writeAuditStrict(params: AuditLogParams): Promise<void> {
  const targetType = params.targetType ?? params.action.split('.')[0];
  await prisma.auditLog.create({
    data: {
      actorId: params.actorId ?? null,
      action: params.action,
      targetType,
      targetId: params.targetId ?? null,
      metadata: redact(params.metadata) as any,
    },
  });
}
