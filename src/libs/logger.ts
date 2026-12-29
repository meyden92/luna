import { AsyncLocalStorage } from 'node:async_hooks';

// Server only: browser code logs with `console`.

type Level = 'debug' | 'info' | 'warn' | 'error';

/** Extra fields of a line. An `Error` value is written with its stack and cause. */
type LogFields = Record<string, unknown>;

/** What every line logged inside a `withLogContext` callback carries. */
type LogContext = { requestId?: string; task?: string };

// On globalThis because Nitro plugins and routes load separate instances of this
// module, and an object created by one (the TaskManager) logs for both.
const registry = globalThis as typeof globalThis & { __lunashareLogContext?: AsyncLocalStorage<LogContext> };
registry.__lunashareLogContext ??= new AsyncLocalStorage();
const context = registry.__lunashareLogContext;

/** Runs `callback`, and everything it starts, with `value` on each of its log lines instead of the surrounding context. */
export function withLogContext<T>(value: LogContext, callback: () => T): T {
  return context.run(value, callback);
}

/** Binds `callback` to the current log context, for work a queue starts later from somewhere else. */
export function keepLogContext<T>(callback: () => T): () => T {
  const value = context.getStore() ?? {};
  return () => context.run(value, callback);
}

/** JSON drops an `Error`'s own properties, because they are not enumerable. */
function plain(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const { code } = value as { code?: unknown };
  return { name: value.name, message: value.message, code, stack: value.stack, cause: value.cause };
}

function line(level: Level, scope: string, message: string, fields: LogFields): string {
  return JSON.stringify({ time: new Date().toISOString(), level, scope, message, ...context.getStore(), ...fields }, plain);
}

function write(level: Level, scope: string, message: string, fields: LogFields = {}): void {
  if (process.env.NODE_ENV === 'production') {
    console[level](line(level, scope, message, fields));
    return;
  }
  const details = { ...context.getStore(), ...fields };
  console[level](`[${scope}] ${message}`, ...(Object.keys(details).length > 0 ? [details] : []));
}

/**
 * The server's logger; `scope` names the area a line comes from. Production
 * writes one JSON object per line. Keep messages constant and put ids and
 * errors into the fields.
 */
export function createLogger(scope: string) {
  return {
    debug: (message: string, fields?: LogFields) => write('debug', scope, message, fields),
    info: (message: string, fields?: LogFields) => write('info', scope, message, fields),
    warn: (message: string, fields?: LogFields) => write('warn', scope, message, fields),
    error: (message: string, fields?: LogFields) => write('error', scope, message, fields),
  };
}
