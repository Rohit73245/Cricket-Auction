import {
  Component,
  signal,
} from '@angular/core';

import {
  ComponentFixture,
  TestBed,
} from '@angular/core/testing';

import { By } from '@angular/platform-browser';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  GoogleButtonDirective,
} from './google-button.directive';

import {
  GoogleButtonCoordinatorService,
} from '../services/google-button-coordinator.service';

import type {
  GoogleButtonMount,
  GoogleButtonStatus,
} from '../services/google-button-coordinator.service';

import type {
  GoogleAuthenticationResult,
} from '../services/google-auth-workflow.service';

import {
  ThemeService,
} from '../../services/theme';

@Component({
  imports: [GoogleButtonDirective],
  template: `
    <div
      appGoogleButton
      [googleButtonEnabled]="enabled()"
      (googleResult)="receive($event)"
    ></div>
  `,
})
class HostComponent {
  readonly enabled = signal(true);

  readonly receive =
    vi.fn<(result: GoogleAuthenticationResult) => void>();
}

describe('GoogleButtonDirective', () => {
  let fixture: ComponentFixture<HostComponent>;

  let theme: ReturnType<typeof signal<'light' | 'dark'>>;

  let status: ReturnType<typeof signal<GoogleButtonStatus>>;

  let mount: ReturnType<
    typeof vi.fn<(options: GoogleButtonMount) => Promise<boolean>>
  >;

  let unmount: ReturnType<typeof vi.fn>;

  let rerender: ReturnType<typeof vi.fn>;

  let options: GoogleButtonMount | undefined;

  let width: number;

  let resizeCallback: (() => void) | undefined;

  let disconnect: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    theme = signal<'light' | 'dark'>('light');

    status = signal<GoogleButtonStatus>('IDLE');

    width = 320;

    options = undefined;

    resizeCallback = undefined;

    disconnect = vi.fn<() => void>();

    mount = vi.fn(async (value: GoogleButtonMount) => {
      options = value;
      status.set('READY');
      return true;
    });

    unmount = vi.fn(() => {
      status.set('IDLE');
    });

    rerender = vi.fn(() => true);

    vi.spyOn(
      HTMLElement.prototype,
      'clientWidth',
      'get',
    ).mockImplementation(() => width);

    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resizeCallback = callback;
        }

        observe(): void {}

        disconnect(): void {
          disconnect();
        }
      },
    );

    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        {
          provide: ThemeService,
          useValue: { theme },
        },
        {
          provide: GoogleButtonCoordinatorService,
          useValue: {
            status,
            mount,
            unmount,
            rerender,
          },
        },
      ],
    });

    fixture = TestBed.createComponent(HostComponent);
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('does not mount before initial rendering', () => {
    expect(mount).not.toHaveBeenCalled();
  });

  it('mounts once after rendering', async () => {
    await render();

    expect(mount).toHaveBeenCalledTimes(1);
    expect(options?.width).toBe(320);
    expect(options?.theme).toBe('light');
  });

  it('uses the existing dark theme', async () => {
    theme.set('dark');

    await render();

    expect(options?.theme).toBe('dark');
  });

  it('rerenders when the theme changes', async () => {
    await render();

    rerender.mockClear();

    theme.set('dark');

    await render();

    expect(rerender).toHaveBeenCalledWith(
      options?.parent,
      'dark',
      320,
    );

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('rerenders when the container width changes', async () => {
    await render();

    rerender.mockClear();

    width = 280;

    resizeCallback?.();

    await render();

    expect(rerender).toHaveBeenCalledWith(
      options?.parent,
      'light',
      280,
    );

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not mount with zero available width', async () => {
    width = 0;

    await render();

    expect(mount).not.toHaveBeenCalled();
  });

  it('mounts when a previously hidden container becomes visible', async () => {
    width = 0;

    await render();

    width = 320;

    resizeCallback?.();

    await render();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not mount when initially disabled', async () => {
    fixture.componentInstance.enabled.set(false);

    await render();

    expect(mount).not.toHaveBeenCalled();
  });

  it('releases its mount when disabled', async () => {
    await render();

    fixture.componentInstance.enabled.set(false);

    await render();

    expect(unmount).toHaveBeenCalledExactlyOnceWith(
      options?.parent,
    );
  });

  it('supports enabling an initially disabled button', async () => {
    fixture.componentInstance.enabled.set(false);

    await render();

    fixture.componentInstance.enabled.set(true);

    await render();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('emits the authentication result', async () => {
    await render();

    const result = {
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: '2026-12-12T16:00:00.000Z',
    } as const;

    options?.onResult(result);

    expect(
      fixture.componentInstance.receive,
    ).toHaveBeenCalledExactlyOnceWith(result);
  });

  it('ignores callbacks after disabling', async () => {
    await render();

    const previous = options;

    fixture.componentInstance.enabled.set(false);

    await render();

    previous?.onResult({ kind: 'UNAVAILABLE' });

    expect(
      fixture.componentInstance.receive,
    ).not.toHaveBeenCalled();
  });

  it('releases the mount and observer on destruction', async () => {
    await render();

    fixture.destroy();

    expect(unmount).toHaveBeenCalledExactlyOnceWith(
      options?.parent,
    );

    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('ignores callbacks after destruction', async () => {
    await render();

    const previous = options;

    const receive = fixture.componentInstance.receive;

    fixture.destroy();

    previous?.onResult({ kind: 'UNAVAILABLE' });

    expect(receive).not.toHaveBeenCalled();
  });

  it('does not automatically retry a failed mount', async () => {
    mount.mockResolvedValue(false);

    await render();

    theme.set('dark');

    await render();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not remount on repeated change detection', async () => {
    await render();
    await render();
    await render();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('ignores callbacks from a previous enable cycle', async () => {
    await render();

    const previous = options;

    fixture.componentInstance.enabled.set(false);

    await render();

    fixture.componentInstance.enabled.set(true);

    await render();

    expect(mount).toHaveBeenCalledTimes(2);

    previous?.onResult({ kind: 'UNAVAILABLE' });

    expect(
      fixture.componentInstance.receive,
    ).not.toHaveBeenCalled();

    options?.onResult({ kind: 'INVALID_CREDENTIALS' });

    expect(
      fixture.componentInstance.receive,
    ).toHaveBeenCalledExactlyOnceWith({
      kind: 'INVALID_CREDENTIALS',
    });
  });

  it('ignores a mount completion after destruction', async () => {
    let resolve!: (ready: boolean) => void;

    const pending = new Promise<boolean>(complete => {
      resolve = complete;
    });

    mount.mockImplementationOnce(value => {
      options = value;
      status.set('PREPARING');
      return pending;
    });

    await render();

    expect(mount).toHaveBeenCalledTimes(1);

    fixture.destroy();

    rerender.mockClear();

    resolve(true);

    await pending;
    await Promise.resolve();

    expect(rerender).not.toHaveBeenCalled();
    expect(unmount).toHaveBeenCalledTimes(1);
  });

  it('ignores a mount completion after disabling', async () => {
    let resolve!: (ready: boolean) => void;

    const pending = new Promise<boolean>(complete => {
      resolve = complete;
    });

    mount.mockImplementationOnce(value => {
      options = value;
      status.set('PREPARING');
      return pending;
    });

    await render();

    fixture.componentInstance.enabled.set(false);

    await render();

    rerender.mockClear();

    resolve(true);

    await pending;
    await Promise.resolve();

    expect(rerender).not.toHaveBeenCalled();
    expect(unmount).toHaveBeenCalledTimes(1);
  });

  it('uses the latest theme and width after preparation', async () => {
    let resolve!: (ready: boolean) => void;

    const pending = new Promise<boolean>(complete => {
      resolve = complete;
    });

    mount.mockImplementationOnce(value => {
      options = value;
      status.set('PREPARING');
      return pending;
    });

    await render();

    theme.set('dark');

    width = 275;

    resizeCallback?.();

    await render();

    expect(rerender).not.toHaveBeenCalled();

    status.set('READY');

    resolve(true);

    await pending;
    await Promise.resolve();

    expect(rerender).toHaveBeenLastCalledWith(
      options?.parent,
      'dark',
      275,
    );

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not let an obsolete rejection release a newer mount', async () => {
    let reject!: (reason: Error) => void;

    const pending = new Promise<boolean>((_, fail) => {
      reject = fail;
    });

    mount.mockImplementationOnce(value => {
      options = value;
      status.set('PREPARING');
      return pending;
    });

    await render();

    fixture.componentInstance.enabled.set(false);

    await render();

    fixture.componentInstance.enabled.set(true);

    await render();

    expect(mount).toHaveBeenCalledTimes(2);

    unmount.mockClear();

    reject(new Error('Obsolete mount failure'));

    await Promise.resolve();
    await Promise.resolve();

    expect(unmount).not.toHaveBeenCalled();
  });

  it('ignores resize notifications after destruction', async () => {
    await render();

    const previousResize = resizeCallback;

    fixture.destroy();

    rerender.mockClear();

    width = 200;

    previousResize?.();

    await Promise.resolve();

    expect(rerender).not.toHaveBeenCalled();
    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not automatically renew an expired challenge', async () => {
    await render();

    status.set('EXPIRED');

    rerender.mockClear();

    theme.set('dark');

    await render();

    expect(mount).toHaveBeenCalledTimes(1);
    expect(rerender).not.toHaveBeenCalled();
  });

  it('does not automatically retry when the coordinator is busy', async () => {
    mount.mockImplementationOnce(async value => {
      options = value;
      return false;
    });

    await render();

    status.set('IDLE');

    await render();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('allows a fresh enable cycle after an unsuccessful mount', async () => {
    mount.mockResolvedValueOnce(false);

    await render();

    fixture.componentInstance.enabled.set(false);

    await render();

    fixture.componentInstance.enabled.set(true);

    await render();

    expect(mount).toHaveBeenCalledTimes(2);
  });

  function directive(): GoogleButtonDirective {
    return fixture.debugElement
      .query(By.directive(GoogleButtonDirective))
      .injector.get(GoogleButtonDirective);
  }

  it('does not offer retry before rendering', () => {
    fixture.detectChanges();

    expect(directive().retryAvailable()).toBe(false);
  });

  it('does not offer retry for a ready Google button', async () => {
    await render();

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('offers manual retry after challenge expiration', async () => {
    await render();

    status.set('EXPIRED');

    expect(directive().retryAvailable()).toBe(true);

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('mounts a fresh button following explicit retry', async () => {
    await render();

    status.set('EXPIRED');

    directive().retry();

    await render();

    expect(mount).toHaveBeenCalledTimes(2);
    expect(directive().retryAvailable()).toBe(false);
  });

  it('allows retry after an unavailable result', async () => {
    await render();

    status.set('UNAVAILABLE');

    expect(directive().retryAvailable()).toBe(true);

    directive().retry();

    await render();

    expect(mount).toHaveBeenCalledTimes(2);
  });

  it('allows retry after a rejected mount settles', async () => {
    mount.mockResolvedValueOnce(false);

    await render();

    expect(directive().retryAvailable()).toBe(true);

    directive().retry();

    await render();

    expect(mount).toHaveBeenCalledTimes(2);
    expect(directive().retryAvailable()).toBe(false);
  });

  it('preserves retry availability while a coordinator remains busy', async () => {
    mount.mockResolvedValueOnce(false);
    mount.mockResolvedValueOnce(false);

    await render();

    directive().retry();

    await render();

    expect(mount).toHaveBeenCalledTimes(2);
    expect(directive().retryAvailable()).toBe(true);

    await render();

    expect(mount).toHaveBeenCalledTimes(2);

    directive().retry();

    await render();

    expect(mount).toHaveBeenCalledTimes(3);
    expect(directive().retryAvailable()).toBe(false);
  });

  it('prevents repeated retries during pending preparation', async () => {
    await render();

    status.set('EXPIRED');

    let resolve!: (ready: boolean) => void;

    const pending = new Promise<boolean>(complete => {
      resolve = complete;
    });

    mount.mockImplementationOnce(value => {
      options = value;
      status.set('PREPARING');
      return pending;
    });

    directive().retry();
    directive().retry();
    directive().retry();

    expect(mount).toHaveBeenCalledTimes(2);
    expect(directive().retryAvailable()).toBe(false);

    status.set('READY');

    resolve(true);

    await pending;
    await render();

    expect(mount).toHaveBeenCalledTimes(2);
  });

  it('does not offer retry when Google is unconfigured', async () => {
    mount.mockImplementationOnce(async () => {
      status.set('NOT_CONFIGURED');
      return false;
    });

    await render();

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not retry during authentication', async () => {
    await render();

    status.set('AUTHENTICATING');

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
    expect(unmount).not.toHaveBeenCalled();
  });

  it('does not retry after successful authentication', async () => {
    await render();

    status.set('COMPLETED');

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
    expect(unmount).not.toHaveBeenCalled();
  });

  it('does not retry when disabled', async () => {
    await render();

    status.set('EXPIRED');

    fixture.componentInstance.enabled.set(false);

    await render();

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('does not retry when the container has no width', async () => {
    await render();

    status.set('EXPIRED');

    width = 0;

    resizeCallback?.();

    await render();

    expect(directive().retryAvailable()).toBe(false);

    directive().retry();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('ignores explicit retry after destruction', async () => {
    await render();

    const instance = directive();

    status.set('EXPIRED');

    fixture.destroy();

    instance.retry();

    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('ignores callbacks from an expired mount after retry', async () => {
    await render();

    const previous = options;

    status.set('EXPIRED');

    directive().retry();

    await render();

    previous?.onResult({ kind: 'UNAVAILABLE' });

    expect(
      fixture.componentInstance.receive,
    ).not.toHaveBeenCalled();

    options?.onResult({ kind: 'INVALID_CREDENTIALS' });

    expect(
      fixture.componentInstance.receive,
    ).toHaveBeenCalledExactlyOnceWith({
      kind: 'INVALID_CREDENTIALS',
    });
  });

  describe('Google completion callback protection', () => {
    const enrollmentResult = {
      kind: 'REGISTRATION_REQUIRED',
      enrollmentIdentity: Symbol('fixture-enrollment'),
      fullName: 'Fixture User',
      expiresAt: '2026-12-12T16:00:00.000Z',
    } as const;

    it('delivers a completed enrollment result', async () => {
      await render();

      status.set('COMPLETED');

      options?.onResult(enrollmentResult);

      expect(
        fixture.componentInstance.receive,
      ).toHaveBeenCalledExactlyOnceWith(enrollmentResult);
    });

    it('delivers a result only once per mount', async () => {
      await render();

      status.set('COMPLETED');

      options?.onResult(enrollmentResult);
      options?.onResult(enrollmentResult);

      expect(
        fixture.componentInstance.receive,
      ).toHaveBeenCalledExactlyOnceWith(enrollmentResult);
    });

    it('rejects successful results after mount release', async () => {
      await render();

      const previous = options;

      fixture.componentInstance.enabled.set(false);

      await render();

      status.set('COMPLETED');

      previous?.onResult(enrollmentResult);

      expect(
        fixture.componentInstance.receive,
      ).not.toHaveBeenCalled();
    });

    it('rejects successful results after destruction', async () => {
      await render();

      const previous = options;
      const receive = fixture.componentInstance.receive;

      fixture.destroy();

      status.set('COMPLETED');

      previous?.onResult(enrollmentResult);

      expect(receive).not.toHaveBeenCalled();
    });

    it('rejects successful results from a previous mount', async () => {
      await render();

      const previous = options;

      fixture.componentInstance.enabled.set(false);
      await render();

      fixture.componentInstance.enabled.set(true);
      await render();

      status.set('COMPLETED');

      previous?.onResult(enrollmentResult);

      expect(
        fixture.componentInstance.receive,
      ).not.toHaveBeenCalled();

      options?.onResult(enrollmentResult);

      expect(
        fixture.componentInstance.receive,
      ).toHaveBeenCalledExactlyOnceWith(enrollmentResult);
    });

    it('does not deliver another result after completion', async () => {
      await render();

      status.set('COMPLETED');

      options?.onResult(enrollmentResult);
      options?.onResult({ kind: 'UNAVAILABLE' });

      expect(
        fixture.componentInstance.receive,
      ).toHaveBeenCalledExactlyOnceWith(enrollmentResult);
    });
  });


});
