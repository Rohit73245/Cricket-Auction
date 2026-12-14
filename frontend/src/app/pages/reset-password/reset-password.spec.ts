import { TestBed } from '@angular/core/testing';

import {
  NavigationStart,
  Router,
  provideRouter,
} from '@angular/router';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from '../../auth/navigation/verification-bootstrap';

import {
  ResetPasswordWorkflowService,
  type ResetPasswordWorkflowResult,
} from '../../auth/services/reset-password-workflow.service';

import { ResetPassword } from './reset-password';

const TOKEN = 'A'.repeat(43);
const PASSWORD = 'NewPassword123!';

function setup(token: string | null = TOKEN) {
  const handoff = {
    consume: vi.fn(() =>
      token === null
        ? { kind: 'MISSING' }
        : { kind: 'CAPTURED', token },
    ),
    discard: vi.fn(),
  };

  const workflow = {
    reset: vi.fn(
      async (): Promise<ResetPasswordWorkflowResult> => ({
        kind: 'RESET',
      }),
    ),
  };

  TestBed.configureTestingModule({
    imports: [ResetPassword],
    providers: [
      provideRouter([]),
      {
        provide: VERIFICATION_TOKEN_HANDOFF,
        useValue: handoff,
      },
      {
        provide: ResetPasswordWorkflowService,
        useValue: workflow,
      },
    ],
  });

  const fixture =
    TestBed.createComponent(ResetPassword);

  fixture.detectChanges();

  return {
    fixture,
    component: fixture.componentInstance,
    handoff,
    workflow,
  };
}

function submitEvent(): Event {
  return new Event('submit', {
    cancelable: true,
  });
}

function enterPasswords(
  component: ResetPassword,
  password = PASSWORD,
  confirmation = PASSWORD,
): void {
  component.password.set(password);
  component.confirmation.set(confirmation);
}

