import { AuthRecoveryService } from '../../auth/services/auth-recovery.service';
import { signal } from '@angular/core';
import {
  ComponentFixture,
  TestBed,
} from '@angular/core/testing';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { GoogleUsernameCompletion } from './google-username-completion';

import {
  GoogleAuthWorkflowService,
} from '../../auth/services/google-auth-workflow.service';

import {
  UsernameAvailabilityService,
  UsernameAvailabilityState,
} from '../../auth/services/username-availability.service';

describe('Google username completion', () => {
  let fixture: ComponentFixture<GoogleUsernameCompletion>;
  let component: GoogleUsernameCompletion;

  let pending: {
    fullName: string | null;
    expiresAt: string;
  } | null;

  let pendingIdentity: symbol;

  let workflow: {
    getPendingEnrollmentIdentity: ReturnType<typeof vi.fn>;
    getPendingEnrollment: ReturnType<typeof vi.fn>;
    completeEnrollment: ReturnType<typeof vi.fn>;
  };

  let availabilityState: ReturnType<
    typeof signal<UsernameAvailabilityState>
  >;

  let availability: {
    state: typeof availabilityState;
    setUsername: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
  };

  function create(
    expectedIdentity: symbol | null = pendingIdentity,
  ): void {
    fixture = TestBed.createComponent(
      GoogleUsernameCompletion,
    );
    component = fixture.componentInstance;
    fixture.componentRef.setInput(
      'expectedEnrollmentIdentity',
      expectedIdentity,
    );
    fixture.detectChanges();
  }

  beforeEach(async () => {
    pending = {
      fullName: 'Rohit Bhosale',
      expiresAt: '2099-01-01T00:00:00.000Z',
    };

    pendingIdentity = Symbol('test-enrollment');

    workflow = {
      getPendingEnrollmentIdentity: vi.fn(
        () => pending === null ? null : pendingIdentity,
      ),
      getPendingEnrollment: vi.fn(() => pending),
      completeEnrollment: vi.fn().mockImplementation(
        async () => {
          pending = null;
          return {
            kind: 'AUTHENTICATED',
            sessionLifecycleId: 1,
          };
        },
      ),
    };

    availabilityState = signal<UsernameAvailabilityState>({
      username: '',
      status: 'EMPTY',
    });

    availability = {
      state: availabilityState,
      setUsername: vi.fn((username: string) => {
        availabilityState.set({
          username,
          status: 'WAITING',
        });
      }),
      reset: vi.fn(() => {
        availabilityState.set({
          username: '',
          status: 'EMPTY',
        });
      }),
    };

    await TestBed.configureTestingModule({
      imports: [GoogleUsernameCompletion],
      providers: [
        {
          provide: GoogleAuthWorkflowService,
          useValue: workflow,
        },
      ],
    })
      .overrideComponent(GoogleUsernameCompletion, {
        set: {
          providers: [
            {
              provide: UsernameAvailabilityService,
              useValue: availability,
            },
          ],
        },
      })
      .compileComponents();
  });


  it('rejects a replacement identity with identical enrollment metadata', async () => {
    const original = pendingIdentity;

    pendingIdentity = Symbol('replacement');

    create(original);

    expect(component.enrollment()).toBeNull();
    expect(component.locked()).toBe(true);
    expect(component.message()).toContain('expired');

    component.updateUsername('cricket_fan');
    await component.submit();

    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects a null expected identity despite valid pending enrollment', async () => {
    create(null);

    expect(component.enrollment()).toBeNull();
    expect(component.locked()).toBe(true);

    await component.submit();

    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('rejects identity replacement during initial metadata retrieval', () => {
    const original = pendingIdentity;

    workflow.getPendingEnrollment.mockImplementationOnce(() => {
      pendingIdentity = Symbol('replacement-during-read');
      return pending;
    });

    create(original);

    expect(component.enrollment()).toBeNull();
    expect(component.locked()).toBe(true);

    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('does not adopt a replacement through a later input change', async () => {
    const original = pendingIdentity;

    create(original);

    pendingIdentity = Symbol('replacement');

    fixture.componentRef.setInput(
      'expectedEnrollmentIdentity',
      pendingIdentity,
    );

    fixture.detectChanges();

    component.updateUsername('cricket_fan');
    await component.submit();

    expect(component.enrollment()).toBeNull();

    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('displays the verified Google account name', () => {
    create();
    expect(fixture.nativeElement.textContent)
      .toContain('Rohit Bhosale');
    expect(fixture.nativeElement.textContent)
      .toContain('Complete your account');
  });

  it('does not expose a full-name field for a verified name', () => {
    create();
    expect(component.requiresFullName()).toBe(false);
    expect(fixture.nativeElement.querySelector(
      '#google-full-name',
    )).toBeNull();
  });

  it('shows the fallback full-name field when required', () => {
    pending = { ...pending!, fullName: null };
    create();
    expect(component.requiresFullName()).toBe(true);
    expect(fixture.nativeElement.querySelector(
      '#google-full-name',
    )).not.toBeNull();
  });

  it('locks the form when enrollment is absent', () => {
    pending = null;
    create();
    expect(component.locked()).toBe(true);
    expect(fixture.nativeElement.querySelector(
      '#google-username',
    )).toBeNull();
  });

  it('does not submit an empty username', async () => {
    create();
    await component.submit();
    expect(component.usernameError()).not.toBe('');
    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it.each([
    'ab',
    'a b',
    'user@name',
    ' user',
    'user ',
    'a'.repeat(21),
  ])('rejects invalid username %s', async (username) => {
    create();
    component.updateUsername(username);
    await component.submit();
    expect(component.usernameError()).not.toBe('');
    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('requests username availability when edited', () => {
    create();
    component.updateUsername('cricket_fan');
    expect(availability.setUsername)
      .toHaveBeenCalledWith('cricket_fan');
  });

  it('displays confirmed username availability', () => {
    create();
    component.updateUsername('cricket_fan');
    availabilityState.set({
      username: 'cricket_fan',
      status: 'AVAILABLE',
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent)
      .toContain('Username available');
  });

  it('rejects a confirmed unavailable username', async () => {
    create();
    component.updateUsername('cricket_fan');
    availabilityState.set({
      username: 'cricket_fan',
      status: 'UNAVAILABLE',
    });
    await component.submit();
    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('compares unavailable usernames case-insensitively', async () => {
    create();
    component.updateUsername('Cricket_Fan');
    availabilityState.set({
      username: 'cricket_fan',
      status: 'UNAVAILABLE',
    });
    await component.submit();
    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('does not block submission for unrelated availability', async () => {
    create();
    component.updateUsername('cricket_fan');
    availabilityState.set({
      username: 'different_user',
      status: 'UNAVAILABLE',
    });
    await component.submit();
    expect(workflow.completeEnrollment)
      .toHaveBeenCalledTimes(1);
  });

  it.each(['WAITING', 'CHECKING', 'ERROR', 'RATE_LIMITED'] as const)(
    'keeps availability advisory for %s',
    async (status) => {
      create();
      component.updateUsername('cricket_fan');
      availabilityState.set({
        username: 'cricket_fan',
        status,
      });
      await component.submit();
      expect(workflow.completeEnrollment)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('does not allow editing a verified Google name', () => {
    create();
    component.updateFullName('Different Name');
    expect(component.fallbackFullName()).toBe('');
  });

  it('requires a valid fallback full name', async () => {
    pending = { ...pending!, fullName: null };
    create();
    component.updateUsername('cricket_fan');
    await component.submit();
    expect(component.fullNameError()).not.toBe('');
    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
  });

  it('passes the fallback name only when required', async () => {
    pending = { ...pending!, fullName: null };
    create();
    component.updateUsername('cricket_fan');
    component.updateFullName('Rohit Bhosale');
    await component.submit();
    expect(workflow.completeEnrollment)
      .toHaveBeenCalledWith(
        'cricket_fan',
        'Rohit Bhosale',
        pendingIdentity,
      );
  });

  it('submits without a fallback for a verified name', async () => {
    create();
    component.updateUsername('cricket_fan');
    await component.submit();
    expect(workflow.completeEnrollment)
      .toHaveBeenCalledWith(
        'cricket_fan',
        undefined,
        pendingIdentity,
      );
  });

  it('emits authentication once and clears form state', async () => {
    create();
    const authenticated = vi.fn();
    component.authenticated.subscribe(authenticated);
    component.updateUsername('cricket_fan');

    await component.submit();
    await component.submit();

    expect(authenticated).toHaveBeenCalledTimes(1);
    expect(authenticated).toHaveBeenCalledWith(1);
    expect(component.completed()).toBe(true);
    expect(component.username()).toBe('');
    expect(component.fallbackFullName()).toBe('');
    expect(component.enrollment()).toBeNull();
    expect(availability.reset).toHaveBeenCalledTimes(1);
  });

  it('rejects enrollment that disappears before submission', async () => {
    create();
    component.updateUsername('cricket_fan');
    pending = null;

    await component.submit();

    expect(workflow.completeEnrollment)
      .not.toHaveBeenCalled();
    expect(component.enrollment()).toBeNull();
    expect(component.message()).toContain('expired');
  });

  it.each(['fullName', 'expiresAt'] as const)(
    'rejects a changed enrollment %s',
    async (field) => {
      create();
      component.updateUsername('cricket_fan');

      pending = {
        ...pending!,
        [field]: field === 'fullName'
          ? 'Different Account'
          : '2099-02-01T00:00:00.000Z',
      };

      await component.submit();

      expect(workflow.completeEnrollment)
        .not.toHaveBeenCalled();
      expect(component.enrollment()).toBeNull();
    },
  );

  it('prevents concurrent submissions', async () => {
    create();
    component.updateUsername('cricket_fan');

    let resolve!: (value: { kind: string }) => void;

    workflow.completeEnrollment.mockReturnValue(
      new Promise<{ kind: string }>(r => {
        resolve = r;
      }),
    );

    const first = component.submit();
    await component.submit();

    expect(component.submitting()).toBe(true);
    expect(workflow.completeEnrollment)
      .toHaveBeenCalledTimes(1);

    resolve({ kind: 'AUTHENTICATED' });
    await first;

    expect(component.submitting()).toBe(false);
  });

  it('preserves pending enrollment after a retryable conflict', async () => {
    create();
    component.updateUsername('cricket_fan');

    workflow.completeEnrollment.mockResolvedValue({
      kind: 'CONFLICT',
    });

    await component.submit();

    expect(component.enrollment()).not.toBeNull();
    expect(component.completed()).toBe(false);
    expect(component.message()).toContain('conflict');
    expect(availability.reset).toHaveBeenCalled();
    expect(availability.setUsername)
      .toHaveBeenLastCalledWith('cricket_fan');
  });

  it('preserves pending enrollment after rate limiting', async () => {
    create();
    component.updateUsername('cricket_fan');

    workflow.completeEnrollment.mockResolvedValue({
      kind: 'RATE_LIMITED',
    });

    await component.submit();

    expect(component.enrollment()).not.toBeNull();
    expect(component.message()).toContain('Too many attempts');
    expect(component.submitting()).toBe(false);
  });

  it.each(['EXPIRED', 'SUPERSEDED'])(
    'allows restart after %s with no pending enrollment',
    async (kind) => {
      create();
      component.updateUsername('cricket_fan');

      workflow.completeEnrollment.mockImplementation(
        async () => {
          pending = null;
          return { kind };
        },
      );

      const restart = vi.fn();
      component.restartRequested.subscribe(restart);

      await component.submit();
      component.requestRestart();

      expect(component.enrollment()).toBeNull();
      expect(restart).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    'SESSION_CLEANUP_UNCONFIRMED',
    'INVALID_RESPONSE',
  ])('reports unconfirmed cleanup for %s', async (kind) => {
    create();
    component.updateUsername('cricket_fan');

    workflow.completeEnrollment.mockImplementation(
      async () => {
        pending = null;
        return { kind };
      },
    );

    await component.submit();

    expect(component.message())
      .toContain('session cleanup could not be confirmed');
    expect(component.completed()).toBe(false);
  });

  it('does not restart while enrollment is pending', () => {
    create();
    const restart = vi.fn();
    component.restartRequested.subscribe(restart);
    component.requestRestart();
    expect(restart).not.toHaveBeenCalled();
  });

  it('handles unexpected workflow rejection', async () => {
    create();
    component.updateUsername('cricket_fan');

    workflow.completeEnrollment.mockRejectedValue(
      new Error('Unexpected failure'),
    );

    await component.submit();

    expect(component.submitting()).toBe(false);
    expect(component.completed()).toBe(false);
    expect(component.message()).not.toContain(
      'Unexpected failure',
    );
  });

  it('ignores completion after component destruction', async () => {
    create();
    component.updateUsername('cricket_fan');

    const authenticated = vi.fn();
    component.authenticated.subscribe(authenticated);

    let resolve!: (value: { kind: string }) => void;

    workflow.completeEnrollment.mockReturnValue(
      new Promise<{ kind: string }>(r => {
        resolve = r;
      }),
    );

    const operation = component.submit();

    fixture.destroy();

    resolve({ kind: 'AUTHENTICATED' });
    await operation;

    expect(authenticated).not.toHaveBeenCalled();
    expect(component.username()).toBe('');
    expect(component.fallbackFullName()).toBe('');
    expect(component.enrollment()).toBeNull();
  });

  describe('Enrollment identity and expiry security', () => {
    it('rejects replacement enrollment with identical metadata', async () => {
      create();
      component.updateUsername('cricket_fan');

      pendingIdentity = Symbol('replacement');

      await component.submit();

      expect(workflow.completeEnrollment)
        .not.toHaveBeenCalled();

      expect(component.enrollment()).toBeNull();
      expect(component.completed()).toBe(false);
    });

    it('does not adopt replacement enrollment after conflict', async () => {
      create();
      component.updateUsername('cricket_fan');

      workflow.completeEnrollment.mockImplementation(
        async () => {
          pendingIdentity = Symbol('replacement');
          return { kind: 'CONFLICT' };
        },
      );

      await component.submit();

      expect(component.enrollment()).toBeNull();
      expect(component.completed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('does not adopt replacement enrollment after rejection', async () => {
      create();
      component.updateUsername('cricket_fan');

      workflow.completeEnrollment.mockImplementation(
        async () => {
          pendingIdentity = Symbol('replacement');
          throw new Error('Unexpected failure');
        },
      );

      await component.submit();

      expect(component.enrollment()).toBeNull();
      expect(component.locked()).toBe(true);
    });

    it('does not restart over a newer pending enrollment', async () => {
      create();
      component.updateUsername('cricket_fan');

      const restart = vi.fn();
      component.restartRequested.subscribe(restart);

      pendingIdentity = Symbol('replacement');

      await component.submit();
      component.requestRestart();

      expect(restart).not.toHaveBeenCalled();
      expect(workflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('retains original identity across retryable conflict', async () => {
      create();
      component.updateUsername('cricket_fan');

      const originalIdentity = pendingIdentity;

      workflow.completeEnrollment.mockResolvedValueOnce({
        kind: 'CONFLICT',
      });

      await component.submit();

      expect(component.enrollment()).not.toBeNull();

      await component.submit();

      expect(workflow.completeEnrollment)
        .toHaveBeenCalledTimes(2);

      for (const call of workflow.completeEnrollment.mock.calls) {
        expect(call[2]).toBe(originalIdentity);
      }

      expect(component.completed()).toBe(true);
    });

    it('retains original identity across retryable rate limiting', async () => {
      create();
      component.updateUsername('cricket_fan');

      const originalIdentity = pendingIdentity;

      workflow.completeEnrollment.mockResolvedValueOnce({
        kind: 'RATE_LIMITED',
      });

      await component.submit();
      await component.submit();

      expect(workflow.completeEnrollment)
        .toHaveBeenCalledTimes(2);

      for (const call of workflow.completeEnrollment.mock.calls) {
        expect(call[2]).toBe(originalIdentity);
      }

      expect(component.completed()).toBe(true);
    });

    it('rejects an already expired enrollment on initialization', () => {
      pending = {
        ...pending!,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      };

      create();

      expect(component.enrollment()).toBeNull();
      expect(component.locked()).toBe(true);
      expect(component.message()).toContain('expired');
    });

    it('rejects an invalid enrollment expiry', () => {
      pending = {
        ...pending!,
        expiresAt: 'invalid-date',
      };

      create();

      expect(component.enrollment()).toBeNull();
      expect(component.locked()).toBe(true);
    });

    it('expires an idle enrollment and enables restart', async () => {
      vi.useFakeTimers();

      try {
        pending = {
          ...pending!,
          expiresAt: new Date(Date.now() + 1000).toISOString(),
        };

        create();

        const restart = vi.fn();
        component.restartRequested.subscribe(restart);

        expect(component.enrollment()).not.toBeNull();

        pending = null;

        await vi.advanceTimersByTimeAsync(1000);

        expect(component.enrollment()).toBeNull();
        expect(component.locked()).toBe(true);
        expect(component.message()).toContain('expired');

        component.requestRestart();

        expect(restart).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not adopt a replacement during idle expiry', async () => {
      vi.useFakeTimers();

      try {
        pending = {
          ...pending!,
          expiresAt: new Date(Date.now() + 1000).toISOString(),
        };

        create();

        pendingIdentity = Symbol('replacement');

        await vi.advanceTimersByTimeAsync(1000);

        expect(component.enrollment()).toBeNull();
        expect(component.locked()).toBe(true);

        const restart = vi.fn();
        component.restartRequested.subscribe(restart);

        component.requestRestart();

        expect(restart).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('cleans up the expiry timer on component destruction', async () => {
      vi.useFakeTimers();

      try {
        pending = {
          ...pending!,
          expiresAt: new Date(Date.now() + 1000).toISOString(),
        };

        create();

        fixture.destroy();

        workflow.getPendingEnrollmentIdentity.mockClear();
        workflow.getPendingEnrollment.mockClear();

        await vi.advanceTimersByTimeAsync(2000);

        expect(workflow.getPendingEnrollmentIdentity)
          .not.toHaveBeenCalled();

        expect(workflow.getPendingEnrollment)
          .not.toHaveBeenCalled();

        expect(component.enrollment()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not expire the visible form during an active submission', async () => {
      vi.useFakeTimers();

      try {
        pending = {
          ...pending!,
          expiresAt: new Date(Date.now() + 1000).toISOString(),
        };

        create();
        component.updateUsername('cricket_fan');

        let resolve!: (value: { kind: string }) => void;

        workflow.completeEnrollment.mockReturnValue(
          new Promise<{ kind: string }>(r => {
            resolve = r;
          }),
        );

        const operation = component.submit();

        pending = null;

        await vi.advanceTimersByTimeAsync(2000);

        expect(component.submitting()).toBe(true);
        expect(component.enrollment()).not.toBeNull();

        resolve({ kind: 'EXPIRED' });

        await operation;

        expect(component.submitting()).toBe(false);
        expect(component.enrollment()).toBeNull();
        expect(component.completed()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });



  describe('Shared recovery restriction', () => {
    it('locks Google enrollment when recovery becomes required', () => {
      create();
      TestBed.inject(AuthRecoveryService).requireRecovery();

      expect(component.recoveryRequired()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('preserves the restriction when enrollment is recreated', () => {
      create();
      TestBed.inject(AuthRecoveryService).requireRecovery();

      fixture.destroy();

      fixture = TestBed.createComponent(GoogleUsernameCompletion);
      component = fixture.componentInstance;

      expect(component.recoveryRequired()).toBe(true);
      expect(component.locked()).toBe(true);
    });
  });

});
