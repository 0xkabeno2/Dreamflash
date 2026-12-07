/**
 * Dreamflash in-app log recorder.
 *
 * Keeps the last lines of everything the app reports (Rainbow logger, console, JS errors,
 * unhandled promise rejections, crash boundary) in MMKV so they survive a crash and can be
 * copied from Settings → Logs or from the crash screen. Self-contained on purpose: it only
 * depends on react-native and react-native-mmkv so it can be installed first thing at startup.
 */
import { Platform } from 'react-native';
import { createMMKV } from 'react-native-mmkv';

import { redactSeedPhrases } from '@/logger/redactSeedPhrases';

export type FlashLogLevel = 'debug' | 'info' | 'log' | 'warn' | 'error' | 'fatal';
export type FlashLogLine = { t: number; l: FlashLogLevel; m: string };
export type FlashCrash = { at: number; message: string; stack: string; componentStack?: string; source: string };

const MAX_LINES = 1500;
const MAX_LINE_CHARS = 4000;
const KEY_SESSION = 'session';
const KEY_PREV = 'prev_session';
const KEY_CRASH = 'last_crash';

let storage: ReturnType<typeof createMMKV> | null = null;
function getStorage() {
  if (!storage) {
    try {
      storage = createMMKV({ id: 'dreamflash-log' });
    } catch {
      storage = null;
    }
  }
  return storage;
}

let lines: FlashLogLine[] = [];
let prevLines: FlashLogLine[] = [];
let installed = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
/** Set by a mounted CrashGuard: shows the crash screen instead of letting the app close. */
let fatalHandler: ((crash: FlashCrash) => void) | null = null;

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = getStorage()?.getString(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown) {
  try {
    getStorage()?.set(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: keep the in-memory copy
  }
}

function redact(text: string) {
  return redactSeedPhrases(text).replace(/\b(0x)?[0-9a-fA-F]{64}\b/g, '[64-hex redacted]');
}

function stringify(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') return `${value.toString()}n`;
  if (value === undefined) return 'undefined';
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return `${v.toString()}n`;
      if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    });
  } catch {
    return String(value);
  }
}

function scheduleFlush(immediate: boolean) {
  if (immediate) {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    writeJSON(KEY_SESSION, lines);
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writeJSON(KEY_SESSION, lines);
  }, 1500);
}

function notify() {
  listeners.forEach(l => {
    try {
      l();
    } catch {
      // ignore listener errors
    }
  });
}

function add(level: FlashLogLevel, ...args: unknown[]) {
  try {
    let m = args.map(stringify).join(' ');
    if (m.length > MAX_LINE_CHARS) m = `${m.slice(0, MAX_LINE_CHARS)}… [+${m.length - MAX_LINE_CHARS} chars]`;
    lines.push({ t: Date.now(), l: level, m: redact(m) });
    if (lines.length > MAX_LINES) lines = lines.slice(lines.length - MAX_LINES);
    scheduleFlush(level === 'error' || level === 'fatal');
    notify();
  } catch {
    // logging must never throw
  }
}

function recordCrash(error: unknown, source: string, componentStack?: string) {
  const err = error instanceof Error ? error : new Error(stringify(error));
  const crash: FlashCrash = {
    at: Date.now(),
    message: redact(`${err.name}: ${err.message}`),
    stack: redact(err.stack || ''),
    componentStack: componentStack ? redact(componentStack) : undefined,
    source,
  };
  add('fatal', `[${source}]`, err, componentStack ? `\nComponent stack:${componentStack}` : '');
  writeJSON(KEY_CRASH, crash);
  scheduleFlush(true);
  // console.error survives the production console strip, so the crash reaches logcat too.
  try {
    console.error(`DREAMFLASH_CRASH [${source}] ${crash.message}\n${crash.stack}${componentStack ? `\n${componentStack}` : ''}`);
  } catch {
    // ignore
  }
  return crash;
}

function deviceHeader() {
  let version = '?';
  let build = '?';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const info = require('react-native-device-info');
    const DI = info.default ?? info;
    version = DI.getVersion();
    build = DI.getBuildNumber();
  } catch {
    // device info unavailable
  }
  const c = (Platform as unknown as { constants?: Record<string, unknown> }).constants || {};
  return `Dreamflash ${version} (${build}) · ${Platform.OS} ${String(Platform.Version)} · ${String(c.Brand ?? '')} ${String(c.Model ?? '')}`.trim();
}