describe('ResetPassword', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('renders the approved reset form', () => {
    const { fixture, component } = setup();

    expect(component.state()).toBe('READY');

    expect(fixture.nativeElement.textContent)
      .toContain('Create a new password');

    expect(
      fixture.nativeElement.querySelectorAll(
        'input[type="password"]',
      ),
    ).toHaveLength(2);

    expect(fixture.nativeElement.textContent)
      .toContain('all existing sessions');
  });

  it('consumes only the reset-purpose handoff', () => {
    const { handoff } = setup();

    expect(handoff.consume)
      .toHaveBeenCalledExactlyOnceWith(
        window,
        '/auth/reset-password',
      );
  });

  it('does not automatically reset a password', () => {
    const { workflow } = setup();

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('does not expose the token in the rendered page', () => {
    const { fixture } = setup();

    expect(fixture.nativeElement.innerHTML)
      .not.toContain(TOKEN);
  });

  it('renders unavailable layout for a missing token', () => {
    const { fixture, component, workflow } =
      setup(null);

    expect(component.state()).toBe('INVALID_LINK');

    expect(fixture.nativeElement.textContent)
      .toContain('Reset link unavailable');

    expect(
      fixture.nativeElement.querySelector('form'),
    ).toBeNull();

    expect(
      fixture.nativeElement.querySelector(
        'a[href="/auth/forgot-password"]',
      ),
    ).not.toBeNull();

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('rejects a malformed captured token', () => {
    const { component, workflow } = setup('invalid');

    expect(component.state()).toBe('INVALID_LINK');

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('provides independent visibility controls', () => {
    const { fixture, component } = setup();

    component.togglePassword();

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '#new-password',
      ).type,
    ).toBe('text');

    expect(
      fixture.nativeElement.querySelector(
        '#confirm-new-password',
      ).type,
    ).toBe('password');

    component.toggleConfirmation();
    component.togglePassword();

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '#new-password',
      ).type,
    ).toBe('password');

    expect(
      fixture.nativeElement.querySelector(
        '#confirm-new-password',
      ).type,
    ).toBe('text');
  });

  it('updates both fields through input events', () => {
    const { fixture, component } = setup();

    const first: HTMLInputElement =
      fixture.nativeElement.querySelector(
        '#new-password',
      );

    const second: HTMLInputElement =
      fixture.nativeElement.querySelector(
        '#confirm-new-password',
      );

    first.value = PASSWORD;
    first.dispatchEvent(new Event('input'));

    second.value = 'DifferentPassword123!';
    second.dispatchEvent(new Event('input'));

    expect(component.password()).toBe(PASSWORD);

    expect(component.confirmation())
      .toBe('DifferentPassword123!');
  });

  it.each([
    '',
    'short',
    ' '.repeat(8),
    'a'.repeat(129),
  ])('rejects invalid passwords locally', async password => {
    const { component, workflow } = setup();

    enterPasswords(component, password, password);

    await component.submit(submitEvent());

    expect(component.state()).toBe('INVALID_PASSWORD');
    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('rejects mismatched confirmation locally', async () => {
    const { component, workflow } = setup();

    enterPasswords(component, PASSWORD, 'different');

    await component.submit(submitEvent());

    expect(component.state()).toBe('PASSWORD_MISMATCH');
    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('allows correction before dispatch', async () => {
    const { component, workflow } = setup();

    enterPasswords(component, 'short', 'short');

    await component.submit(submitEvent());

    enterPasswords(component);

    await component.submit(submitEvent());

    expect(component.state()).toBe('RESET');

    expect(workflow.reset)
      .toHaveBeenCalledExactlyOnceWith(
        TOKEN,
        PASSWORD,
        PASSWORD,
      );
  });

  it('renders successful reset without automatic login', async () => {
    const { fixture, component } = setup();

    const router = TestBed.inject(Router);

    const navigate = vi.spyOn(
      router,
      'navigateByUrl',
    );

    enterPasswords(component);

    await component.submit(submitEvent());

    fixture.detectChanges();

    expect(component.state()).toBe('RESET');

    expect(fixture.nativeElement.textContent)
      .toContain('Password reset successful');

    expect(
      fixture.nativeElement.querySelector(
        'a[href="/login"]',
      ).textContent,
    ).toContain('Continue to login');

    expect(navigate).not.toHaveBeenCalled();

    expect(component.password()).toBe('');
    expect(component.confirmation()).toBe('');
  });

  it('clears passwords and prevents duplicate submission', async () => {
    const { component, workflow } = setup();

    let resolve!: (
      result: ResetPasswordWorkflowResult,
    ) => void;

    workflow.reset.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    enterPasswords(component);

    component.togglePassword();
    component.toggleConfirmation();

    const pending = component.submit(submitEvent());

    expect(component.state()).toBe('SUBMITTING');
    expect(component.password()).toBe('');
    expect(component.confirmation()).toBe('');
    expect(component.passwordVisible()).toBe(false);
    expect(component.confirmationVisible()).toBe(false);

    await component.submit(submitEvent());

    expect(workflow.reset).toHaveBeenCalledTimes(1);

    resolve({ kind: 'RESET' });

    await pending;
  });

  it.each([
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)('handles %s without replay', async kind => {
    const { fixture, component, workflow } = setup();

    workflow.reset.mockResolvedValue({ kind });

    enterPasswords(component);

    await component.submit(submitEvent());

    fixture.detectChanges();

    expect(component.state()).toBe(kind);

    expect(component.password()).toBe('');
    expect(component.confirmation()).toBe('');

    expect(
      fixture.nativeElement.querySelector('form'),
    ).toBeNull();

    expect(
      fixture.nativeElement.querySelector(
        'a[href="/auth/forgot-password"]',
      ),
    ).not.toBeNull();

    await component.submit(submitEvent());

    expect(workflow.reset).toHaveBeenCalledTimes(1);
  });

  it('does not expose unexpected error details', async () => {
    const { component, workflow } = setup();

    workflow.reset.mockRejectedValue(
      new Error('Private account information'),
    );

    enterPasswords(component);

    await component.submit(submitEvent());

    expect(component.state()).toBe('UNCONFIRMED');

    expect(component.message())
      .not.toContain('Private account information');
  });

  it('abandons the credential on pagehide', async () => {
    const { component, workflow, handoff } = setup();

    enterPasswords(component);

    window.dispatchEvent(new Event('pagehide'));

    expect(component.state()).toBe('DESTROYED');

    expect(component.password()).toBe('');
    expect(component.confirmation()).toBe('');

    expect(handoff.discard).toHaveBeenCalled();

    await component.submit(submitEvent());

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('abandons on subsequent router navigation', async () => {
    const { component, workflow } = setup();

    enterPasswords(component);

    const router = TestBed.inject(Router);

    const events = router.events as unknown as {
      next(event: NavigationStart): void;
    };

    events.next(
      new NavigationStart(2, '/login'),
    );

    expect(component.state()).toBe('DESTROYED');

    expect(component.password()).toBe('');

    await component.submit(submitEvent());

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('suppresses a late success after abandonment', async () => {
    const { component, workflow } = setup();

    let resolve!: (
      result: ResetPasswordWorkflowResult,
    ) => void;

    workflow.reset.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    enterPasswords(component);

    const pending = component.submit(submitEvent());

    window.dispatchEvent(new Event('pagehide'));

    resolve({ kind: 'RESET' });

    await pending;

    expect(component.state()).toBe('DESTROYED');
    expect(component.password()).toBe('');
  });

  it('discards credentials on component destruction', async () => {
    const {
      fixture,
      component,
      handoff,
      workflow,
    } = setup();

    enterPasswords(component);

    fixture.destroy();

    expect(component.password()).toBe('');
    expect(component.confirmation()).toBe('');

    expect(handoff.discard).toHaveBeenCalled();

    await component.submit(submitEvent());

    expect(workflow.reset).not.toHaveBeenCalled();
  });

  it('prevents native form submission', async () => {
    const { component } = setup();

    const event = submitEvent();

    await component.submit(event);

    expect(event.defaultPrevented).toBe(true);
  });
});
