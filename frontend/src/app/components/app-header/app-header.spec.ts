import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppHeader } from './app-header';
import { AuthStateService } from '../../auth/state/auth-state.service';
import {
  AuthLogoutService,
  type LogoutWorkflowResult,
} from '../../auth/services/auth-logout.service';

describe('AppHeader authentication integration', () => {
  const status = signal<'UNINITIALIZED' | 'RESTORING' | 'ANONYMOUS' | 'AUTHENTICATED'>('ANONYMOUS');

  const account = signal<{ username: string } | null>(null);

  const logout = vi.fn(async (): Promise<LogoutWorkflowResult> => ({
    kind: 'LOGGED_OUT',
  }));

  beforeEach(async () => {
    status.set('ANONYMOUS');
    account.set(null);
    logout.mockReset();

    logout.mockResolvedValue({ kind: 'LOGGED_OUT' });

    await TestBed.configureTestingModule({
      imports: [AppHeader],
      providers: [
        provideRouter([]),
        {
          provide: AuthStateService,
          useValue: {
            status,
            account,
            isAuthenticated: computed(() => status() === 'AUTHENTICATED'),
          },
        },
        {
          provide: AuthLogoutService,
          useValue: { logout },
        },
      ],
    }).compileComponents();
  });

  function authenticate(): void {
    account.set({ username: 'cricket_test_01' });
    status.set('AUTHENTICATED');
  }

  it('shows login and registration only for anonymous users', () => {
    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.auth-login')).not.toBeNull();
    expect(element.querySelector('.auth-register')).not.toBeNull();
    expect(element.querySelector('.auth-logout')).toBeNull();
  });

  it('shows the username and logout for authenticated users', () => {
    authenticate();

    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.auth-username')?.textContent).toContain('cricket_test_01');

    expect(element.querySelector('.auth-logout')).not.toBeNull();
    expect(element.querySelector('.auth-login')).toBeNull();
    expect(element.querySelector('.auth-register')).toBeNull();
  });

  it('does not expose account controls during restoration', () => {
    status.set('RESTORING');

    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.auth-login')).toBeNull();
    expect(element.querySelector('.auth-register')).toBeNull();
    expect(element.querySelector('.auth-logout')).toBeNull();
  });

  it('does not expose account controls before initialization', () => {
    status.set('UNINITIALIZED');

    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.auth-login')).toBeNull();
    expect(fixture.nativeElement.querySelector('.auth-logout')).toBeNull();
  });

  it('delegates a logout button click to the existing service', async () => {
    authenticate();

    logout.mockImplementationOnce(async () => {
      status.set('ANONYMOUS');
      account.set(null);
      return { kind: 'LOGGED_OUT' };
    });

    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector('.auth-logout') as HTMLButtonElement;

    button.click();

    await fixture.whenStable();
    fixture.detectChanges();

    expect(logout).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('.auth-login')).not.toBeNull();
  });

  it('prevents duplicate logout submissions', async () => {
    authenticate();

    let resolve!: (value: LogoutWorkflowResult) => void;

    logout.mockImplementationOnce(
      () =>
        new Promise<LogoutWorkflowResult>((done) => {
          resolve = done;
        }),
    );

    const fixture = TestBed.createComponent(AppHeader);
    fixture.detectChanges();

    const component = fixture.componentInstance;
    const first = component.logout();

    fixture.detectChanges();

    expect(component.logoutPending()).toBe(true);

    expect(fixture.nativeElement.querySelector('.auth-logout').disabled).toBe(true);

    await component.logout();

    expect(logout).toHaveBeenCalledTimes(1);

    resolve({ kind: 'LOGGED_OUT' });

    await first;

    expect(component.logoutPending()).toBe(false);
  });

  it('does not invoke logout for an anonymous user', async () => {
    const fixture = TestBed.createComponent(AppHeader);

    await fixture.componentInstance.logout();

    expect(logout).not.toHaveBeenCalled();
  });

  it.each(['REVOCATION_UNCONFIRMED', 'SUPERSEDED', 'BUSY', 'NOT_INITIALIZED'] as const)(
    'preserves state for %s',
    async (kind) => {
      authenticate();

      logout.mockResolvedValueOnce({ kind });

      const fixture = TestBed.createComponent(AppHeader);
      fixture.detectChanges();

      await fixture.componentInstance.logout();

      expect(status()).toBe('AUTHENTICATED');
      expect(fixture.componentInstance.logoutError()).not.toBe('');
      expect(fixture.componentInstance.logoutPending()).toBe(false);
    },
  );

  it('does not claim successful logout after an unexpected error', async () => {
    authenticate();

    logout.mockRejectedValueOnce(new Error('Transport failure'));

    const fixture = TestBed.createComponent(AppHeader);

    await fixture.componentInstance.logout();

    expect(status()).toBe('AUTHENTICATED');
    expect(fixture.componentInstance.logoutError()).toContain('could not be confirmed');
  });
});