function install() {
  if (installed) return;
  installed = true;
  // JS-thread heartbeat for the first 10 minutes: shows in Settings → Logs how late timers run
  // (a busy JS thread makes taps feel dead), then stops.
  const started = Date.now();
  let expected = started + 15_000;
  const beat = setInterval(() => {
    const now = Date.now();
    add('info', `[heartbeat] js lag ${now - expected} ms, up ${Math.round((now - started) / 1000)} s`);
    expected = now + 15_000;
    if (now - started > 600_000) clearInterval(beat);
  }, 15_000);

  prevLines = readJSON<FlashLogLine[]>(KEY_SESSION, []);
  writeJSON(KEY_PREV, prevLines);
  lines = [];
  add('info', `=== launch · ${deviceHeader()} ===`);

  // Console capture (production strips most console calls from app code, but libraries and
  // console.error still come through).
  const levels: Array<[keyof Console, FlashLogLevel]> = [
    ['log', 'log'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
    ['debug', 'debug'],
  ];
  for (const [name, level] of levels) {
    const original = (console as unknown as Record<string, (...a: unknown[]) => void>)[name as string];
    if (typeof original !== 'function') continue;
    (console as unknown as Record<string, (...a: unknown[]) => void>)[name as string] = (...a: unknown[]) => {
      const first = a[0];
      if (!(typeof first === 'string' && first.startsWith('DREAMFLASH_CRASH'))) add(level, ...a);
      original.apply(console, a);
    };
  }

  // Global JS error handler: record (synchronously) before the default handler runs.
  const EU = (global as unknown as { ErrorUtils?: { getGlobalHandler: () => (e: unknown, f?: boolean) => void; setGlobalHandler: (h: (e: unknown, f?: boolean) => void) => void } }).ErrorUtils;
  if (EU) {
    const previous = EU.getGlobalHandler();
    EU.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      if (!isFatal) {
        add('error', '[global]', error);
        previous?.(error, isFatal);
        return;
      }
      const crash = recordCrash(error, 'fatal-js');
      if (fatalHandler) {
        try {
          // Keep the app open on the crash screen so the logs can be copied.
          fatalHandler(crash);
          return;
        } catch {
          // fall through to the default handler
        }
      }
      previous?.(error, isFatal);
    });
  }

  // Unhandled promise rejections (Hermes).
  try {
    const hermes = (global as unknown as { HermesInternal?: { enablePromiseRejectionTracker?: (o: unknown) => void } }).HermesInternal;
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id: number, rejection: unknown) => add('error', '[unhandled promise]', rejection),
      onHandled: () => undefined,
    });
  } catch {
    // tracker not available
  }
}

function format(list: FlashLogLine[]) {
  return list
    .map(line => {
      const d = new Date(line.t);
      const ts = `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 23)}`;
      return `${ts} ${line.l.toUpperCase().padEnd(5)} ${line.m}`;
    })
    .join('\n');
}

export const flashLog = {
  install,
  add,
  debug: (...a: unknown[]) => add('debug', ...a),
  info: (...a: unknown[]) => add('info', ...a),
  warn: (...a: unknown[]) => add('warn', ...a),
  error: (...a: unknown[]) => add('error', ...a),
  recordCrash,
  /** Called by the Rainbow logger transport. */
  fromLogger(level: string, message: unknown, metadata?: unknown) {
    const map: Record<string, FlashLogLevel> = { debug: 'debug', info: 'info', log: 'log', warn: 'warn', error: 'error' };
    const meta = metadata && typeof metadata === 'object' && Object.keys(metadata as object).length ? metadata : undefined;
    add(map[level] ?? 'log', message, ...(meta ? [meta] : []));
  },
  getLines: () => lines,
  setFatalHandler(handler: ((crash: FlashCrash) => void) | null) {
    fatalHandler = handler;
  },
  getLastCrash: () => readJSON<FlashCrash | null>(KEY_CRASH, null),
  clearLastCrash: () => {
    try {
      getStorage()?.remove(KEY_CRASH);
    } catch {
      // ignore
    }
  },
  clear: () => {
    lines = [];
    prevLines = [];
    writeJSON(KEY_SESSION, []);
    writeJSON(KEY_PREV, []);
    notify();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Full report: last crash, this session, previous session. */
  getReport(): string {
    const crash = readJSON<FlashCrash | null>(KEY_CRASH, null);
    const parts = [`Dreamflash log report · ${new Date().toISOString()}`, deviceHeader()];
    if (crash) {
      parts.push(
        '',
        `### LAST CRASH (${new Date(crash.at).toISOString()}, ${crash.source})`,
        crash.message,
        crash.stack,
        crash.componentStack ? `Component stack:${crash.componentStack}` : ''
      );
    }
    parts.push('', `### THIS SESSION (${lines.length} lines)`, format(lines));
    if (prevLines.length) parts.push('', `### PREVIOUS SESSION (${prevLines.length} lines)`, format(prevLines));
    return parts.join('\n');
  },
};
