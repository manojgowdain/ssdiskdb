/**
 * The SSDiskDB service layer: the one place a transport (HTTP RPC, gRPC,
 * the CLI control channel, the dashboard) turns a method name and an
 * argument list into a database call. The operation catalog decides which
 * methods exist, which only read, and which need confirmation.
 */
import { getAdminOperation, getDataOperation } from "./operation-catalog.ts";
import type { SSDiskDBClient } from "./index.ts";

/** A request the service refuses; `status` is the HTTP status it maps to. */
export class OperationError extends Error {
  readonly status: 400 | 403;

  constructor(message: string, status: 400 | 403) {
    super(message);
    this.name = "OperationError";
    this.status = status;
  }
}

export interface CallOptions {
  /** Refuse operations that change data (junior dashboard accounts). */
  readOnly?: boolean;
  /** Refuse destructive operations unless `confirmed` is true (CLI, dashboard). */
  requireConfirmation?: boolean;
  confirmed?: boolean;
}

/**
 * Validates and runs one catalog operation on `target`. `target` decides the
 * scope: pass a namespaced client for remote callers.
 */
export async function callOperation(
  target: SSDiskDBClient,
  method: unknown,
  args: unknown,
  options: CallOptions = {}
): Promise<unknown> {
  const operation = typeof method === "string" ? getDataOperation(method) : undefined;
  if (!operation) throw new OperationError(`Unknown operation: ${String(method)}`, 400);
  if (!Array.isArray(args)) throw new OperationError("Arguments must be a JSON array", 400);
  if (options.readOnly && !operation.readOnly) {
    throw new OperationError(`${operation.name} is not allowed for read-only accounts`, 403);
  }
  if (options.requireConfirmation && operation.requiresConfirmation && options.confirmed !== true) {
    throw new OperationError(`${operation.name} requires confirmation`, 400);
  }
  return (target as any)[operation.name](...args);
}

/** HTTP status for an error thrown by {@link callOperation} or the operation itself. */
export function statusForError(error: unknown): number {
  if (error instanceof OperationError) return error.status;
  if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) return 400;
  return 500;
}

/** The view of a local database that transports should call; see `DatabaseCore.direct()`. */
export function transportTarget(client: SSDiskDBClient): SSDiskDBClient {
  const direct = (client as any)?.direct;
  return typeof direct === "function" ? direct.call(client) : client;
}

/** Runs one maintenance operation on a local database (control channel and CLI only). */
export async function callAdminOperation(target: unknown, method: unknown, args: unknown, confirmed = false): Promise<unknown> {
  const operation = typeof method === "string" ? getAdminOperation(method) : undefined;
  if (!operation) throw new OperationError(`Unknown maintenance operation: ${String(method)}`, 400);
  if (!Array.isArray(args)) throw new OperationError("Arguments must be a JSON array", 400);
  if (operation.requiresConfirmation && !confirmed) throw new OperationError(`${operation.name} requires confirmation`, 400);
  const fn = (target as any)?.[operation.name];
  if (typeof fn !== "function") throw new OperationError(`${operation.name} is only available on a local database`, 400);
  return fn.apply(target, args);
}
