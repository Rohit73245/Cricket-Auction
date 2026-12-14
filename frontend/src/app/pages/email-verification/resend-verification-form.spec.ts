import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ResendVerificationWorkflowService,
  RESEND_VERIFICATION_MESSAGE,
  type ResendVerificationResult,
} from '../../auth/services/resend-verification-workflow.service';

import {
  ResendVerificationForm,
} from './resend-verification-form';

function setup(initialCooldown = 0) {
  let cooldown = initialCooldown;
  let pending = false;

  const workflow = {
    isPending: vi.fn(() => pending),

    remainingCooldownSeconds:
      vi.fn(() => cooldown),

    resend: vi.fn(
      async (): Promise<ResendVerificationResult> => {
        cooldown = 60;
        return { kind: 'ACCEPTED' };
      },
    ),
  };

  TestBed.configureTestingModule({
    imports: [ResendVerificationForm],
    providers: [
      {
        provide: ResendVerificationWorkflowService,
        useValue: workflow,
      },
    ],
  });

  const fixture =
    TestBed.createComponent(ResendVerificationForm);

  fixture.detectChanges();

  return {
    fixture,
    component: fixture.componentInstance,
    workflow,
    setCooldown: (value: number) => {
      cooldown = value;
    },
    setPending: (value: boolean) => {
      pending = value;
    },
  };
}

function submitEvent(): Event {
  return new Event('submit', {
    cancelable: true,
  });
}

describe('ResendVerificationForm', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('renders an accessible email form', () => {
    const { fixture } = setup();

    const input =
      fixture.nativeElement.querySelector('input');

    expect(input.type).toBe('email');
    expect(input.id).toBe('resend-email');

    expect(
      fixture.nativeElement.querySelector('label')
        .htmlFor,
    ).toBe(input.id);
  });

  it('updates email from input events', () => {
    const { fixture, component } = setup();

    const input =
      fixture.nativeElement.querySelector('input');

    input.value = 'player@example.com';
    input.dispatchEvent(new Event('input'));

    expect(component.email())
      .toBe('player@example.com');
  });

  it.each([
    '',
    'invalid',
    'player@',
    'player@example',
  ])('rejects invalid email %s', async email => {
    const { component, workflow } = setup();

    component.email.set(email);

    await component.submit(submitEvent());

    expect(component.invalidEmail()).toBe(true);
    expect(workflow.resend).not.toHaveBeenCalled();
  });

  it('prevents native form submission', async () => {
    const { component } = setup();

    const event = submitEvent();

    await component.submit(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('submits valid email and displays generic confirmation', async () => {
    const { component, workflow, fixture } = setup();

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    fixture.detectChanges();

    expect(workflow.resend)
      .toHaveBeenCalledExactlyOnceWith(
        'player@example.com',
      );

    expect(component.message())
      .toBe(RESEND_VERIFICATION_MESSAGE);

    expect(component.cooldown()).toBe(60);

    expect(
      fixture.nativeElement.querySelector('button')
        .disabled,
    ).toBe(true);
  });

  it('renders generic confirmation without asserting email delivery', async () => {
    const { fixture, component } = setup();

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    fixture.detectChanges();

    const feedback =
      fixture.nativeElement.querySelector('#resend-feedback');

    expect(feedback.textContent).toContain('Request received');
    expect(feedback.textContent).toContain(
      RESEND_VERIFICATION_MESSAGE,
    );
    expect(feedback.textContent).toContain('spam folder');
    expect(feedback.classList.contains('resend-confirmation'))
      .toBe(true);
    expect(feedback.textContent).not.toContain('player@example.com');
  });

  it('does not display confirmation for an unconfirmed request', async () => {
    const { fixture, component, workflow } = setup();

    workflow.resend.mockResolvedValue({
      kind: 'UNCONFIRMED',
    });

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    fixture.detectChanges();

    const feedback =
      fixture.nativeElement.querySelector('#resend-feedback');

    expect(feedback.textContent).not.toContain('Request received');
    expect(feedback.classList.contains('resend-confirmation'))
      .toBe(false);
  });

  it('respects an existing shared cooldown', async () => {
    const { component, workflow } = setup(35);

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    expect(component.cooldown()).toBe(35);
    expect(workflow.resend).not.toHaveBeenCalled();
  });

  it('respects a pending request from another consumer', async () => {
    const {
      component,
      workflow,
      setPending,
    } = setup();

    setPending(true);
    component.email.set('player@example.com');

    await component.submit(submitEvent());

    expect(component.pending()).toBe(true);
    expect(workflow.resend).not.toHaveBeenCalled();
  });

  it('allows explicit submission after cooldown expires', async () => {
    const {
      component,
      workflow,
      setCooldown,
    } = setup(30);

    component.email.set('player@example.com');

    setCooldown(0);

    await component.submit(submitEvent());

    expect(workflow.resend).toHaveBeenCalledTimes(1);
  });

  it.each([
    'RATE_LIMITED',
    'UNAVAILABLE',
    'INVALID_RESPONSE',
    'UNCONFIRMED',
    'BUSY',
    'COOLDOWN',
  ] as const)('displays safe feedback for %s', async kind => {
    const { component, workflow } = setup();

    workflow.resend.mockResolvedValue({ kind });

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    expect(component.outcome()).toBe(kind);
    expect(component.message()).not.toBe('');
    expect(component.message())
      .not.toBe(RESEND_VERIFICATION_MESSAGE);
  });

  it('does not expose unexpected transport errors', async () => {
    const { component, workflow } = setup();

    workflow.resend.mockRejectedValue(
      new Error('Private account information'),
    );

    component.email.set('player@example.com');

    await component.submit(submitEvent());

    expect(component.outcome()).toBe('UNCONFIRMED');

    expect(component.message())
      .not.toContain('Private account information');
  });

  it('does not update the destroyed form after a response', async () => {
    const { fixture, component, workflow } = setup();

    let resolve!: (
      result: ResendVerificationResult,
    ) => void;

    workflow.resend.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    component.email.set('player@example.com');

    const submission =
      component.submit(submitEvent());

    fixture.destroy();

    resolve({ kind: 'ACCEPTED' });

    await submission;

    expect(component.outcome()).toBeNull();
  });
});
