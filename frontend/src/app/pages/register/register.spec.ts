import { AuthRecoveryService } from '../../auth/services/auth-recovery.service';
import {
  ActivatedRoute,
  convertToParamMap,
} from '@angular/router';

import {
  AuthNavigationService,
} from '../../auth/navigation/auth-navigation.service';

import type { GoogleButtonMount } from '../../auth/services/google-button-coordinator.service';
import { AuthStateService } from '../../auth/state/auth-state.service';
import { GoogleButtonCoordinatorService } from '../../auth/services/google-button-coordinator.service';
import {
  signal,
} from '@angular/core';

import {
  ComponentFixture,
  TestBed,
} from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Register } from './register';
import { By } from '@angular/platform-browser';
import { GoogleUsernameCompletion } from '../google-username-completion/google-username-completion';
import { GoogleAuthWorkflowService } from '../../auth/services/google-auth-workflow.service';

import {
  AuthWorkflowService,
} from '../../auth/services/auth-workflow.service';

import {
  UsernameAvailabilityService,
} from '../../auth/services/username-availability.service';

import type {
  RegisterRequest,
} from '../../auth/models/auth.models';

const VALID_REQUEST: RegisterRequest = {
  fullName: 'Test Cricket Fan',
  username: 'Cricket_Fan',
  email: 'fan@example.com',
  password: 'TestPassword123',
  confirmPassword: 'TestPassword123',
};

