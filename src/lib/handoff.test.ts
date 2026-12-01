// @vitest-environment jsdom
/**
 * Parser, stash and URL-capture tests for the Moodle deep-link handoff.
 * Fake fixtures only — no real student data.
 *
 * A crafted link can at most pre-select existing students and propose a text;
 * this module has no send path and cannot open ConfirmSendDialog.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchStudentsByNationalIds } from './nationalIds';
import { fakeStudent, fakeStudents } from '../test/fixtures';
import {
  HANDOFF_ERROR_KEY,
  HANDOFF_EVENT,
  HANDOFF_STORAGE_KEY,
  HANDOFF_TTL_MS,
  MAX_HANDOFF_IDS,
  MAX_HANDOFF_JSON_BYTES,
  MAX_HANDOFF_PARAM_CHARS,
  MAX_HANDOFF_TEXT,
  buildHandoffUrl,
  bytesToBase64Url,
  captureHandoffFromLocation,
  clearAllHandoff,
  consumeHandoff,
  consumeHandoffError,
  encodeHandoffPayload,
  hasPendingHandoff,
  parseHandoffJson,
  parseHandoffParam,
  peekHandoff,
  peekHandoffError,
  readHandoffParamFromHash,
  stashHandoff,
  type HistoryLike,
  type HandoffParseError,
  type HandoffPayload,
  type LocationLike,
} from './handoff';

const valid = (): HandoffPayload => ({
  v: 1,
  reason: 'reminder',
  section: 'رابع 1',
  national_ids: ['1000000001', '1000000002'],
  suggested_text: 'تذكير تجريبي لأولياء الأمور',
});

function b64(json: string): string {
  return bytesToBase64Url(new TextEncoder().encode(json));
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
});

describe('parseHandoffParam / parseHandoffJson', () => {
  it('accepts a valid payload, with or without base64url padding, and normalises Arabic-Indic digits', () => {
    const payload = valid();
    const encoded = encodeHandoffPayload(payload);
    expect(parseHandoffParam(encoded)).toEqual({ ok: true, payload });
    const pad = encoded.length % 4 === 0 ? '' : '='.repeat(4 - (encoded.length % 4));
    expect(parseHandoffParam(encoded + pad)).toEqual({ ok: true, payload });

    const arabic = { ...payload, national_ids: ['١٠٠٠٠٠٠٠٠١'] };
    const r = parseHandoffParam(encodeHandoffPayload(arabic));
    expect(r).toEqual({ ok: true, payload: { ...payload, national_ids: ['1000000001'] } });
  });

  it('rejects every invalid shape, size, key, version, and ID format', () => {
    const base = valid();
    const cases: Array<[string, string, HandoffParseError]> = [
      ['empty param', '', 'empty'],
      ['oversized param', 'A'.repeat(MAX_HANDOFF_PARAM_CHARS + 1), 'too_long_param'],
      ['invalid charset', '!!!not-b64!!!', 'bad_base64'],
      ['standard base64 plus', b64(JSON.stringify(base)).replace(/-/g, '+').replace(/_/g, '/').includes('+')
        ? b64(JSON.stringify(base)).replace(/-/g, '+')
        : 'abc+defg', 'bad_base64'],
      ['invalid JSON', b64('{not json'), 'bad_json'],
      ['array root', b64('[]'), 'not_object'],
      ['primitive root', b64('"x"'), 'not_object'],
      ['null root', b64('null'), 'not_object'],
      ['v as string', b64(JSON.stringify({ ...base, v: '1' })), 'bad_version'],
      ['v is 2', b64(JSON.stringify({ ...base, v: 2 })), 'bad_version'],
      ['v is 1.5', b64(JSON.stringify({ ...base, v: 1.5 })), 'bad_version'],
      ['unknown key', b64(JSON.stringify({ ...base, extra: true })), 'unknown_key'],
      ['missing reason', b64(JSON.stringify({ v: 1, section: 'رابع 1', national_ids: ['1000000001'], suggested_text: 'نص' })), 'missing_key'],
      ['bad reason', b64(JSON.stringify({ ...base, reason: 'other' })), 'bad_reason'],
      ['empty section', b64(JSON.stringify({ ...base, section: '   ' })), 'bad_section'],
      ['long section', b64(JSON.stringify({ ...base, section: 'س'.repeat(81) })), 'bad_section'],
      ['empty text', b64(JSON.stringify({ ...base, suggested_text: '  ' })), 'bad_text'],
      ['long text', b64(JSON.stringify({ ...base, suggested_text: 'ن'.repeat(MAX_HANDOFF_TEXT + 1) })), 'bad_text'],
      ['ids as numbers', b64(JSON.stringify({ ...base, national_ids: [1000000001] })), 'bad_ids'],
      ['ids not array', b64(JSON.stringify({ ...base, national_ids: '1000000001' })), 'bad_ids'],
      ['empty ids', b64(JSON.stringify({ ...base, national_ids: [] })), 'empty_ids'],
      ['too many ids', b64(JSON.stringify({ ...base, national_ids: Array.from({ length: MAX_HANDOFF_IDS + 1 }, (_, i) => String(1000000000 + i)) })), 'too_many_ids'],
      ['3-digit id', b64(JSON.stringify({ ...base, national_ids: ['123'] })), 'bad_id_format'],
      ['16-digit id', b64(JSON.stringify({ ...base, national_ids: ['1234567890123456'] })), 'bad_id_format'],
      ['non-digit id', b64(JSON.stringify({ ...base, national_ids: ['ABCD1234'] })), 'bad_id_format'],
    ];

    for (const [label, param, error] of cases) {
      const r = parseHandoffParam(param);
      expect(r.ok, label).toBe(false);
      if (r.ok || !('error' in r)) throw new Error(`${label}: expected rejection`);
      expect(r.error, label).toBe(error);
    }
  });

  it('rejects a __proto__ or constructor own key', () => {
    const proto = parseHandoffJson('{"v":1,"reason":"reminder","section":"رابع 1","national_ids":["1000000001"],"suggested_text":"نص","__proto__":{"x":1}}');
    expect(proto).toEqual({ ok: false, error: 'unknown_key' });
    const ctor = parseHandoffJson('{"v":1,"reason":"reminder","section":"رابع 1","national_ids":["1000000001"],"suggested_text":"نص","constructor":{}}');
    expect(ctor).toEqual({ ok: false, error: 'unknown_key' });
  });

  it('rejects decoded JSON larger than 8 KB', () => {
    // Keep the base64url param under the char cap so the byte-size check is what fails.
    const json = 'x'.repeat(MAX_HANDOFF_JSON_BYTES + 1);
    expect(new TextEncoder().encode(json).length).toBe(MAX_HANDOFF_JSON_BYTES + 1);
    const param = b64(json);
    expect(param.length).toBeLessThanOrEqual(MAX_HANDOFF_PARAM_CHARS);
    expect(parseHandoffParam(param)).toEqual({ ok: false, error: 'too_large' });
  });

  it('rejects invalid UTF-8 bytes', () => {
    expect(parseHandoffParam(bytesToBase64Url(new Uint8Array([0xff, 0xfe, 0xfd])))).toEqual({ ok: false, error: 'bad_utf8' });
  });
});

describe('matchStudentsByNationalIds on a stashed payload', () => {
  it('selects known fake IDs, reports unknown and duplicate IDs, and matches idNumber', () => {
    const students = [
      ...fakeStudents(3),
      fakeStudent(9, { id: 'SID-9', idNumber: '2000000009' }),
    ];
    const r = matchStudentsByNationalIds(students, ['1000000001', '1999999999', '1000000001', '2000000009']);
    expect(r.matchedIds).toEqual(['1000000001', 'SID-9']);
    expect(r.unknownIds).toEqual(['1999999999']);
    expect(r.duplicateIds).toEqual(['1000000001']);
  });
});

describe('sessionStorage stash, login survival, and TTL', () => {
  it('survives a later peek (login redirect) and consume clears it; never writes localStorage', () => {
    const payload = valid();
    stashHandoff(payload);
    expect(localStorage.getItem(HANDOFF_STORAGE_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
    // Simulate AuthGate finishing after sign-in in the same tab.
    expect(peekHandoff()).toEqual(payload);
    expect(hasPendingHandoff()).toBe(true);
    expect(consumeHandoff()).toEqual(payload);
    expect(peekHandoff()).toBeNull();
    expect(sessionStorage.getItem(HANDOFF_STORAGE_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('ignores and clears a stash older than 30 minutes', () => {
    const now = 1_700_000_000_000;
    stashHandoff(valid(), now);
    expect(peekHandoff(now + HANDOFF_TTL_MS)).toEqual(valid());
    stashHandoff(valid(), now);
    expect(peekHandoff(now + HANDOFF_TTL_MS + 1)).toBeNull();
    expect(sessionStorage.getItem(HANDOFF_STORAGE_KEY)).toBeNull();
  });

  it('a new invalid link clears a previous valid stash', () => {
    stashHandoff(valid());
    const loc: LocationLike = { hash: '#/compose?handoff=!!!', pathname: '/School-notify/', search: '' };
    const hist = fakeHistory(loc);
    expect(captureHandoffFromLocation(loc, hist)).toBe('invalid');
    expect(peekHandoff()).toBeNull();
    expect(peekHandoffError()).toBe('bad_base64');
    expect(consumeHandoffError()).toBe('bad_base64');
    expect(peekHandoffError()).toBeNull();
  });
});

function fakeHistory(loc: LocationLike): HistoryLike & { urls: string[]; replaced: number } {
  const h = {
    state: null as unknown,
    urls: [] as string[],
    replaced: 0,
    replaceState(_data: unknown, _unused: string, url: string) {
      h.replaced += 1;
      h.urls.push(url);
      loc.hash = '';
    },
  };
  return h;
}

describe('captureHandoffFromLocation', () => {
  it('stashes a valid handoff and replaceStates to the bare path with no hash', () => {
    const payload = valid();
    const hash = `#/compose?handoff=${encodeHandoffPayload(payload)}`;
    const loc: LocationLike = { hash, pathname: '/School-notify/', search: '' };
    const hist = fakeHistory(loc);
    const events: unknown[] = [];
    const onEvt = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener(HANDOFF_EVENT, onEvt);
    expect(captureHandoffFromLocation(loc, hist)).toBe('ok');
    window.removeEventListener(HANDOFF_EVENT, onEvt);
    expect(peekHandoff()).toEqual(payload);
    expect(hist.replaced).toBe(1);
    expect(hist.urls).toEqual(['/School-notify/']);
    expect(loc.hash).toBe('');
    expect(events).toEqual([{ ok: true }]);
  });

  it('leaves an unrelated hash and any existing stash alone', () => {
    stashHandoff(valid());
    const loc: LocationLike = { hash: '#/help', pathname: '/School-notify/', search: '' };
    const hist = fakeHistory(loc);
    expect(captureHandoffFromLocation(loc, hist)).toBe('none');
    expect(hist.replaced).toBe(0);
    expect(loc.hash).toBe('#/help');
    expect(peekHandoff()).toEqual(valid());
  });

  it('treats #/compose without a handoff param as none', () => {
    const loc: LocationLike = { hash: '#/compose', pathname: '/School-notify/', search: '' };
    const hist = fakeHistory(loc);
    expect(captureHandoffFromLocation(loc, hist)).toBe('none');
    expect(hist.replaced).toBe(0);
  });

  it('strips an invalid handoff from the address bar too', () => {
    const loc: LocationLike = { hash: '#/compose?handoff=not_base64', pathname: '/School-notify/', search: '?x=1' };
    const hist = fakeHistory(loc);
    expect(captureHandoffFromLocation(loc, hist)).toBe('invalid');
    expect(hist.urls).toEqual(['/School-notify/?x=1']);
  });
});

describe('readHandoffParamFromHash / buildHandoffUrl', () => {
  it('reads the param out of the agreed hash shape', () => {
    const payload = valid();
    const url = buildHandoffUrl('https://mhzcis.github.io/School-notify', payload);
    expect(url.startsWith('https://mhzcis.github.io/School-notify/#/compose?handoff=')).toBe(true);
    const hash = url.slice(url.indexOf('#'));
    expect(readHandoffParamFromHash(hash)).toBe(encodeHandoffPayload(payload));
  });
});

describe('clearAllHandoff', () => {
  it('removes both keys', () => {
    stashHandoff(valid());
    clearAllHandoff();
    expect(hasPendingHandoff()).toBe(false);
    expect(sessionStorage.getItem(HANDOFF_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(HANDOFF_ERROR_KEY)).toBeNull();
  });
});
