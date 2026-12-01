/**
 * Moodle teacher-app deep-link handoff.
 *
 * The Android app opens:
 *   https://mhzcis.github.io/School-notify/#/compose?handoff=<base64url(UTF-8 JSON)>
 *
 * This module only parses, validates and briefly stashes the payload. It never
 * sends SMS, never opens ConfirmSendDialog, and never writes localStorage.
 * A crafted link can at most pre-select existing students and propose a text;
 * it cannot send.
 */
import { toAsciiDigits } from './phone';

export const HANDOFF_STORAGE_KEY = 'sn_moodle_handoff_v1';
export const HANDOFF_ERROR_KEY = 'sn_moodle_handoff_error';
export const HANDOFF_EVENT = 'sn:moodle-handoff';
export const HANDOFF_TTL_MS = 30 * 60 * 1000;

export const MAX_HANDOFF_PARAM_CHARS = 10924;
export const MAX_HANDOFF_JSON_BYTES = 8192;
export const MAX_HANDOFF_IDS = 300;
export const MAX_HANDOFF_SECTION = 80;
export const MAX_HANDOFF_TEXT = 2000;

export const HANDOFF_REASONS = ['missing_assignment', 'certificate', 'reminder'] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export const HANDOFF_REASON_LABELS: Record<HandoffReason, string> = {
  missing_assignment: 'واجب غير مسلّم',
  certificate: 'شهادة',
  reminder: 'تذكير',
};

export interface HandoffPayload {
  v: 1;
  reason: HandoffReason;
  section: string;
  national_ids: string[];
  suggested_text: string;
}

export type HandoffParseError =
  | 'empty'
  | 'too_long_param'
  | 'bad_base64'
  | 'too_large'
  | 'bad_utf8'
  | 'bad_json'
  | 'not_object'
  | 'unknown_key'
  | 'missing_key'
  | 'bad_version'
  | 'bad_reason'
  | 'bad_section'
  | 'bad_text'
  | 'bad_ids'
  | 'empty_ids'
  | 'too_many_ids'
  | 'bad_id_format';

export type HandoffParseResult =
  | { ok: true; payload: HandoffPayload }
  | { ok: false; error: HandoffParseError };

export type CaptureResult = 'ok' | 'invalid' | 'none';

const ALLOWED_KEYS = new Set(['v', 'reason', 'section', 'national_ids', 'suggested_text']);
const REASON_SET = new Set<string>(HANDOFF_REASONS);
const ID_RE = /^\d{4,15}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function encodeHandoffPayload(payload: HandoffPayload): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

/** Build the live-site URL the Android app should open (no trailing padding). */
export function buildHandoffUrl(originAndPath: string, payload: HandoffPayload): string {
  const trimmed = originAndPath.replace(/#.*$/, '');
  const base = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  return `${base}#/compose?handoff=${encodeHandoffPayload(payload)}`;
}

function decodeBase64Url(param: string): Uint8Array | null {
  if (!BASE64URL_RE.test(param)) return null;
  const pad = param.length % 4 === 0 ? '' : '='.repeat(4 - (param.length % 4));
  if ((param.length + pad.length) % 4 !== 0) return null;
  try {
    const b64 = param.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function parseHandoffParam(param: string): HandoffParseResult {
  if (!param) return { ok: false, error: 'empty' };
  if (param.length > MAX_HANDOFF_PARAM_CHARS) return { ok: false, error: 'too_long_param' };
  const bytes = decodeBase64Url(param);
  if (!bytes) return { ok: false, error: 'bad_base64' };
  if (bytes.length > MAX_HANDOFF_JSON_BYTES) return { ok: false, error: 'too_large' };
  const json = decodeUtf8(bytes);
  if (json === null) return { ok: false, error: 'bad_utf8' };
  return parseHandoffJson(json);
}

export function parseHandoffJson(json: string): HandoffParseResult {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, error: 'bad_json' };
  }
  return parseHandoffValue(value);
}

export function parseHandoffValue(value: unknown): HandoffParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'not_object' };
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.some(k => FORBIDDEN_KEYS.has(k) || !ALLOWED_KEYS.has(k))) {
    return { ok: false, error: 'unknown_key' };
  }
  for (const required of ALLOWED_KEYS) {
    if (!keys.includes(required)) return { ok: false, error: 'missing_key' };
  }
  if (obj.v !== 1 || typeof obj.v !== 'number' || !Number.isInteger(obj.v)) {
    return { ok: false, error: 'bad_version' };
  }
  if (typeof obj.reason !== 'string' || !REASON_SET.has(obj.reason)) {
    return { ok: false, error: 'bad_reason' };
  }
  if (typeof obj.section !== 'string') return { ok: false, error: 'bad_section' };
  const section = obj.section.trim();
  if (!section || section.length > MAX_HANDOFF_SECTION) return { ok: false, error: 'bad_section' };
  if (typeof obj.suggested_text !== 'string') return { ok: false, error: 'bad_text' };
  const suggestedText = obj.suggested_text.trim();
  if (!suggestedText || suggestedText.length > MAX_HANDOFF_TEXT) return { ok: false, error: 'bad_text' };
  if (!Array.isArray(obj.national_ids)) return { ok: false, error: 'bad_ids' };
  if (obj.national_ids.length === 0) return { ok: false, error: 'empty_ids' };
  if (obj.national_ids.length > MAX_HANDOFF_IDS) return { ok: false, error: 'too_many_ids' };

  const nationalIds: string[] = [];
  for (const raw of obj.national_ids) {
    if (typeof raw !== 'string') return { ok: false, error: 'bad_ids' };
    const id = toAsciiDigits(raw.trim());
    if (!ID_RE.test(id)) return { ok: false, error: 'bad_id_format' };
    nationalIds.push(id);
  }

  return {
    ok: true,
    payload: {
      v: 1,
      reason: obj.reason as HandoffReason,
      section,
      national_ids: nationalIds,
      suggested_text: suggestedText,
    },
  };
}

