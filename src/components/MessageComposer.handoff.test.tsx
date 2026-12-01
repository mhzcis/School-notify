// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/supabase', () => ({ invokeSmsFunction: vi.fn() }));
vi.mock('../lib/smsProxy', async (orig) => {
  const real = await orig<typeof import('../lib/smsProxy')>();
  return { ...real, pollMessageStatus: vi.fn(async () => new Map()) };
});

import MessageComposer from './MessageComposer';
import { fakeStudent } from '../test/fixtures';
import {
  HANDOFF_EVENT,
  clearAllHandoff,
  stashHandoff,
  stashHandoffError,
  type HandoffPayload,
} from '../lib/handoff';
import type { Student } from '../types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Fake fixtures only — never real student data.
const students: Student[] = [
  fakeStudent(1, { grade: 'رابع', section: 'رابع 1' }),
  fakeStudent(2, { grade: 'رابع', section: 'رابع 1' }),
  fakeStudent(3, { grade: 'رابع', section: 'رابع 2' }),
];

const payload = (over: Partial<HandoffPayload> = {}): HandoffPayload => ({
  v: 1,
  reason: 'missing_assignment',
  section: 'رابع 1',
  national_ids: ['1000000001', '1000000003', '1999999999'],
  suggested_text: 'نص مقترح تجريبي للواجب',
  ...over,
});

let container: HTMLDivElement;
let root: Root;
const onSendImmediate = vi.fn();
const onScheduleMessage = vi.fn();

function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <MessageComposer
        students={students}
        templates={[]}
        onSendImmediate={onSendImmediate}
        onScheduleMessage={onScheduleMessage}
        schoolName="مدرسة تجريبية"
        onUpdateSchoolName={() => {}}
      />,
    );
  });
}

const $ = (sel: string) => container.querySelector(sel) as HTMLElement | null;
const $$ = (sel: string) => Array.from(container.querySelectorAll(sel));
const click = (sel: string) => act(() => { ($(sel) as HTMLButtonElement).click(); });

beforeEach(() => {
  onSendImmediate.mockReset();
  onScheduleMessage.mockReset();
  clearAllHandoff();
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem('sn_use_cloud_gateway', 'true');
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  clearAllHandoff();
  sessionStorage.clear();
  localStorage.clear();
});

describe('MessageComposer Moodle handoff', () => {
  it('shows the banner, lists unmatched IDs, warns on section mismatch, and does not auto-fill or auto-send', () => {
    stashHandoff(payload());
    render();

    expect($('#handoff-banner')).not.toBeNull();
    expect($('#handoff-banner')!.textContent).toContain('وصلت قائمة من تطبيق المودل (واجب غير مسلّم)');
    expect($('#handoff-banner')!.textContent).toContain('شعبة رابع 1');
    expect($('#handoff-banner')!.textContent).toContain('لم يُرسل أي شيء');

    const unmatched = $$('#handoff-unmatched-ids li').map(li => li.textContent);
    expect(unmatched).toEqual(['1999999999']);

    expect($('#handoff-section-mismatch')!.textContent).toContain('1');
    expect($('#handoff-section-mismatch')!.textContent).toContain('رابع 1');
    expect($('#handoff-section-mismatch')!.textContent).toContain('ما زالوا محددين');

    // Matching students (including the other-section one) are ticked; the unknown ID is not.
    expect($('[data-student-id="1000000001"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000003"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000002"]')!.getAttribute('data-selected')).toBe('false');

    // Suggested text is shown but not written into the composer until accepted.
    expect($('#handoff-suggested-text')!.textContent).toContain('نص مقترح تجريبي للواجب');
    expect(($('#message-body-composer') as HTMLTextAreaElement).value).toBe('');
    expect($('#handoff-accept-text')).not.toBeNull();
    expect($('#handoff-dismiss-text')).not.toBeNull();

    expect($('#confirm-send-dialog')).toBeNull();
    expect(onSendImmediate).not.toHaveBeenCalled();
    expect(onScheduleMessage).not.toHaveBeenCalled();
  });

  it('fills the message only after قبول النص المقترح, and dismiss leaves the box empty', () => {
    stashHandoff(payload());
    render();
    expect(($('#message-body-composer') as HTMLTextAreaElement).value).toBe('');
    click('#handoff-accept-text');
    expect(($('#message-body-composer') as HTMLTextAreaElement).value).toBe('نص مقترح تجريبي للواجب');
    expect($('#handoff-accept-text')).toBeNull();
    expect($('#confirm-send-dialog')).toBeNull();
    expect(onSendImmediate).not.toHaveBeenCalled();
  });

  it('does not change an existing selection until he chooses replace or add', () => {
    render();
    act(() => { ($('[data-student-id="1000000002"]') as HTMLElement).click(); });
    expect($('[data-student-id="1000000002"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000001"]')!.getAttribute('data-selected')).toBe('false');

    stashHandoff(payload());
    act(() => { window.dispatchEvent(new CustomEvent(HANDOFF_EVENT)); });

    expect($('#handoff-banner')).not.toBeNull();
    expect($('#handoff-replace-selection')).not.toBeNull();
    expect($('#handoff-add-selection')).not.toBeNull();
    // Unchanged until a choice.
    expect($('[data-student-id="1000000002"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000001"]')!.getAttribute('data-selected')).toBe('false');
    expect($('[data-student-id="1000000003"]')!.getAttribute('data-selected')).toBe('false');
    expect(($('#message-body-composer') as HTMLTextAreaElement).value).toBe('');

    click('#handoff-add-selection');
    expect($('[data-student-id="1000000002"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000001"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000003"]')!.getAttribute('data-selected')).toBe('true');

    // Reset and test replace: re-stash a fresh payload after dismissing? Banner already applied.
    // Re-render a clean composer and use replace instead.
  });

  it('replace overwrites the existing selection when chosen', () => {
    render();
    act(() => { ($('[data-student-id="1000000002"]') as HTMLElement).click(); });
    stashHandoff(payload());
    act(() => { window.dispatchEvent(new CustomEvent(HANDOFF_EVENT)); });
    click('#handoff-replace-selection');
    expect($('[data-student-id="1000000002"]')!.getAttribute('data-selected')).toBe('false');
    expect($('[data-student-id="1000000001"]')!.getAttribute('data-selected')).toBe('true');
    expect($('[data-student-id="1000000003"]')!.getAttribute('data-selected')).toBe('true');
  });

  it('shows an error banner for an invalid captured link and still does not send', () => {
    stashHandoffError('bad_base64');
    render();
    expect($('#handoff-banner')!.textContent).toContain('رابط التطبيق غير صالح أو منتهي');
    expect($('#confirm-send-dialog')).toBeNull();
    expect(onSendImmediate).not.toHaveBeenCalled();
  });

  it('the only send path is still ConfirmSendDialog after a handoff is accepted', () => {
    stashHandoff(payload());
    render();
    click('#handoff-accept-text');
    act(() => {
      ($('#campaign-composer-form') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    expect($('#confirm-send-dialog')).not.toBeNull();
    expect(onSendImmediate).not.toHaveBeenCalled();
    expect(onScheduleMessage).not.toHaveBeenCalled();
  });
});
