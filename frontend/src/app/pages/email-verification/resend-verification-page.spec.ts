import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { routes } from '../../app.routes';

import {
  ResendVerificationPage,
} from './resend-verification-page';

import {
  ResendVerificationWorkflowService,
} from '../../auth/services/resend-verification-workflow.service';

import {
  EmailVerificationWorkflowService,
} from '../../auth/services/email-verification-workflow.service';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from '../../auth/navigation/verification-bootstrap';

function setup() {
  const resend = {
    isPending: vi.fn(() => false),
    remainingCooldownSeconds: vi.fn(() => 0),
    resend: vi.fn().mockResolvedValue({
      kind: 'ACCEPTED',
    }),
  };

  const verify = {
    verify: vi.fn(),
  };

  const handoff = {
    consume: vi.fn(),
    discard: vi.fn(),
  };

  TestBed.configureTestingModule({
    imports: [ResendVerificationPage],
    providers: [
      provideRouter([]),
      {
        provide: ResendVerificationWorkflowService,
        useValue: resend,
      },
      {
        provide: EmailVerificationWorkflowService,
        useValue: verify,
      },
      {
        provide: VERIFICATION_TOKEN_HANDOFF,
        useValue: handoff,
      },
    ],
  });

  const fixture =
    TestBed.createComponent(ResendVerificationPage);

  fixture.detectChanges();

  return { fixture, resend, verify, handoff };
}

describe('Dedicated resend verification page', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('defines exactly one dedicated resend route', () => {
    expect(
      routes.filter(
        route => route.path === 'auth/resend-verification',
      ),
    ).toHaveLength(1);
  });

  it('loads the resend page lazily', async () => {
    const route = routes.find(
      item => item.path === 'auth/resend-verification',
    );

    expect(await route!.loadComponent!())
      .toBe(ResendVerificationPage);
  });

  it('does not require an authenticated session', () => {
    const route = routes.find(
      item => item.path === 'auth/resend-verification',
    );

    expect(route?.canActivate).toBeUndefined();
    expect(route?.canMatch).toBeUndefined();
  });

  it('registers the resend route before the wildcard', () => {
    const index = routes.findIndex(
      item => item.path === 'auth/resend-verification',
    );

    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(
      routes.findIndex(item => item.path === '**'),
    );
  });

  it('renders intentional resend guidance', () => {
    const { fixture } = setup();

    expect(fixture.nativeElement.textContent)
      .toContain('Verify your email');

    expect(fixture.nativeElement.textContent)
      .toContain('spam folder');

    expect(fixture.nativeElement.textContent)
      .not.toContain('Verification link unavailable');
  });

  it('renders exactly one shared resend form', () => {
    const { fixture } = setup();

    expect(
      fixture.nativeElement.querySelectorAll(
        'app-resend-verification-form',
      ),
    ).toHaveLength(1);
  });

  it('does not automatically send a verification email', () => {
    const { resend } = setup();

    expect(resend.resend).not.toHaveBeenCalled();
  });

  it('does not consume or verify a credential', () => {
    const { verify, handoff } = setup();

    expect(verify.verify).not.toHaveBeenCalled();
    expect(handoff.consume).not.toHaveBeenCalled();
  });

  it('provides a return link to login', () => {
    const { fixture } = setup();

    const link =
      fixture.nativeElement.querySelector('a');

    expect(link.getAttribute('href')).toBe('/login');
    expect(link.textContent).toContain('Back to login');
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
});