export interface LocationLike {
  hash: string;
  pathname: string;
  search: string;
}

export interface HistoryLike {
  state: unknown;
  replaceState(data: unknown, unused: string, url: string): void;
}

function bareHomeUrl(loc: LocationLike): string {
  const path = loc.pathname || '/';
  return `${path}${loc.search || ''}`;
}

/** True when the hash is a compose handoff (has a handoff query param). */
export function readHandoffParamFromHash(hash: string): string | undefined {
  if (!hash) return undefined;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = raw.indexOf('?');
  const path = q === -1 ? raw : raw.slice(0, q);
  if (path !== '/compose') return undefined;
  if (q === -1) return undefined;
  const params = new URLSearchParams(raw.slice(q + 1));
  // undefined = not a handoff URL; empty string = present but empty (invalid).
  if (!params.has('handoff')) return undefined;
  return params.get('handoff') ?? '';
}

function storage(): Storage | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota / private mode */
  }
}

function removeKey(key: string): void {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function clearHandoff(): void {
  removeKey(HANDOFF_STORAGE_KEY);
}

export function clearHandoffError(): void {
  removeKey(HANDOFF_ERROR_KEY);
}

export function clearAllHandoff(): void {
  clearHandoff();
  clearHandoffError();
}

export function stashHandoff(payload: HandoffPayload, storedAt: number = Date.now()): void {
  writeJson(HANDOFF_STORAGE_KEY, { payload, storedAt });
  clearHandoffError();
}

export function peekHandoff(now: number = Date.now()): HandoffPayload | null {
  const s = storage();
  if (!s) return null;
  let raw: string | null;
  try {
    raw = s.getItem(HANDOFF_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { payload?: unknown; storedAt?: unknown };
    if (typeof parsed?.storedAt !== 'number' || !parsed.payload) {
      clearHandoff();
      return null;
    }
    if (now - parsed.storedAt > HANDOFF_TTL_MS) {
      clearHandoff();
      return null;
    }
    const checked = parseHandoffValue(parsed.payload);
    if (!checked.ok) {
      clearHandoff();
      return null;
    }
    return checked.payload;
  } catch {
    clearHandoff();
    return null;
  }
}

export function consumeHandoff(now: number = Date.now()): HandoffPayload | null {
  const payload = peekHandoff(now);
  clearHandoff();
  return payload;
}

export function stashHandoffError(error: HandoffParseError): void {
  clearHandoff();
  writeJson(HANDOFF_ERROR_KEY, { error, storedAt: Date.now() });
}

export function peekHandoffError(now: number = Date.now()): HandoffParseError | null {
  const s = storage();
  if (!s) return null;
  let raw: string | null;
  try {
    raw = s.getItem(HANDOFF_ERROR_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; storedAt?: unknown };
    if (typeof parsed?.error !== 'string' || typeof parsed.storedAt !== 'number') {
      clearHandoffError();
      return null;
    }
    if (now - parsed.storedAt > HANDOFF_TTL_MS) {
      clearHandoffError();
      return null;
    }
    return parsed.error as HandoffParseError;
  } catch {
    clearHandoffError();
    return null;
  }
}

export function consumeHandoffError(now: number = Date.now()): HandoffParseError | null {
  const error = peekHandoffError(now);
  clearHandoffError();
  return error;
}

export function hasPendingHandoff(now: number = Date.now()): boolean {
  return peekHandoff(now) !== null || peekHandoffError(now) !== null;
}

function dispatchHandoffEvent(ok: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(HANDOFF_EVENT, { detail: { ok } }));
  } catch {
    /* ignore */
  }
}

/**
 * Parse a compose handoff out of the URL hash, stash it (or an error code),
 * and replace the current history entry with the bare path (no hash).
 * Other hashes are left untouched.
 */
export function captureHandoffFromLocation(
  loc: LocationLike = typeof window !== 'undefined' ? window.location : { hash: '', pathname: '/', search: '' },
  hist: HistoryLike | null = typeof window !== 'undefined' ? window.history : null,
): CaptureResult {
  const param = readHandoffParamFromHash(loc.hash);
  if (param === undefined) return 'none';

  const strip = () => {
    if (!hist || typeof hist.replaceState !== 'function') return;
    try {
      hist.replaceState(hist.state, '', bareHomeUrl(loc));
    } catch {
      /* ignore */
    }
  };

  const parsed = parseHandoffParam(param);
  if (parsed.ok) {
    stashHandoff(parsed.payload);
    strip();
    dispatchHandoffEvent(true);
    return 'ok';
  } else {
    const error = 'error' in parsed ? parsed.error : 'bad_json';
    stashHandoffError(error);
    strip();
    dispatchHandoffEvent(false);
    return 'invalid';
  }
}
