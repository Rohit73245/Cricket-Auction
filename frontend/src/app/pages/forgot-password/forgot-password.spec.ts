import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ForgotPasswordWorkflowService,
  FORGOT_PASSWORD_MESSAGE,
  type ForgotPasswordResult,
} from '../../auth/services/forgot-password-workflow.service';

import { ForgotPassword } from './forgot-password';

const EMAIL = 'player@example.com';

function setup(initialCooldown = 0) {
  let cooldown = initialCooldown;
  let pending = false;

  const workflow = {
    isPending: vi.fn(() => pending),

    remainingCooldownSeconds:
      vi.fn(() => cooldown),

    requestReset: vi.fn(
      async (): Promise<ForgotPasswordResult> => {
        cooldown = 60;
        return { kind: 'ACCEPTED' };
      },
    ),
  };

  TestBed.configureTestingModule({
    imports: [ForgotPassword],
    providers: [
      provideRouter([]),
      {
        provide: ForgotPasswordWorkflowService,
        useValue: workflow,
      },
    ],
  });

  const fixture = TestBed.createComponent(
    ForgotPassword,
  );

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

describe('ForgotPassword', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('renders the approved initial request layout', () => {
    const { fixture } = setup();

    expect(fixture.nativeElement.textContent)
      .toContain('Forgot password?');

    expect(fixture.nativeElement.textContent)
      .toContain('Send reset link');

    expect(
      fixture.nativeElement.querySelector(
        'input[type="email"]',
      ),
    ).not.toBeNull();
  });

  it('does not automatically request an email', () => {
    const { workflow } = setup();

    expect(workflow.requestReset)
      .not.toHaveBeenCalled();
  });

  it('provides a return link to login', () => {
    const { fixture } = setup();

    const link =
      fixture.nativeElement.querySelector('a');

    expect(link.getAttribute('href'))
      .toBe('/login');

    expect(link.textContent)
      .toContain('Back to login');
  });

  it('provides an accessible page heading', () => {
    const { fixture } = setup();

    const section =
      fixture.nativeElement.querySelector('section');

    const heading =
      fixture.nativeElement.querySelector('h1');

    expect(section.getAttribute('aria-labelledby'))
      .toBe(heading.id);
  });

  it.each([
    '',
    ' ',
    'invalid',
    'player@',
    'player@example',
  ])('rejects invalid email %j locally', async email => {
    const { component, workflow } = setup();

    component.email.set(email);

    await component.submit(submitEvent());

    expect(component.invalidEmail()).toBe(true);

    expect(workflow.requestReset)
      .not.toHaveBeenCalled();
  });

  it('updates the email through the input', () => {
    const { fixture, component } = setup();

    const input: HTMLInputElement =
      fixture.nativeElement.querySelector('input');

    input.value = EMAIL;
    input.dispatchEvent(new Event('input'));

    expect(component.email()).toBe(EMAIL);
  });

  it('renders the generic accepted layout', async () => {
    const { fixture, component, workflow } = setup();

    component.email.set(EMAIL);

    await component.submit(submitEvent());

    fixture.detectChanges();

    expect(workflow.requestReset)
      .toHaveBeenCalledExactlyOnceWith(EMAIL);

    expect(component.accepted()).toBe(true);

    const text = fixture.nativeElement.textContent;

    expect(text).toContain('Check your email');
    expect(text).toContain(FORGOT_PASSWORD_MESSAGE);
    expect(text).toContain('spam folder');
    expect(text).toContain('15 minutes');
    expect(text).toContain('Resend in 60s');

    expect(
      fixture.nativeElement.querySelector('input'),
    ).toBeNull();

    expect(text).not.toContain(EMAIL);
  });

  it('prevents native form submission', async () => {
    const { component } = setup();

    const event = submitEvent();

    await component.submit(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('blocks submission during shared cooldown', async () => {
    const { component, workflow } = setup(35);

    component.email.set(EMAIL);

    await component.submit(submitEvent());

    expect(component.cooldown()).toBe(35);

    expect(workflow.requestReset)
      .not.toHaveBeenCalled();
  });

  it('blocks another pending workflow request', async () => {
    const {
      component,
      workflow,
      setPending,
    } = setup();

    setPending(true);
    component.email.set(EMAIL);

    await component.submit(submitEvent());

    expect(workflow.requestReset)
      .not.toHaveBeenCalled();
  });

  it('blocks duplicate local submissions', async () => {
    const { component, workflow } = setup();

    let resolve!: (
      value: ForgotPasswordResult,
    ) => void;

    workflow.requestReset.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    component.email.set(EMAIL);

    const first = component.submit(submitEvent());

    await component.submit(submitEvent());

    expect(workflow.requestReset)
      .toHaveBeenCalledTimes(1);

    resolve({ kind: 'ACCEPTED' });

    await first;
  });

  it('allows explicit resend after cooldown', async () => {
    const {
      component,
      workflow,
      setCooldown,
    } = setup();

    component.email.set(EMAIL);

    await component.submit(submitEvent());
    await component.submit(submitEvent());

    expect(workflow.requestReset)
      .toHaveBeenCalledTimes(1);

    setCooldown(0);

    await component.submit(submitEvent());

    expect(workflow.requestReset)
      .toHaveBeenCalledTimes(2);

    expect(component.accepted()).toBe(true);
  });

  it.each([
    'RATE_LIMITED',
    'UNAVAILABLE',
    'INVALID_RESPONSE',
    'UNCONFIRMED',
    'BUSY',
    'COOLDOWN',
  ] as const)('handles %s without claiming delivery', async kind => {
    const { component, workflow } = setup();

    workflow.requestReset.mockResolvedValue({ kind });

    component.email.set(EMAIL);

    await component.submit(submitEvent());

    expect(component.outcome()).toBe(kind);
    expect(component.accepted()).toBe(false);
    expect(component.message()).not.toBe('');
    expect(component.message())
      .not.toBe(FORGOT_PASSWORD_MESSAGE);
  });

  it('does not expose unexpected error details', async () => {
    const { component, workflow } = setup();

    workflow.requestReset.mockRejectedValue(
      new Error('Private account information'),
    );

    component.email.set(EMAIL);

    await component.submit(submitEvent());

    expect(component.outcome()).toBe('UNCONFIRMED');

    expect(component.message())
      .not.toContain('Private account information');
  });

  it('suppresses late responses after destruction', async () => {
    const { fixture, component, workflow } = setup();

    let resolve!: (
      result: ForgotPasswordResult,
    ) => void;

    workflow.requestReset.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    component.email.set(EMAIL);

    const submission =
      component.submit(submitEvent());

    fixture.destroy();

    resolve({ kind: 'ACCEPTED' });

    await submission;

    expect(component.accepted()).toBe(false);
    expect(component.outcome()).toBeNull();
    expect(component.email()).toBe('');
  });

  it('does not submit after destruction', async () => {
    const { fixture, component, workflow } = setup();

    fixture.destroy();

    await component.submit(submitEvent());

    expect(workflow.requestReset)
      .not.toHaveBeenCalled();
  });
});