describe('Registration component', () => {
  let mockEnrollmentLifecycleId = 1;

  let navigate: ReturnType<typeof vi.fn>;
  let returnUrl: string | null;

  let fixture: ComponentFixture<Register>;
  let component: Register;

  let mountedGoogleButton: GoogleButtonMount | undefined;

  let googleMount: ReturnType<
    typeof vi.fn<(options: GoogleButtonMount) => Promise<boolean>>
  >;

  let googleUnmount: ReturnType<typeof vi.fn>;

  let googleRerender: ReturnType<typeof vi.fn>;

  let authStatus: ReturnType<typeof signal<
    'UNINITIALIZED' | 'RESTORING' | 'ANONYMOUS' | 'AUTHENTICATED'
  >>;

  let pendingEnrollment: {
    fullName: string | null;
    expiresAt: string;
  } | null;

  let pendingIdentity: symbol | null;

  let googleWorkflow: {
    getPendingEnrollment: ReturnType<typeof vi.fn>;
    getPendingEnrollmentIdentity: ReturnType<typeof vi.fn>;
    completeEnrollment: ReturnType<typeof vi.fn>;
  };

  let googleStatus: ReturnType<typeof signal<string>>;

  let workflow: {
    register: ReturnType<typeof vi.fn>;
  };

  let availabilityState: ReturnType<
    typeof signal<{
      username: string;
      status: string;
    }>
  >;

  let availability: {
    state: typeof availabilityState;
    setUsername: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
  };

  function fill(
    overrides: Partial<RegisterRequest> = {},
  ): void {
    const request = {
      ...VALID_REQUEST,
      ...overrides,
    };

    for (const field of [
      'fullName',
      'username',
      'email',
      'password',
      'confirmPassword',
    ] as const) {
      component.update(field, request[field]);
    }
  }

  function input(id: string): HTMLInputElement {
    const element =
      fixture.nativeElement.querySelector(
        `#${id}`,
      ) as HTMLInputElement | null;

    expect(element).not.toBeNull();

    return element!;
  }

  beforeEach(async () => {
    mockEnrollmentLifecycleId = 1;

    navigate = vi.fn().mockResolvedValue('NAVIGATED');
    returnUrl = '/player-stats';
    googleStatus = signal('IDLE');

    mountedGoogleButton = undefined;

    googleMount = vi.fn(async (options: GoogleButtonMount) => {
      mountedGoogleButton = options;
      googleStatus.set('READY');
      return true;
    });

    googleUnmount = vi.fn(() => {
      googleStatus.set('IDLE');
    });

    googleRerender = vi.fn(() => true);

    authStatus = signal<
      'UNINITIALIZED' | 'RESTORING' | 'ANONYMOUS' | 'AUTHENTICATED'
    >('ANONYMOUS');

    pendingEnrollment = null;
    pendingIdentity = null;

    googleWorkflow = {
      getPendingEnrollment: vi.fn(() => pendingEnrollment),
      getPendingEnrollmentIdentity: vi.fn(() => pendingIdentity),
      completeEnrollment: vi.fn().mockImplementation(async () => {
        pendingEnrollment = null;
        pendingIdentity = null;
        authStatus.set('AUTHENTICATED');
        return {
          kind: 'AUTHENTICATED',
          sessionLifecycleId: 1,
        };
      }),
    };

    workflow = {
      register: vi.fn().mockResolvedValue({
        kind: 'REGISTERED',
      }),
    };

    availabilityState = signal({
      username: '',
      status: 'IDLE',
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
          status: 'IDLE',
        });
      }),
    };

    await TestBed.configureTestingModule({
      imports: [Register],

      providers: [
        {
          provide: AuthNavigationService,
          useValue: {
            navigateAfterAuthentication: navigate,
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              get queryParamMap() {
                return convertToParamMap(
                  returnUrl === null
                    ? {}
                    : { returnUrl },
                );
              },
            },
          },
        },
        {
          provide: GoogleButtonCoordinatorService,
          useValue: {
            status: googleStatus.asReadonly(),
            mount: googleMount,
            unmount: googleUnmount,
            rerender: googleRerender,
          },
        },
        {
          provide: AuthWorkflowService,
          useValue: workflow,
        },
        {
          provide: AuthStateService,
          useValue: {
            status: authStatus.asReadonly(),
            isAuthenticated: () =>
              authStatus() === 'AUTHENTICATED',
            getSessionLifecycleId: () =>
              authStatus() === 'AUTHENTICATED'
                ? mockEnrollmentLifecycleId
                : null,
          },
        },
        {
          provide: GoogleAuthWorkflowService,
          useValue: googleWorkflow,
        },
      ],
    })
      .overrideComponent(Register, {
        set: {
          providers: [
            {
              provide: UsernameAvailabilityService,
              useValue: availability,
            },
          ],
        },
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

    fixture = TestBed.createComponent(Register);

    component = fixture.componentInstance;

    fixture.detectChanges();

    await fixture.whenStable();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('creates the registration component', () => {
    expect(component).toBeTruthy();
  });

  it('renders the approved heading', () => {
    expect(
      fixture.nativeElement.querySelector('h1')
        .textContent,
    ).toContain('Create your account');
  });

  it('renders exactly five registration inputs', () => {
    expect(
      fixture.nativeElement.querySelectorAll('input')
        .length,
    ).toBe(5);
  });

  it('renders the approved registration actions', () => {
    const text = fixture.nativeElement.textContent;

    expect(text).toContain('Create account');
    expect(text).toContain('Continue with Google');
    expect(text).toContain('Already have an account?');
    expect(text).toContain('Login');
  });

  it('keeps Google disabled until integration', () => {
    const button =
      fixture.nativeElement.querySelector(
        '.google-button',
      ) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
  });

  it('does not introduce a role selector', () => {
    expect(
      fixture.nativeElement.querySelector(
        'select, input[type="radio"]',
      ),
    ).toBeNull();
  });

  it('uses appropriate autocomplete attributes', () => {
    expect(
      input('register-full-name').autocomplete,
    ).toBe('name');

    expect(
      input('register-username').autocomplete,
    ).toBe('username');

    expect(
      input('register-email').autocomplete,
    ).toBe('email');

    expect(
      input('register-password').autocomplete,
    ).toBe('new-password');

    expect(
      input('register-confirm-password').autocomplete,
    ).toBe('new-password');
  });

  it('starts with empty fields', () => {
    expect(component.form()).toEqual({
      fullName: '',
      username: '',
      email: '',
      password: '',
      confirmPassword: '',
    });
  });

  it('starts without a submission attempt', () => {
    expect(component.attempted()).toBe(false);
    expect(component.submitting()).toBe(false);
    expect(component.registered()).toBe(false);
  });

  it('hides untouched validation errors', () => {
    expect(component.fieldError('fullName')).toBe('');
    expect(component.fieldError('email')).toBe('');
    expect(component.fieldError('password')).toBe('');
  });

  it('shows validation errors after touching a field', () => {
    component.markTouched('fullName');

    expect(
      component.fieldError('fullName'),
    ).not.toBe('');
  });

  it('blocks empty form submission', async () => {
    await component.submit();

    expect(component.attempted()).toBe(true);

    expect(workflow.register).not.toHaveBeenCalled();
  });

  it.each([
    ['fullName', ''],
    ['username', 'ab'],
    ['username', 'invalid username'],
    ['email', 'not-an-email'],
    ['password', 'short'],
    ['confirmPassword', 'DifferentPassword123'],
  ] as const)(
    'blocks invalid %s value %s',
    async (field, value) => {
      fill({ [field]: value });

      await component.submit();

      expect(
        workflow.register,
      ).not.toHaveBeenCalled();
    },
  );

  it('forwards username edits to availability service', () => {
    component.update('username', 'CricketFan');

    expect(
      availability.setUsername,
    ).toHaveBeenCalledExactlyOnceWith('CricketFan');
  });

  it('does not check availability for unrelated edits', () => {
    component.update('fullName', 'Cricket Fan');
    component.update('email', 'fan@example.com');
    component.update('password', 'TestPassword123');

    expect(
      availability.setUsername,
    ).not.toHaveBeenCalled();
  });

  it('connects the actual username input to component state', async () => {
    const username = input('register-username');

    username.value = 'SportsFan';

    username.dispatchEvent(
      new Event('input', { bubbles: true }),
    );

    await fixture.whenStable();

    expect(component.form().username).toBe('SportsFan');

    expect(
      availability.setUsername,
    ).toHaveBeenCalledWith('SportsFan');
  });

  it.each([
    ['WAITING', 'Checking username availability'],
    ['CHECKING', 'Checking username availability'],
    ['AVAILABLE', 'Username available'],
    ['UNAVAILABLE', 'Username is already taken'],
    ['RATE_LIMITED', 'Too many checks'],
    ['ERROR', 'Unable to check username availability'],
  ])(
    'renders availability feedback for %s',
    (status, message) => {
      availabilityState.set({
        username: 'CricketFan',
        status,
      });

      fixture.detectChanges();

      expect(
        component.usernameFeedback(),
      ).toContain(message);

      expect(
        fixture.nativeElement.querySelector(
          '#register-username-feedback',
        ).textContent,
      ).toContain(message);
    },
  );

  it('does not display a success icon before availability confirmation', () => {
    expect(
      fixture.nativeElement.querySelector(
        '.availability-icon',
      ),
    ).toBeNull();
  });

  it('displays the availability icon after confirmation', () => {
    availabilityState.set({
      username: 'CricketFan',
      status: 'AVAILABLE',
    });

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '.availability-icon',
      ),
    ).not.toBeNull();
  });

  it('starts with both passwords hidden', () => {
    expect(
      input('register-password').type,
    ).toBe('password');

    expect(
      input('register-confirm-password').type,
    ).toBe('password');
  });

  it('toggles password visibility independently', () => {
    component.togglePassword();

    fixture.detectChanges();

    expect(
      input('register-password').type,
    ).toBe('text');

    expect(
      input('register-confirm-password').type,
    ).toBe('password');

    component.togglePassword();

    fixture.detectChanges();

    expect(
      input('register-password').type,
    ).toBe('password');
  });

  it('toggles confirmation visibility independently', () => {
    component.toggleConfirmation();

    fixture.detectChanges();

    expect(
      input('register-confirm-password').type,
    ).toBe('text');

    expect(
      input('register-password').type,
    ).toBe('password');
  });

  it('connects the actual password visibility button', () => {
    const button =
      fixture.nativeElement.querySelector(
        'button[aria-label="Show password"]',
      ) as HTMLButtonElement;

    expect(button.type).toBe('button');

    button.click();

    fixture.detectChanges();

    expect(component.passwordVisible()).toBe(true);

    expect(
      input('register-password').type,
    ).toBe('text');
  });

  it('blocks a confirmed unavailable username', async () => {
    fill();

    availabilityState.set({
      username: VALID_REQUEST.username,
      status: 'UNAVAILABLE',
    });

    await component.submit();

    expect(
      workflow.register,
    ).not.toHaveBeenCalled();

    expect(component.message()).toContain(
      'different username',
    );
  });

  it.each([
    'WAITING',
    'CHECKING',
    'ERROR',
    'RATE_LIMITED',
  ])(
    'preserves authoritative backend validation during %s',
    async status => {
      fill();

      availabilityState.set({
        username: VALID_REQUEST.username,
        status,
      });

      await component.submit();

      expect(
        workflow.register,
      ).toHaveBeenCalledExactlyOnceWith(
        VALID_REQUEST,
      );
    },
  );

  it('submits exactly the registration fields', async () => {
    fill();

    await component.submit();

    expect(
      workflow.register,
    ).toHaveBeenCalledExactlyOnceWith(
      VALID_REQUEST,
    );
  });

  it('preserves password whitespace and Unicode', async () => {
    const password = '  Cricket🔐Password  ';

    fill({
      password,
      confirmPassword: password,
    });

    await component.submit();

    expect(
      workflow.register,
    ).toHaveBeenCalledExactlyOnceWith({
      ...VALID_REQUEST,
      password,
      confirmPassword: password,
    });
  });

  it('passes a separate request object', async () => {
    fill();

    const original = component.form();

    await component.submit();

    const submitted =
      workflow.register.mock.calls[0][0];

    expect(submitted).toEqual(original);
    expect(submitted).not.toBe(original);
  });

  it('clears fields after successful registration', async () => {
    fill();

    await component.submit();

    expect(component.registered()).toBe(true);
    expect(component.submitting()).toBe(false);

    expect(component.form()).toEqual({
      fullName: '',
      username: '',
      email: '',
      password: '',
      confirmPassword: '',
    });

    expect(availability.reset).toHaveBeenCalledOnce();
  });

  it('renders the dedicated confirmation after successful registration', async () => {
    fill();

    await component.submit();

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.registered()).toBe(true);

    const confirmation = fixture.nativeElement.querySelector(
      '.registration-confirmation-card',
    );

    expect(confirmation).not.toBeNull();
    expect(confirmation.textContent).toContain('Check your email');
    expect(confirmation.textContent).toContain(
      'Account created successfully.',
    );

    expect(fixture.nativeElement.querySelector('form'))
      .toBeNull();

    expect(fixture.nativeElement.querySelectorAll('input').length)
      .toBe(0);

    expect(confirmation.querySelector(
      '.registration-confirmation-primary',
    )).not.toBeNull();

    expect(confirmation.querySelector(
      'a[href="/auth/resend-verification"]',
    )).not.toBeNull();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('requests email verification after registration', async () => {
    fill();

    await component.submit();

    expect(component.message()).toContain(
      'verify your email address',
    );
  });

  it('hides passwords again after success', async () => {
    fill();

    component.togglePassword();
    component.toggleConfirmation();

    await component.submit();

    expect(component.passwordVisible()).toBe(false);
    expect(component.confirmationVisible()).toBe(false);
  });

  it('prevents another submission after success', async () => {
    fill();

    await component.submit();
    await component.submit();

    expect(workflow.register).toHaveBeenCalledOnce();
  });

  it('prevents duplicate pending submissions', async () => {
    let resolve!: (result: unknown) => void;

    workflow.register.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    fill();

    const pending = component.submit();

    expect(component.submitting()).toBe(true);
    expect(component.locked()).toBe(true);

    await component.submit();

    expect(workflow.register).toHaveBeenCalledOnce();

    resolve({ kind: 'REGISTERED' });

    await pending;

    expect(component.submitting()).toBe(false);
  });

  it('blocks form edits during submission', async () => {
    let resolve!: (result: unknown) => void;

    workflow.register.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    fill();

    const pending = component.submit();

    component.update('username', 'ChangedUsername');

    expect(
      component.form().username,
    ).toBe(VALID_REQUEST.username);

    resolve({ kind: 'UNAVAILABLE' });

    await pending;
  });

  it('disables the fieldset during submission', async () => {
    let resolve!: (result: unknown) => void;

    workflow.register.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    fill();

    const pending = component.submit();

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        'fieldset',
      ).disabled,
    ).toBe(true);

    resolve({ kind: 'UNAVAILABLE' });

    await pending;

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        'fieldset',
      ).disabled,
    ).toBe(false);
  });

  it.each([
    ['BUSY', 'operation is in progress'],
    ['NOT_INITIALIZED', 'account initialization'],
    ['ALREADY_AUTHENTICATED', 'already signed in'],
    ['INVALID_REQUEST', 'registration details'],
    ['CONFLICT', 'review them'],
    ['RATE_LIMITED', 'Too many attempts'],
    ['SUPERSEDED', 'Account state changed'],
    ['UNAVAILABLE', 'Unable to confirm registration'],
    ['INVALID_RESPONSE', 'Unable to confirm registration'],
  ])(
    'handles workflow failure %s',
    async (kind, message) => {
      workflow.register.mockResolvedValue({ kind });

      fill();

      await component.submit();

      expect(component.registered()).toBe(false);
      expect(component.submitting()).toBe(false);

      expect(component.message()).toContain(message);
    },
  );

  it('rechecks username availability after a conflict', async () => {
    workflow.register.mockResolvedValue({
      kind: 'CONFLICT',
    });

    fill();

    availability.setUsername.mockClear();

    await component.submit();

    expect(availability.reset).toHaveBeenCalledOnce();

    expect(
      availability.setUsername,
    ).toHaveBeenCalledExactlyOnceWith(
      VALID_REQUEST.username,
    );
  });

  it('does not expose raw unexpected errors', async () => {
    workflow.register.mockRejectedValue(
      new Error('internal-database-error'),
    );

    fill();

    await component.submit();

    expect(component.message()).toContain(
      'Unable to confirm registration',
    );

    expect(component.message()).not.toContain(
      'internal-database-error',
    );

    expect(component.submitting()).toBe(false);
  });

  it('clears a previous failure message after editing', async () => {
    workflow.register.mockResolvedValue({
      kind: 'UNAVAILABLE',
    });

    fill();

    await component.submit();

    expect(component.message()).not.toBe('');

    component.update('fullName', 'Another Cricket Fan');

    expect(component.message()).toBe('');
  });

  it('clears sensitive form values on destruction', () => {
    fill();

    component.togglePassword();
    component.toggleConfirmation();

    fixture.destroy();

    expect(component.form().password).toBe('');
    expect(component.form().confirmPassword).toBe('');
    expect(component.passwordVisible()).toBe(false);
    expect(component.confirmationVisible()).toBe(false);
  });

  it('ignores completion after component destruction', async () => {
    let resolve!: (result: unknown) => void;

    workflow.register.mockReturnValue(
      new Promise(done => {
        resolve = done;
      }),
    );

    fill();

    const pending = component.submit();

    fixture.destroy();

    resolve({ kind: 'REGISTERED' });

    await pending;

    expect(component.registered()).toBe(false);
    expect(component.form().password).toBe('');
    expect(component.form().confirmPassword).toBe('');
  });

  describe('Google registration mutual exclusion', () => {
    it('locks registration during Google authentication', () => {
      expect(component.locked()).toBe(false);

      googleStatus.set('AUTHENTICATING');

      expect(component.googleAuthenticating()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('blocks direct registration submission during Google authentication', async () => {
      fill();

      googleStatus.set('AUTHENTICATING');

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
      expect(component.submitting()).toBe(false);
    });

    it('preserves form values during Google authentication', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('AUTHENTICATING');

      component.update('fullName', 'Changed Name');
      component.update('username', 'changed_user');
      component.update('email', 'changed@example.com');
      component.update('password', 'ChangedPassword123');
      component.update('confirmPassword', 'ChangedPassword123');

      expect(component.form()).toEqual(previous);
    });

    it('blocks password visibility changes during Google authentication', () => {
      const password = component.passwordVisible();
      const confirmation = component.confirmationVisible();

      googleStatus.set('AUTHENTICATING');

      component.togglePassword();
      component.toggleConfirmation();

      expect(component.passwordVisible()).toBe(password);
      expect(component.confirmationVisible()).toBe(confirmation);
    });

    it('disables all five registration inputs during Google authentication', async () => {
      googleStatus.set('AUTHENTICATING');

      fixture.detectChanges();
      await fixture.whenStable();

      for (const id of [
        'register-full-name',
        'register-username',
        'register-email',
        'register-password',
        'register-confirm-password',
      ]) {
        expect(input(id).matches(':disabled')).toBe(true);
      }
    });

    it('unlocks registration after unsuccessful Google authentication', () => {
      googleStatus.set('AUTHENTICATING');

      expect(component.locked()).toBe(true);

      googleStatus.set('UNAVAILABLE');

      expect(component.googleAuthenticating()).toBe(false);
      expect(component.locked()).toBe(false);
    });

    it('allows normal registration after Google authentication failure', async () => {
      fill();

      googleStatus.set('AUTHENTICATING');

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();

      googleStatus.set('UNAVAILABLE');

      await component.submit();

      expect(workflow.register).toHaveBeenCalledTimes(1);
      expect(component.registered()).toBe(true);
    });

    it('does not unlock completed registration after Google status changes', async () => {
      fill();

      await component.submit();

      expect(component.registered()).toBe(true);

      googleStatus.set('AUTHENTICATING');
      googleStatus.set('UNAVAILABLE');

      expect(component.locked()).toBe(true);

      await component.submit();

      expect(workflow.register).toHaveBeenCalledTimes(1);
    });
  });


  describe('Google reverse exclusion policy', () => {
    it('allows Google preparation on an idle registration form', () => {
      expect(component.googleButtonAllowed()).toBe(true);
      expect(component.googleCompleted()).toBe(false);
    });

    it('disallows Google while normal registration is submitting', () => {
      component.submitting.set(true);

      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('allows Google again after normal registration stops', () => {
      component.submitting.set(true);

      expect(component.googleButtonAllowed()).toBe(false);

      component.submitting.set(false);

      expect(component.googleButtonAllowed()).toBe(true);
    });

    it('disallows Google after successful normal registration', async () => {
      fill();

      await component.submit();

      expect(component.registered()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('preserves the Google mount during its own authentication', () => {
      googleStatus.set('AUTHENTICATING');

      expect(component.googleButtonAllowed()).toBe(true);
      expect(component.googleAuthenticating()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('disallows Google after successful Google completion', () => {
      googleStatus.set('COMPLETED');

      expect(component.googleCompleted()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('blocks normal submission after Google completion', async () => {
      fill();

      googleStatus.set('COMPLETED');

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
      expect(component.submitting()).toBe(false);
    });

    it('preserves form values after Google completion', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('COMPLETED');

      component.update('username', 'different_user');
      component.update('password', 'DifferentPassword123');

      expect(component.form()).toEqual(previous);
    });

    it('allows recovery after an unsuccessful Google operation', () => {
      googleStatus.set('AUTHENTICATING');

      expect(component.locked()).toBe(true);

      googleStatus.set('UNAVAILABLE');

      expect(component.googleCompleted()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(true);
      expect(component.locked()).toBe(false);
    });

    it('keeps completed normal registration protected across Google status changes', async () => {
      fill();

      await component.submit();

      expect(component.registered()).toBe(true);

      for (const status of [
        'IDLE',
        'PREPARING',
        'READY',
        'AUTHENTICATING',
        'COMPLETED',
        'EXPIRED',
        'UNAVAILABLE',
      ]) {
        googleStatus.set(status);

        expect(component.googleButtonAllowed()).toBe(false);
        expect(component.locked()).toBe(true);
      }
    });
  });


  describe('Google persistent completion protection', () => {
    it('rejects completion while the coordinator is idle', () => {
      expect(component.acceptGoogleCompletion()).toBe(false);
      expect(component.googleCompleted()).toBe(false);
      expect(component.locked()).toBe(false);
    });

    it('rejects completion while Google authentication is processing', () => {
      googleStatus.set('AUTHENTICATING');

      expect(component.acceptGoogleCompletion()).toBe(false);

      googleStatus.set('IDLE');

      expect(component.googleCompleted()).toBe(false);
      expect(component.locked()).toBe(false);
    });

    it('accepts a completed Google operation', () => {
      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);
      expect(component.googleCompleted()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('preserves completion after coordinator unmount', () => {
      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);

      googleStatus.set('IDLE');

      expect(component.googleCompleted()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('blocks registration after accepted completion and coordinator reset', async () => {
      fill();

      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);

      googleStatus.set('IDLE');

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
      expect(component.submitting()).toBe(false);
    });

    it('preserves form values after accepted completion', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);

      googleStatus.set('IDLE');

      component.update('username', 'changed_user');

      expect(component.form()).toEqual(previous);
    });

    it('rejects Google completion during normal registration', () => {
      component.submitting.set(true);
      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(false);

      component.submitting.set(false);
      googleStatus.set('IDLE');

      expect(component.googleCompleted()).toBe(false);
    });

    it('rejects Google completion after normal registration succeeds', async () => {
      fill();

      await component.submit();

      expect(component.registered()).toBe(true);

      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(false);

      googleStatus.set('IDLE');

      expect(component.googleCompleted()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('rejects completion after component destruction', () => {
      fixture.destroy();

      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(false);
    });

    it('retains accepted completion across subsequent coordinator states', () => {
      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);

      for (const status of [
        'IDLE',
        'PREPARING',
        'READY',
        'EXPIRED',
        'UNAVAILABLE',
      ]) {
        googleStatus.set(status);

        expect(component.googleCompleted()).toBe(true);
        expect(component.googleButtonAllowed()).toBe(false);
        expect(component.locked()).toBe(true);
      }
    });
  });


  describe('Google result handler cleanup', () => {
    it('starts without a successful Google result', () => {
      expect(component.googleResultKind()).toBeNull();
    });

    it('preserves registration details after Google conflict', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('UNAVAILABLE');

      component.handleGoogleResult({ kind: 'CONFLICT' });

      expect(component.form()).toEqual(previous);
      expect(component.googleResultKind()).toBeNull();
      expect(component.message()).toContain('account conflict');
      expect(component.locked()).toBe(false);
    });

    it('displays a rate-limit message', () => {
      component.handleGoogleResult({ kind: 'RATE_LIMITED' });

      expect(component.message()).toContain('Too many attempts');
      expect(component.googleResultKind()).toBeNull();
    });

    it('displays an expired Google operation message', () => {
      component.handleGoogleResult({ kind: 'EXPIRED' });

      expect(component.message()).toContain('expired');
      expect(component.googleResultKind()).toBeNull();
    });

    it('displays an unconfirmed session cleanup warning', () => {
      component.handleGoogleResult({
        kind: 'SESSION_CLEANUP_UNCONFIRMED',
      });

      expect(component.message()).toContain(
        'session cleanup could not be confirmed',
      );
    });

    it('displays an invalid response warning', () => {
      component.handleGoogleResult({
        kind: 'INVALID_RESPONSE',
      });

      expect(component.message()).toContain('invalid response');
      expect(component.message()).toContain(
        'Session cleanup could not be confirmed',
      );
    });

    it('ignores superseded Google results', () => {
      component.message.set('Existing message');

      component.handleGoogleResult({ kind: 'SUPERSEDED' });

      expect(component.message()).toBe('Existing message');
      expect(component.googleResultKind()).toBeNull();
    });

    it('ignores Google failures during normal registration', () => {
      component.submitting.set(true);

      component.handleGoogleResult({ kind: 'CONFLICT' });

      expect(component.message()).toBe('');
      expect(component.googleResultKind()).toBeNull();
    });

    it('ignores Google failures after accepted completion', () => {
      googleStatus.set('COMPLETED');

      expect(component.acceptGoogleCompletion()).toBe(true);

      googleStatus.set('IDLE');

      component.handleGoogleResult({ kind: 'CONFLICT' });

      expect(component.message()).toBe('');
      expect(component.locked()).toBe(true);
    });

    it('ignores Google results after component destruction', () => {
      fixture.destroy();

      component.handleGoogleResult({ kind: 'CONFLICT' });

      expect(component.message()).toBe('');
      expect(component.googleResultKind()).toBeNull();
    });
  });


  describe('Google successful enrollment result', () => {
    const enrollment = {
      kind: 'REGISTRATION_REQUIRED' as const,
      enrollmentIdentity: Symbol('successful-enrollment'),
      fullName: 'Fixture Google User',
      expiresAt: '2099-01-01T00:00:00.000Z',
    };

    beforeEach(() => {
      pendingIdentity = enrollment.enrollmentIdentity;

      pendingEnrollment = {
        fullName: enrollment.fullName,
        expiresAt: enrollment.expiresAt,
      };
    });


    it('retains the exact accepted enrollment identity', () => {
      const original = pendingIdentity;

      googleStatus.set('COMPLETED');
      component.handleGoogleResult(enrollment);

      expect(component.enrollmentIdentity()).toBe(original);
      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('rejects a stale callback when replacement metadata is identical', () => {
      const replacement = Symbol('replacement-enrollment');

      pendingIdentity = replacement;

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.enrollmentIdentity()).toBeNull();
      expect(component.googleResultKind()).toBeNull();
      expect(pendingIdentity).toBe(replacement);

      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('rejects identity replacement during callback metadata retrieval', () => {
      googleWorkflow.getPendingEnrollment.mockImplementationOnce(() => {
        pendingIdentity = Symbol('replacement-during-callback');
        return pendingEnrollment;
      });

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.enrollmentIdentity()).toBeNull();
      expect(component.googleResultKind()).toBeNull();

      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('rejects enrollment callbacks without a pending identity', () => {
      pendingIdentity = null;

      googleStatus.set('COMPLETED');
      component.handleGoogleResult(enrollment);

      expect(component.enrollmentIdentity()).toBeNull();
      expect(component.googleResultKind()).toBeNull();
    });

    it('rejects enrollment callbacks with mismatched metadata', () => {
      pendingEnrollment = {
        fullName: 'Different Google User',
        expiresAt: enrollment.expiresAt,
      };

      googleStatus.set('COMPLETED');
      component.handleGoogleResult(enrollment);

      expect(component.enrollmentIdentity()).toBeNull();
      expect(component.googleResultKind()).toBeNull();
    });

    it('does not adopt a replacement enrollment before child initialization', async () => {
      const original = pendingIdentity;

      googleStatus.set('COMPLETED');
      component.handleGoogleResult(enrollment);

      pendingIdentity = Symbol('replacement-identical-metadata');

      fixture.detectChanges();

      const completion = fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      ).componentInstance as GoogleUsernameCompletion;

      expect(component.enrollmentIdentity()).toBe(original);
      expect(completion.expectedEnrollmentIdentity()).toBe(original);
      expect(completion.enrollment()).toBeNull();
      expect(completion.locked()).toBe(true);

      completion.updateUsername('cricket_fan');
      await completion.submit();

      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('accepts a successful Google enrollment result', () => {
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.googleResultKind()).toBe(
        'REGISTRATION_REQUIRED',
      );
      expect(component.googleCompleted()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('clears all five registration fields after enrollment handoff', () => {
      fill();

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.form()).toEqual({
        fullName: '',
        username: '',
        email: '',
        password: '',
        confirmPassword: '',
      });
    });

    it('hides both password fields after successful Google enrollment', () => {
      fill();

      component.togglePassword();
      component.toggleConfirmation();

      expect(component.passwordVisible()).toBe(true);
      expect(component.confirmationVisible()).toBe(true);

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.passwordVisible()).toBe(false);
      expect(component.confirmationVisible()).toBe(false);
    });

    it('clears previous messages and attempted validation state', () => {
      component.message.set('Previous error');
      component.attempted.set(true);

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.message()).toBe('');
      expect(component.attempted()).toBe(false);
    });

    it('does not classify Google enrollment as normal registration', () => {
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.registered()).toBe(false);
      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('preserves enrollment completion after coordinator reset', async () => {
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      googleStatus.set('IDLE');

      expect(component.googleResultKind()).toBe(
        'REGISTRATION_REQUIRED',
      );
      expect(component.locked()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('ignores duplicate successful callbacks', () => {
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      component.message.set('Handoff in progress');

      component.handleGoogleResult(enrollment);

      expect(component.message()).toBe('Handoff in progress');
      expect(component.googleResultKind()).toBe(
        'REGISTRATION_REQUIRED',
      );
    });

    it('rejects successful results without coordinator completion', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('IDLE');

      component.handleGoogleResult(enrollment);

      expect(component.form()).toEqual(previous);
      expect(component.googleResultKind()).toBeNull();
      expect(component.googleCompleted()).toBe(false);
    });

    it('rejects successful results during normal registration', () => {
      fill();

      const previous = { ...component.form() };

      component.submitting.set(true);
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.form()).toEqual(previous);
      expect(component.googleResultKind()).toBeNull();
    });

    it('accepts enrollment requiring fallback full name', () => {
      pendingEnrollment = {
        fullName: null,
        expiresAt: enrollment.expiresAt,
      };

      googleStatus.set('COMPLETED');

      component.handleGoogleResult({
        ...enrollment,
        fullName: null,
      });

      expect(component.googleResultKind()).toBe(
        'REGISTRATION_REQUIRED',
      );
      expect(component.locked()).toBe(true);
    });

    it('ignores successful callbacks after component destruction', () => {
      fixture.destroy();

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(enrollment);

      expect(component.googleResultKind()).toBeNull();
    });
  });


  describe('Google existing account result', () => {
    const authenticated = {
      kind: 'AUTHENTICATED' as const,
      sessionLifecycleId: 1,
      account: {
        id: '11111111-1111-4111-8111-111111111111',
        fullName: 'Fixture Google User',
        username: 'fixture_google_user',
        email: 'fixture@example.invalid',
        emailVerified: true,
        createdAt: '2026-12-11T12:00:00.000Z',
        updatedAt: '2026-12-11T12:00:00.000Z',
      },
    };

    it('accepts successful existing account authentication', () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      expect(component.googleResultKind()).toBe(
        'AUTHENTICATED',
      );
      expect(component.googleCompleted()).toBe(true);
      expect(component.locked()).toBe(true);
    });

    it('clears all registration fields after authentication', () => {
      fill();

      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      expect(component.form()).toEqual({
        fullName: '',
        username: '',
        email: '',
        password: '',
        confirmPassword: '',
      });
    });

    it('hides both password fields after authentication', () => {
      fill();

      component.togglePassword();
      component.toggleConfirmation();

      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      expect(component.passwordVisible()).toBe(false);
      expect(component.confirmationVisible()).toBe(false);
    });

    it('does not classify existing account authentication as registration', () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      expect(component.registered()).toBe(false);
      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('preserves authentication completion after coordinator reset', async () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      googleStatus.set('IDLE');

      expect(component.googleResultKind()).toBe(
        'AUTHENTICATED',
      );
      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('ignores duplicate authenticated results', () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      component.message.set('Navigation pending');

      component.handleGoogleResult(authenticated);

      expect(component.message()).toBe('Navigation pending');
    });

    it('rejects authentication without coordinator completion', () => {
      fill();

      const previous = { ...component.form() };

      googleStatus.set('IDLE');

      component.handleGoogleResult(authenticated);

      expect(component.form()).toEqual(previous);
      expect(component.googleResultKind()).toBeNull();
    });

    it('rejects authentication during normal registration', () => {
      fill();

      const previous = { ...component.form() };

      component.submitting.set(true);
      googleStatus.set('COMPLETED');

      component.handleGoogleResult(authenticated);

      expect(component.form()).toEqual(previous);
      expect(component.googleResultKind()).toBeNull();
    });

    it('does not replace accepted authentication with enrollment', () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');

      component.handleGoogleResult(authenticated);

      component.handleGoogleResult({
        kind: 'REGISTRATION_REQUIRED',
        enrollmentIdentity: Symbol('another-enrollment'),
        fullName: 'Another Fixture User',
        expiresAt: '2099-01-01T00:00:00.000Z',
      });

      expect(component.googleResultKind()).toBe(
        'AUTHENTICATED',
      );
    });

    it('ignores authentication results after component destruction', () => {
      fixture.destroy();

      googleStatus.set('COMPLETED');

      component.handleGoogleResult(authenticated);

      expect(component.googleResultKind()).toBeNull();
    });
  });


  describe('Layout 02B parent-child integration', () => {
    function child(): GoogleUsernameCompletion {
      const element = fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      );

      expect(element).not.toBeNull();

      return element.componentInstance;
    }

    function handoff(
      fullName: string | null = 'Fixture Google User',
    ): GoogleUsernameCompletion {
      pendingIdentity = Symbol('fixture-enrollment');

      pendingEnrollment = {
        fullName,
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      };

      googleStatus.set('COMPLETED');

      component.handleGoogleResult({
        kind: 'REGISTRATION_REQUIRED',
        enrollmentIdentity: pendingIdentity,
        ...pendingEnrollment,
      });

      fixture.detectChanges();

      return child();
    }

    it('renders Layout 02B instead of the normal registration form', () => {
      handoff();

      expect(fixture.nativeElement.textContent)
        .toContain('Complete your account');

      expect(fixture.nativeElement.querySelector(
        '#register-password',
      )).toBeNull();

      expect(fixture.nativeElement.querySelector(
        '#google-username',
      )).not.toBeNull();
    });

    it('renders the verified name without a fallback name field', () => {
      handoff('Fixture Google User');

      expect(fixture.nativeElement.textContent)
        .toContain('Fixture Google User');

      expect(fixture.nativeElement.querySelector(
        '#google-full-name',
      )).toBeNull();
    });

    it('renders the fallback full-name field when required', () => {
      handoff(null);

      expect(fixture.nativeElement.querySelector(
        '#google-full-name',
      )).not.toBeNull();

      expect(fixture.nativeElement.querySelector(
        '#google-username',
      )).not.toBeNull();
    });

    it('rejects enrollment completion for an anonymous session', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('ANONYMOUS');

      component.handleEnrollmentAuthenticated(1);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('rejects enrollment completion for a replacement session', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('AUTHENTICATED');
      mockEnrollmentLifecycleId = 2;

      component.handleEnrollmentAuthenticated(1);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(mockEnrollmentLifecycleId).toBe(2);
      expect(authStatus()).toBe('AUTHENTICATED');
    });

    it('rejects a NaN enrollment lifecycle ID', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('AUTHENTICATED');

      component.handleEnrollmentAuthenticated(NaN);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('rejects a infinite enrollment lifecycle ID', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('AUTHENTICATED');

      component.handleEnrollmentAuthenticated(Infinity);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('rejects a fractional enrollment lifecycle ID', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('AUTHENTICATED');

      component.handleEnrollmentAuthenticated(1.5);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('accepts the matching authenticated enrollment lifecycle', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      authStatus.set('AUTHENTICATED');
      mockEnrollmentLifecycleId = 2;

      component.handleEnrollmentAuthenticated(2);

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');
    });

    it('propagates successful enrollment to the parent', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      await completion.submit();

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');

      expect(fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      )).toBeNull();

      expect(fixture.nativeElement.textContent)
        .toContain('Signed in successfully');

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('passes the original enrollment identity during completion', async () => {
      const completion = handoff();

      const originalIdentity = pendingIdentity;

      completion.updateUsername('cricket_fan');

      await completion.submit();

      expect(googleWorkflow.completeEnrollment)
        .toHaveBeenCalledWith(
          'cricket_fan',
          undefined,
          originalIdentity,
        );
    });

    it('passes fallback name only when required', async () => {
      const completion = handoff(null);

      const originalIdentity = pendingIdentity;

      completion.updateUsername('cricket_fan');
      completion.updateFullName('Fixture Cricket Fan');

      await completion.submit();

      expect(googleWorkflow.completeEnrollment)
        .toHaveBeenCalledWith(
          'cricket_fan',
          'Fixture Cricket Fan',
          originalIdentity,
        );

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');
    });

    it('returns to Layout 02A after safe enrollment restart', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      pendingEnrollment = null;
      pendingIdentity = null;

      await completion.submit();

      googleStatus.set('IDLE');

      completion.requestRestart();

      fixture.detectChanges();

      expect(component.googleResultKind()).toBeNull();

      expect(fixture.nativeElement.querySelector(
        '#register-password',
      )).not.toBeNull();

      expect(fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      )).toBeNull();

      expect(component.googleButtonAllowed()).toBe(true);
    });

    it('does not restart over a replacement enrollment', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      pendingIdentity = Symbol('replacement');

      await completion.submit();

      completion.requestRestart();

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('keeps Layout 02B visible after a retryable conflict', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      googleWorkflow.completeEnrollment.mockResolvedValueOnce({
        kind: 'CONFLICT',
      });

      await completion.submit();

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(child()).toBe(completion);

      expect(completion.enrollment()).not.toBeNull();
    });

    it('does not recreate Layout 02B after duplicate completion', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      await completion.submit();

      component.handleEnrollmentAuthenticated(1);
      component.restartGoogleEnrollment();

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');

      expect(fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      )).toBeNull();
    });

    it('bypasses Layout 02B for an existing Google account', () => {
      googleStatus.set('COMPLETED');

      authStatus.set('AUTHENTICATED');
      mockEnrollmentLifecycleId = 1;

      component.handleGoogleResult({
        kind: 'AUTHENTICATED',
        sessionLifecycleId: 1,
        account: {
          id: '11111111-1111-4111-8111-111111111111',
          fullName: 'Fixture Google User',
          username: 'fixture_google_user',
          email: 'fixture@example.invalid',
          emailVerified: true,
          createdAt: '2026-12-11T12:00:00.000Z',
          updatedAt: '2026-12-11T12:00:00.000Z',
        },
      });

      fixture.detectChanges();

      expect(fixture.debugElement.query(
        By.directive(GoogleUsernameCompletion),
      )).toBeNull();

      expect(fixture.nativeElement.textContent)
        .toContain('Signed in successfully');

      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('ignores late enrollment completion after parent destruction', async () => {
      const completion = handoff();

      completion.updateUsername('cricket_fan');

      let resolve!: (value: { kind: string }) => void;

      googleWorkflow.completeEnrollment.mockReturnValue(
        new Promise<{ kind: string }>(r => {
          resolve = r;
        }),
      );

      const operation = completion.submit();

      fixture.destroy();

      resolve({ kind: 'AUTHENTICATED' });

      await operation;

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(completion.completed()).toBe(false);
    });
  });



  describe('Registration authentication-state protection', () => {
    it('blocks registration before session initialization', async () => {
      fill();

      authStatus.set('UNINITIALIZED');

      expect(component.registrationAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('blocks registration during session restoration', async () => {
      fill();

      authStatus.set('RESTORING');

      expect(component.registrationAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('blocks registration for an authenticated account', async () => {
      fill();

      authStatus.set('AUTHENTICATED');

      expect(component.registrationAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
      expect(component.googleButtonAllowed()).toBe(false);

      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('enables registration when anonymous state is established', () => {
      authStatus.set('RESTORING');

      expect(component.locked()).toBe(true);

      authStatus.set('ANONYMOUS');

      expect(component.registrationAllowed()).toBe(true);
      expect(component.locked()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(true);
    });
  });



  describe('Pending Google enrollment recovery', () => {
    function preparePendingEnrollment(): void {
      pendingIdentity = Symbol('recovered-enrollment');

      pendingEnrollment = {
        fullName: 'Recovered Cricket Fan',
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
    }

    function recreateRegistration(): void {
      fixture.destroy();
      fixture = TestBed.createComponent(Register);
      component = fixture.componentInstance;
      fixture.detectChanges();
    }

    it('recovers a valid pending enrollment on page entry', () => {
      preparePendingEnrollment();

      recreateRegistration();

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);

      expect(
        fixture.debugElement.query(
          By.directive(GoogleUsernameCompletion),
        ),
      ).not.toBeNull();
    });

    it('does not restore an expired enrollment', () => {
      preparePendingEnrollment();

      pendingEnrollment = {
        fullName: 'Expired Cricket Fan',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      };

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
      expect(component.googleButtonAllowed()).toBe(true);
    });

    it('does not restore enrollment without an identity', () => {
      preparePendingEnrollment();
      pendingIdentity = null;

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
    });

    it('does not restore enrollment without metadata', () => {
      preparePendingEnrollment();
      pendingEnrollment = null;

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
    });

    it('does not recover enrollment for authenticated users', () => {
      preparePendingEnrollment();
      authStatus.set('AUTHENTICATED');

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
      expect(component.googleButtonAllowed()).toBe(false);
    });

    it('waits for anonymous state before recovering enrollment', () => {
      preparePendingEnrollment();
      authStatus.set('RESTORING');

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
      expect(component.googleButtonAllowed()).toBe(false);

      authStatus.set('ANONYMOUS');
      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(component.googleButtonAllowed()).toBe(false);
    });

    it('does not restore enrollment with invalid expiry metadata', () => {
      preparePendingEnrollment();

      pendingEnrollment = {
        fullName: 'Cricket Fan',
        expiresAt: 'invalid-date',
      };

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
    });

    it('does not restore an enrollment whose identity changes during recovery', () => {
      preparePendingEnrollment();

      googleWorkflow.getPendingEnrollmentIdentity
        .mockImplementationOnce(() => Symbol('old'))
        .mockImplementationOnce(() => Symbol('replacement'));

      pendingIdentity = null;

      recreateRegistration();

      expect(component.googleResultKind()).toBeNull();
    });

    it('does not allow normal registration after enrollment recovery', async () => {
      preparePendingEnrollment();

      recreateRegistration();

      fill();
      await component.submit();

      expect(workflow.register).not.toHaveBeenCalled();
      expect(component.googleButtonAllowed()).toBe(false);
    });
  });



  describe('Registration Google callback integration', () => {
    async function mountActualDirective(): Promise<GoogleButtonMount> {
      fixture.destroy();

      vi.spyOn(
        HTMLElement.prototype,
        'clientWidth',
        'get',
      ).mockReturnValue(320);

      googleStatus.set('IDLE');
      mountedGoogleButton = undefined;
      googleMount.mockClear();

      fixture = TestBed.createComponent(Register);
      component = fixture.componentInstance;

      fixture.detectChanges();
      await fixture.whenStable();

      fixture.detectChanges();
      await fixture.whenStable();

      expect(googleMount).toHaveBeenCalledTimes(1);
      expect(mountedGoogleButton).toBeDefined();

      return mountedGoogleButton!;
    }

    function prepareEnrollmentResult() {
      pendingIdentity = Symbol('integration-enrollment');

      pendingEnrollment = {
        fullName: 'Integration Cricket Fan',
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };

      return {
        kind: 'REGISTRATION_REQUIRED',
        enrollmentIdentity: pendingIdentity,
        ...pendingEnrollment,
      } as const;
    }


    it('delivers existing-account completion after authentication state changes', async () => {
      const mount = await mountActualDirective();

      fill();

      googleStatus.set('AUTHENTICATING');
      fixture.detectChanges();

      expect(component.locked()).toBe(true);

      authStatus.set('AUTHENTICATED');
      googleStatus.set('COMPLETED');

      expect(component.googleButtonAllowed()).toBe(false);

      const result = {
        kind: 'AUTHENTICATED',
          sessionLifecycleId: 1,
      } as Parameters<GoogleButtonMount['onResult']>[0];

      mount.onResult(result);

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');

      expect(component.form().password).toBe('');
      expect(component.form().confirmPassword).toBe('');

      expect(
        fixture.debugElement.query(
          By.directive(GoogleUsernameCompletion),
        ),
      ).toBeNull();

      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('releases a rejected enrollment completion without adopting another enrollment', async () => {
      const mount = await mountActualDirective();

      pendingIdentity = null;
      pendingEnrollment = null;

      googleStatus.set('AUTHENTICATING');
      fixture.detectChanges();

      googleStatus.set('COMPLETED');

      mount.onResult({
        kind: 'REGISTRATION_REQUIRED',
        fullName: 'Fixture Google User',
        expiresAt: '2099-01-01T00:00:00.000Z',
        enrollmentIdentity: Symbol('obsolete-enrollment'),
      });

      expect(googleUnmount).toHaveBeenCalled();
      expect(component.googleResultKind()).toBeNull();
      expect(component.enrollmentIdentity()).toBeNull();
      expect(component.locked()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(true);
      expect(component.message()).toContain('expired');
      expect(googleWorkflow.completeEnrollment)
        .not.toHaveBeenCalled();
    });

    it('preserves an accepted Google completion across an intermediate render', async () => {
      const mount = await mountActualDirective();

      fill();

      googleStatus.set('AUTHENTICATING');
      fixture.detectChanges();

      googleUnmount.mockClear();

      authStatus.set('AUTHENTICATED');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component.locked()).toBe(true);
      expect(googleUnmount).not.toHaveBeenCalled();

      googleStatus.set('COMPLETED');

      mount.onResult({
        kind: 'AUTHENTICATED',
          sessionLifecycleId: 1,
      } as Parameters<GoogleButtonMount['onResult']>[0]);

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');

      expect(component.form().password).toBe('');
      expect(component.form().confirmPassword).toBe('');
      expect(workflow.register).not.toHaveBeenCalled();
    });

    it('rejects duplicate existing-account completion callbacks', async () => {
      const mount = await mountActualDirective();

      const handler = vi.spyOn(
        component,
        'handleGoogleResult',
      );

      googleStatus.set('AUTHENTICATING');
      authStatus.set('AUTHENTICATED');
      googleStatus.set('COMPLETED');

      const result = {
        kind: 'AUTHENTICATED',
          sessionLifecycleId: 1,
      } as Parameters<GoogleButtonMount['onResult']>[0];

      mount.onResult(result);
      mount.onResult(result);

      expect(handler).toHaveBeenCalledTimes(1);

      expect(component.googleResultKind())
        .toBe('AUTHENTICATED');
    });

    it('rejects existing-account completion from a released mount', async () => {
      const mount = await mountActualDirective();

      authStatus.set('RESTORING');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(googleUnmount).toHaveBeenCalled();

      authStatus.set('AUTHENTICATED');
      googleStatus.set('COMPLETED');

      const result = {
        kind: 'AUTHENTICATED',
          sessionLifecycleId: 1,
      } as Parameters<GoogleButtonMount['onResult']>[0];

      mount.onResult(result);

      expect(component.googleResultKind()).toBeNull();
    });

    it('delivers enrollment completion through the actual directive', async () => {
      const mount = await mountActualDirective();

      const result = prepareEnrollmentResult();

      googleStatus.set('AUTHENTICATING');
      fixture.detectChanges();

      expect(component.locked()).toBe(true);

      googleStatus.set('COMPLETED');

      mount.onResult(result);

      fixture.detectChanges();

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');

      expect(
        fixture.debugElement.query(
          By.directive(GoogleUsernameCompletion),
        ),
      ).not.toBeNull();
    });

    it('does not accept a successful callback from a released directive', async () => {
      const mount = await mountActualDirective();

      authStatus.set('RESTORING');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(googleUnmount).toHaveBeenCalled();

      googleStatus.set('COMPLETED');

      mount.onResult(prepareEnrollmentResult());

      expect(component.googleResultKind()).toBeNull();
    });

    it('delivers a current enrollment result only once', async () => {
      const mount = await mountActualDirective();

      const result = prepareEnrollmentResult();

      const handler = vi.spyOn(
        component,
        'handleGoogleResult',
      );

      googleStatus.set('COMPLETED');

      mount.onResult(result);
      mount.onResult(result);

      expect(handler).toHaveBeenCalledTimes(1);

      expect(component.googleResultKind())
        .toBe('REGISTRATION_REQUIRED');
    });

    it('delivers a current failure without entering username completion', async () => {
      const mount = await mountActualDirective();

      googleStatus.set('AUTHENTICATING');
      fixture.detectChanges();

      googleStatus.set('UNAVAILABLE');

      mount.onResult({ kind: 'UNAVAILABLE' });

      expect(component.googleResultKind()).toBeNull();

      expect(component.message()).toContain(
        'Google sign-in could not be completed',
      );
    });
  });



  describe('Authenticated registration navigation', () => {
    const authenticated = {
      kind: 'AUTHENTICATED' as const,
      sessionLifecycleId: 1,
      account: {
        id: '11111111-1111-4111-8111-111111111111',
        fullName: 'Navigation Fixture',
        username: 'navigation_fixture',
        email: 'navigation@example.invalid',
        emailVerified: true,
        createdAt: '2026-12-11T12:00:00.000Z',
        updatedAt: '2026-12-11T12:00:00.000Z',
      },
    };

    function completeGoogleAuthentication(): void {
      authStatus.set('AUTHENTICATED');
      googleStatus.set('COMPLETED');
      component.handleGoogleResult(authenticated);
    }

    function recreate(destination: string | null): void {
      fixture.destroy();
      returnUrl = destination;
      fixture = TestBed.createComponent(Register);
      component = fixture.componentInstance;
      fixture.detectChanges();
    }

    it('navigates an existing Google account to the intended destination', async () => {
      completeGoogleAuthentication();
      await Promise.resolve();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/player-stats', 1,
      );

      expect(component.navigationRetryAvailable()).toBe(false);
      expect(component.navigating()).toBe(false);
    });

    it.each([
      null,
      '',
      'https://example.invalid',
      '//example.invalid',
      '/login',
      '/register',
      '/player-stats?unexpected=true',
    ])('uses home for an absent or unsafe destination: %s', async destination => {
      recreate(destination);
      completeGoogleAuthentication();
      await Promise.resolve();

      expect(navigate).toHaveBeenCalledExactlyOnceWith('/', 1);
    });

    it('rejects a successful callback while anonymous', () => {
      googleStatus.set('COMPLETED');
      component.handleGoogleResult(authenticated);

      expect(navigate).not.toHaveBeenCalled();
      expect(component.googleResultKind()).toBeNull();
    });

    it('rejects a successful callback for a replacement session', () => {
      mockEnrollmentLifecycleId = 2;
      completeGoogleAuthentication();

      expect(navigate).not.toHaveBeenCalled();
      expect(component.googleResultKind()).toBeNull();
    });

    it.each([NaN, Infinity, 1.5, -1])(
      'rejects an invalid or mismatched lifecycle: %s',
      lifecycleId => {
        authStatus.set('AUTHENTICATED');
        googleStatus.set('COMPLETED');

        component.handleGoogleResult({
          ...authenticated,
          sessionLifecycleId: lifecycleId,
        });

        expect(navigate).not.toHaveBeenCalled();
        expect(component.googleResultKind()).toBeNull();
      },
    );

    it('does not navigate twice for duplicate callbacks', async () => {
      completeGoogleAuthentication();
      component.handleGoogleResult(authenticated);

      await Promise.resolve();

      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('allows retry after failed navigation using the original lifecycle', async () => {
      navigate.mockResolvedValueOnce('FAILED');

      completeGoogleAuthentication();
      await Promise.resolve();

      expect(component.navigationRetryAvailable()).toBe(true);
      expect(component.message()).toContain('navigation failed');

      await component.continueAuthenticatedSession();

      expect(navigate.mock.calls).toEqual([
        ['/player-stats', 1],
        ['/player-stats', 1],
      ]);

      expect(component.navigationRetryAvailable()).toBe(false);
      expect(component.message()).toBe('');
    });

    it.each(['NOT_READY', 'IN_PROGRESS'])(
      'allows retry after navigation result %s',
      async result => {
        navigate.mockResolvedValueOnce(result);

        completeGoogleAuthentication();
        await Promise.resolve();

        expect(component.navigationRetryAvailable()).toBe(true);

        await component.continueAuthenticatedSession();

        expect(navigate).toHaveBeenCalledTimes(2);
        expect(component.navigationRetryAvailable()).toBe(false);
      },
    );

    it.each(['STALE_SESSION', 'NOT_AUTHENTICATED'])(
      'disables retry after navigation result %s',
      async result => {
        navigate.mockResolvedValueOnce(result);

        completeGoogleAuthentication();
        await Promise.resolve();

        expect(component.navigationRetryAvailable()).toBe(false);
        expect(component.message()).toContain('Account state changed');

        await component.continueAuthenticatedSession();

        expect(navigate).toHaveBeenCalledTimes(1);
      },
    );

    it('does not adopt a replacement session during retry', async () => {
      navigate.mockResolvedValueOnce('FAILED');

      completeGoogleAuthentication();
      await Promise.resolve();

      mockEnrollmentLifecycleId = 2;

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(component.navigationRetryAvailable()).toBe(false);
      expect(component.message()).toContain('Account state changed');
    });

    it('does not retry after the original session is cleared', async () => {
      navigate.mockResolvedValueOnce('FAILED');

      completeGoogleAuthentication();
      await Promise.resolve();

      authStatus.set('ANONYMOUS');

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);
      expect(component.navigationRetryAvailable()).toBe(false);
    });

    it('prevents overlapping navigation requests', async () => {
      let finish!: (result: string) => void;

      navigate.mockReturnValueOnce(
        new Promise<string>(resolve => { finish = resolve; }),
      );

      completeGoogleAuthentication();

      expect(component.navigating()).toBe(true);

      await component.continueAuthenticatedSession();

      expect(navigate).toHaveBeenCalledTimes(1);

      finish('NAVIGATED');
      await Promise.resolve();

      expect(component.navigating()).toBe(false);
    });

    it('rejects replacement of the session during pending navigation', async () => {
      let finish!: (result: string) => void;

      navigate.mockReturnValueOnce(
        new Promise<string>(resolve => { finish = resolve; }),
      );

      completeGoogleAuthentication();

      mockEnrollmentLifecycleId = 2;

      finish('NAVIGATED');
      await Promise.resolve();

      expect(component.navigationRetryAvailable()).toBe(false);
      expect(component.message()).toContain('Account state changed');
    });

    it('ignores navigation completion after component destruction', async () => {
      let finish!: (result: string) => void;

      navigate.mockReturnValueOnce(
        new Promise<string>(resolve => { finish = resolve; }),
      );

      completeGoogleAuthentication();

      fixture.destroy();

      finish('FAILED');
      await Promise.resolve();

      expect(component.navigationRetryAvailable()).toBe(false);
      expect(component.message()).toBe('');
    });

    it('offers retry after an unexpected navigation rejection', async () => {
      navigate.mockRejectedValueOnce(new Error('Fixture rejection'));

      completeGoogleAuthentication();
      await Promise.resolve();

      expect(component.navigationRetryAvailable()).toBe(true);
      expect(component.message()).toContain('navigation failed');
    });

    it('does not navigate after email registration', async () => {
      fill();

      await component.submit();

      expect(component.registered()).toBe(true);
      expect(component.message()).toContain('verify your email');
      expect(navigate).not.toHaveBeenCalled();
    });

    it('navigates completed Google enrollment using its original lifecycle', async () => {
      component.googleResultKind.set('REGISTRATION_REQUIRED');

      mockEnrollmentLifecycleId = 2;
      authStatus.set('AUTHENTICATED');

      component.handleEnrollmentAuthenticated(2);

      await Promise.resolve();

      expect(navigate).toHaveBeenCalledExactlyOnceWith(
        '/player-stats', 2,
      );
    });

    it('does not navigate a stale Google enrollment completion', () => {
      component.googleResultKind.set('REGISTRATION_REQUIRED');

      mockEnrollmentLifecycleId = 2;
      authStatus.set('AUTHENTICATED');

      component.handleEnrollmentAuthenticated(1);

      expect(navigate).not.toHaveBeenCalled();
      expect(component.googleResultKind()).toBe('REGISTRATION_REQUIRED');
    });

    it('renders a Continue button after navigation failure', async () => {
      navigate.mockResolvedValueOnce('FAILED');

      completeGoogleAuthentication();
      await Promise.resolve();

      fixture.detectChanges();

      const buttons = Array.from(
        fixture.nativeElement.querySelectorAll('button'),
      ) as HTMLButtonElement[];

      const button = buttons.find(
        element => element.textContent?.trim() === 'Continue',
      );

      expect(button).toBeDefined();
      expect(button?.disabled).toBe(false);

      button?.click();

      await Promise.resolve();

      expect(navigate).toHaveBeenCalledTimes(2);
    });
  });


  describe('Shared recovery restriction', () => {
    it('immediately blocks email and Google registration', () => {
      const recovery = TestBed.inject(AuthRecoveryService);

      recovery.requireRecovery();

      expect(component.recoveryRequired()).toBe(true);
      expect(component.registrationAllowed()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(false);
      expect(component.locked()).toBe(true);
    });

    it('preserves the restriction when Registration is recreated', () => {
      TestBed.inject(AuthRecoveryService).requireRecovery();

      fixture.destroy();

      fixture = TestBed.createComponent(Register);
      component = fixture.componentInstance;

      expect(component.recoveryRequired()).toBe(true);
      expect(component.registrationAllowed()).toBe(false);
      expect(component.googleButtonAllowed()).toBe(false);
    });
  });

});
