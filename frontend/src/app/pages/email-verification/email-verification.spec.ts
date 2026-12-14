import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { EmailVerification } from './email-verification';

import { routes } from '../../app.routes';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from '../../auth/navigation/verification-bootstrap';

import {
  EmailVerificationWorkflowService,
  type EmailVerificationWorkflowResult,
} from '../../auth/services/email-verification-workflow.service';

const TOKEN = 'A'.repeat(43);

function setup(
  capture: object = {
    kind: 'CAPTURED',
    token: TOKEN,
  },
  outcome: EmailVerificationWorkflowResult = {
    kind: 'VERIFIED',
  },
) {
  const handoff = {
    consume: vi.fn().mockReturnValue(capture),
    discard: vi.fn(),
  };

  const workflow = {
    verify: vi.fn().mockResolvedValue(outcome),
  };

  TestBed.configureTestingModule({
    imports: [EmailVerification],
    providers: [
      provideRouter([]),
      {
        provide: VERIFICATION_TOKEN_HANDOFF,
        useValue: handoff,
      },
      {
        provide: EmailVerificationWorkflowService,
        useValue: workflow,
      },
    ],
  });

  const fixture =
    TestBed.createComponent(EmailVerification);

  return { fixture, handoff, workflow };
}

describe('EmailVerification page', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('registers exactly one dedicated verification route', () => {
    expect(
      routes.filter(
        route => route.path === 'auth/verify-email',
      ),
    ).toHaveLength(1);
  });

  it('loads the verification page lazily', async () => {
    const route = routes.find(
      item => item.path === 'auth/verify-email',
    );

    expect(await route!.loadComponent!())
      .toBe(EmailVerification);
  });

  it('does not restrict the verification route to anonymous users', () => {
    const route = routes.find(
      item => item.path === 'auth/verify-email',
    );

    expect(route?.canActivate).toBeUndefined();
    expect(route?.canMatch).toBeUndefined();
  });

  it('registers verification before the wildcard', () => {
    const index = routes.findIndex(
      item => item.path === 'auth/verify-email',
    );

    expect(index).toBeGreaterThanOrEqual(0);

    expect(index).toBeLessThan(
      routes.findIndex(item => item.path === '**'),
    );
  });

  it('consumes the browser-bound handoff', () => {
    const { fixture, handoff } = setup();

    fixture.detectChanges();

    expect(handoff.consume).toHaveBeenCalledWith(
      TestBed.inject(DOCUMENT).defaultView,
    );
  });

  it('submits the captured credential exactly once', async () => {
    const { fixture, workflow, handoff } = setup();

    fixture.detectChanges();

    fixture.componentInstance.ngOnInit();
    fixture.componentInstance.ngOnInit();

    await fixture.whenStable();

    expect(handoff.consume).toHaveBeenCalledTimes(1);
    expect(workflow.verify).toHaveBeenCalledTimes(1);
    expect(workflow.verify).toHaveBeenCalledWith(TOKEN);
  });

  it('displays the verifying state while the request is pending', () => {
    const { fixture, workflow } = setup();

    workflow.verify.mockReturnValue(
      new Promise(() => {}),
    );

    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe('VERIFYING');

    expect(fixture.nativeElement.textContent)
      .toContain('Verifying your email');
  });

  it('displays successful verification', async () => {
    const { fixture } = setup();

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe('VERIFIED');

    expect(fixture.nativeElement.textContent)
      .toContain('Email verified successfully');

    expect(fixture.nativeElement.querySelector(
      '.verification-symbol-success',
    )).not.toBeNull();

    const primaryAction = fixture.nativeElement.querySelector(
      '.verification-action-primary',
    );

    expect(primaryAction).not.toBeNull();
    expect(primaryAction.getAttribute('href')).toBe('/login');
    expect(primaryAction.querySelector('svg')).not.toBeNull();
    expect(fixture.nativeElement.querySelector(
      'app-resend-verification-form',
    )).toBeNull();


    expect(fixture.nativeElement.textContent)
      .toContain('Continue to login');
  });

  it.each([
    'MISSING',
    'INVALID',
    'WRONG_ROUTE',
    'CLEANUP_FAILED',
    'ALREADY_CONSUMED',
  ])('rejects handoff outcome %s', kind => {
    const { fixture, workflow } = setup({ kind });

    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe('INVALID_LINK');

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(fixture.nativeElement.textContent)
      .toContain('Verification link unavailable');
  });

  it('rejects a malformed captured credential', () => {
    const { fixture, workflow } = setup({
      kind: 'CAPTURED',
      token: 'invalid',
    });

    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe('INVALID_LINK');

    expect(workflow.verify)
      .not.toHaveBeenCalled();
  });

  it.each([
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)('handles workflow outcome %s', async kind => {
    const { fixture, workflow } = setup(
      { kind: 'CAPTURED', token: TOKEN },
      { kind },
    );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe(kind);

    expect(workflow.verify)
      .toHaveBeenCalledTimes(1);

    expect(fixture.nativeElement.textContent)
      .not.toContain('Email verified successfully');

    expect(fixture.nativeElement.querySelector(
      '.verification-action-primary',
    )).toBeNull();

    expect(fixture.nativeElement.querySelector(
      '.verification-symbol-success',
    )).toBeNull();

  });

  it('handles unexpected request rejection safely', async () => {
    const { fixture, workflow } = setup();

    workflow.verify.mockRejectedValue(
      new Error('Sensitive internal error'),
    );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.state())
      .toBe('UNCONFIRMED');

    expect(fixture.nativeElement.textContent)
      .not.toContain('Sensitive internal error');
  });

  it('does not expose the credential in rendered markup', async () => {
    const { fixture } = setup();

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.innerHTML)
      .not.toContain(TOKEN);
  });

  it('does not retain the credential as an enumerable page property', () => {
    const { fixture } = setup();

    fixture.detectChanges();

    expect(JSON.stringify(fixture.componentInstance))
      .not.toContain(TOKEN);
  });

  it('discards the handoff when the page is destroyed', () => {
    const { fixture, handoff } = setup();

    fixture.detectChanges();
    fixture.destroy();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('ignores a successful response after destruction', async () => {
    const { fixture, workflow } = setup();

    let resolve!: (
      result: EmailVerificationWorkflowResult,
    ) => void;

    workflow.verify.mockReturnValue(
      new Promise<EmailVerificationWorkflowResult>(
        done => { resolve = done; },
      ),
    );

    fixture.detectChanges();

    const component = fixture.componentInstance;

    fixture.destroy();

    resolve({ kind: 'VERIFIED' });

    await Promise.resolve();
    await Promise.resolve();

    expect(component.state())
      .not.toBe('VERIFIED');
  });
});
