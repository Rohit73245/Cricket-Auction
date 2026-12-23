import { describe, expect, it, vi } from 'vitest';
import { Register } from './register';

function fixture() {
  const navigate = vi.fn().mockResolvedValue(true);
  const preventDefault = vi.fn();
  const recoveryRequired = vi.fn().mockReturnValue(true);
  const recoveryRetrying = vi.fn().mockReturnValue(false);
  const submitting = vi.fn().mockReturnValue(false);
  const googleAuthenticating = vi.fn().mockReturnValue(false);

  const component = {
    destroyed: false,
    submitting,
    googleAuthenticating,
    recoveryRequired,
    recoveryRetrying,
    router: { navigate },
    intendedDestination: '/player-stats',
    message: { set: vi.fn() },
  };

  const event = { preventDefault } as unknown as MouseEvent;

  const invoke = () =>
    Register.prototype.openLogin.call(
      component as unknown as Register,
      event,
    );

  return {
    component,
    navigate,
    preventDefault,
    recoveryRequired,
    recoveryRetrying,
    submitting,
    googleAuthenticating,
    invoke,
  };
}

describe('Register recovery navigation security', () => {
  it('allows login navigation while recovery remains restricted', async () => {
    const f = fixture();

    await f.invoke();

    expect(f.preventDefault).toHaveBeenCalledOnce();

    expect(f.navigate).toHaveBeenCalledExactlyOnceWith(
      ['/login'],
      {
        queryParams: {
          returnUrl: '/player-stats',
        },
      },
    );

    expect(f.recoveryRequired()).toBe(true);
  });

  it('blocks navigation during an active recovery retry', async () => {
    const f = fixture();

    f.recoveryRetrying.mockReturnValue(true);

    await f.invoke();

    expect(f.preventDefault).toHaveBeenCalledOnce();
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.recoveryRequired()).toBe(true);
  });

  it('blocks navigation during registration submission', async () => {
    const f = fixture();

    f.submitting.mockReturnValue(true);

    await f.invoke();

    expect(f.navigate).not.toHaveBeenCalled();
  });

  it('blocks navigation during Google authentication', async () => {
    const f = fixture();

    f.googleAuthenticating.mockReturnValue(true);

    await f.invoke();

    expect(f.navigate).not.toHaveBeenCalled();
  });

  it('blocks navigation after component destruction', async () => {
    const f = fixture();

    f.component.destroyed = true;

    await f.invoke();

    expect(f.navigate).not.toHaveBeenCalled();
  });
});
