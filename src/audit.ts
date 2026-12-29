// Secret-free structured JSONL audit log for behavioral monitoring of agent tool calls.
import { closeSync, constants, lstatSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export interface AuditEvent {
  ts: string;
  tool: string;
  outcome: 'ok' | 'denied' | 'error';
  duration_ms: number;
  access: string;
  organization?: string;
  server_id?: number;
  site_id?: number;
  operation_id?: string;
  reveal?: boolean;
  tainted?: boolean;
  reason?: string;
}

export interface AuditLogger {
  log(event: AuditEvent): void;
}

const NOOP: AuditLogger = { log: () => {} };

function safeId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

/** Extracts only non-sensitive routing metadata from tool arguments (never secrets, commands, or bodies). */
export function auditMetadata(rawArgs: unknown): Pick<AuditEvent, 'organization' | 'server_id' | 'site_id' | 'operation_id' | 'reveal'> {
  if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) return {};
  const args = rawArgs as Record<string, unknown>;
  const pathParams =
    typeof args.path_params === 'object' && args.path_params !== null && !Array.isArray(args.path_params)
      ? (args.path_params as Record<string, unknown>)
      : {};
  const organization =
    typeof args.organization === 'string' && args.organization.trim() !== ''
      ? args.organization.trim()
      : typeof pathParams.organization === 'string' && pathParams.organization.trim() !== ''
        ? pathParams.organization.trim()
        : undefined;
  const server_id = safeId(args.server_id ?? pathParams.server);
  const site_id = safeId(args.site_id ?? pathParams.site);
  const operation_id = typeof args.operation_id === 'string' && args.operation_id.trim() !== '' ? args.operation_id.trim() : undefined;
  const reveal = args.reveal === true ? true : undefined;
  return {
    ...(organization !== undefined ? { organization } : {}),
    ...(server_id !== undefined ? { server_id } : {}),
    ...(site_id !== undefined ? { site_id } : {}),
    ...(operation_id !== undefined ? { operation_id } : {}),
    ...(reveal !== undefined ? { reveal } : {}),
  };
}

export function createAuditLogger(target: string | undefined): AuditLogger {
  if (!target) return NOOP;
  if (target === 'stderr') {
    return {
      log(event) {
        process.stderr.write(`${JSON.stringify(event)}\n`);
      },
    };
  }

  let warned = false;
  const warnOnce = (message: string) => {
    if (warned) return;
    warned = true;
    process.stderr.write(`forge-mcp audit warning: ${message}\n`);
  };

  return {
    log(event) {
      let fd: number | undefined;
      try {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        try {
          const stat = lstatSync(target);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            warnOnce(`refused to write audit log to non-regular file or symlink "${target}".`);
            return;
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const flags =
          constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
        fd = openSync(target, flags, 0o600);
        writeSync(fd, `${JSON.stringify(event)}\n`, null, 'utf8');
      } catch (error) {
        warnOnce(error instanceof Error ? error.message : String(error));
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // Ignore close errors.
          }
        }
      }
    },
  };
}
