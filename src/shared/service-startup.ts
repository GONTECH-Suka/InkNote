// Startup diagnostics cross the process boundary as fixed codes, never raw paths or stacks.
const codes = new Set([
  'WORKSPACE_IDENTITY_INVALID', 'WORKSPACE_IDENTITY_MISSING', 'WORKSPACE_REUSE_CHANGED', 'WORKSPACE_METADATA_MISSING', 'WORKSPACE_COPY_CONFLICT', 'WORKSPACE_LOCATION_INVALID', 'WORKSPACE_DISCONNECTED',
  'WORKSPACE_TARGET_NOT_EMPTY', 'WORKSPACE_TARGET_REGISTERED', 'BACKUP_INVALID', 'BACKUP_NOT_COMPATIBLE', 'BACKUP_INCOMPLETE',
  'COPY_VERIFICATION_FAILED',
  'LIBRARY_NOT_COMPATIBLE', 'LIBRARY_DATABASE_MISSING', 'SCHEMA_TOO_NEW', 'PATH_NOT_ALLOWED',
  'ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'ENOTDIR', 'EEXIST', 'EROFS', 'EIO',
  'SQLITE_CANTOPEN', 'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CORRUPT', 'SQLITE_NOTADB',
  'SQLITE_READONLY', 'SQLITE_FULL', 'SQLITE_IOERR', 'SERVICE_START_TIMEOUT', 'SERVICE_EXITED',
  'SERVICE_MODULE_LOAD_FAILED', 'LIBRARY_OPEN_FAILED',
]);

export function serviceStartupCode(cause: unknown, fallback = 'LIBRARY_OPEN_FAILED'): string {
  if (typeof cause !== 'object' || cause === null) return fallback;
  const { code, message } = cause as { code?: unknown; message?: unknown };
  if (typeof code === 'string' && codes.has(code)) return code;
  return typeof message === 'string' && codes.has(message) ? message : fallback;
}
