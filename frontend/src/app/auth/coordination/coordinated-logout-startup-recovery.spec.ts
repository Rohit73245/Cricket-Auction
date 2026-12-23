import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserAuthCoordinationService } from './browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from './coordinated-auth-startup.service';

const requestId = '11111111-1111-4111-8111-111111111111';

const operationId = '22222222-2222-4222-8222-222222222222';

const preparationReadiness = 'LOGOUT_PREPARATION_RECOVERY_REQUIRED';

const operationReadiness = 'LOGOUT_OPERATION_RECOVERY_REQUIRED';

function committed() {
  return {
    kind: 'LOGOUT_COMMITTED',
    operationId,
    originalRevision: '7',
    contextRevision: '8',
  };
}

function fixture() {
  const revision = signal(0n);
  let available = true;

  const isAvailable = vi.fn(() => available);

  const isCurrent = vi.fn((expected: bigint) => available && revision() === expected);

  const inspectStartup = vi.fn(async (): Promise<unknown> => ({
    kind: 'COMPLETED',
    value: operationReadiness,
  }));

  const inspectCoordinatedLogout = vi.fn(async (): Promise<unknown> => ({
    kind: 'COMPLETED',
    value: committed(),
  }));

  const executeCoordinatedLogout = vi.fn();
  const resumeCoordinatedLogout = vi.fn();
  const cancelCoordinatedLogoutPreparation = vi.fn();
  const acknowledgeCoordinatedLogout = vi.fn();
  const finalizeAcknowledgedLogout = vi.fn();
  const executeRestoration = vi.fn();

  TestBed.configureTestingModule({
    providers: [
      {
        provide: BrowserAuthCoordinationService,
        useValue: {
        inspectExpiredCoordinatedLogout: vi.fn(
          async () => ({
            kind: 'COMPLETED',
            value: { kind: 'NOT_ELIGIBLE' },
          }),
        ),
          isAvailable,
          isCurrent,
          invalidationRevision: revision.asReadonly(),
          inspectStartup,
          inspectCoordinatedLogout,
          executeCoordinatedLogout,
          resumeCoordinatedLogout,
          cancelCoordinatedLogoutPreparation,
          acknowledgeCoordinatedLogout,
          finalizeAcknowledgedLogout,
          executeRestoration,
        },
      },
    ],
  });

  const service = TestBed.inject(CoordinatedAuthStartupService);

  const verifyNoMutation = () => {
    for (const mutation of [
      executeCoordinatedLogout,
      resumeCoordinatedLogout,
      cancelCoordinatedLogoutPreparation,
      acknowledgeCoordinatedLogout,
      finalizeAcknowledgedLogout,
      executeRestoration,
    ]) {
      expect(mutation).not.toHaveBeenCalled();
    }
  };

  return {
    service,
    revision,
    isAvailable,
    isCurrent,
    inspectStartup,
    inspectCoordinatedLogout,
    verifyNoMutation,
    closeRuntime: () => {
      available = false;
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Explicit interrupted logout startup discovery', () => {
  it('performs no discovery during construction', () => {
    const f = fixture();

    expect(f.inspectStartup).not.toHaveBeenCalled();

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('keeps ordinary startup classification free of logout HTTP discovery', async () => {
    const f = fixture();

    expect(await f.service.initialize()).toBe(operationReadiness);

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('discovers an authoritative committed logout without mutation', async () => {
    const f = fixture();

    const result = await f.service.inspectLogoutRecovery();

    expect(result).toEqual(committed());
    expect(Object.isFrozen(result)).toBe(true);

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);

    expect(f.inspectCoordinatedLogout).toHaveBeenCalledTimes(1);

    f.verifyNoMutation();
  });

  it('does not authorize execution of a pending logout', async () => {
    const f = fixture();

    f.inspectCoordinatedLogout.mockResolvedValue({
      kind: 'COMPLETED',
      value: {
        kind: 'PENDING',
        operationId,
        originalRevision: '7',
        contextRevision: '7',
      },
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'PENDING',
      operationId,
      originalRevision: '7',
      contextRevision: '7',
    });

    f.verifyNoMutation();
  });

  it.each([
    {
      kind: 'PREPARATION_ABANDONABLE',
      requestId,
      operationId,
      expiresAt: '2026-12-20T12:00:00.000Z',
    },
    {
      kind: 'PREPARATION_NOT_RECORDED',
      requestId,
    },
    {
      kind: 'PREPARATION_CANCELLED',
      requestId,
    },
  ])('preserves preparation discovery outcome $kind', async (outcome) => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: preparationReadiness,
    });

    f.inspectCoordinatedLogout.mockResolvedValue({
      kind: 'COMPLETED',
      value: outcome,
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual(outcome);

    f.verifyNoMutation();
  });

  it.each([
    'CONTEXT_REQUIRED',
    'CONTEXT_CONFIRMATION_REQUIRED',
    'CONTEXT_AVAILABLE',
    'RESTORATION_REQUIRED',
    'PREPARATION_RECOVERY_REQUIRED',
    'OPERATION_RECOVERY_REQUIRED',
  ])('does not invoke logout discovery for %s', async (value) => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value,
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'NOT_APPLICABLE',
    });

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('preserves uncertain startup as unconfirmed', async () => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it.each(['BUSY', 'UNAVAILABLE', 'UNCONFIRMED'])(
    'preserves startup lock failure %s',
    async (kind) => {
      const f = fixture();

      f.inspectStartup.mockResolvedValue({ kind });

      expect(await f.service.inspectLogoutRecovery()).toEqual({ kind });

      expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

      f.verifyNoMutation();
    },
  );

  it.each(['BUSY', 'UNAVAILABLE', 'UNCONFIRMED'])(
    'preserves recovery lock failure %s',
    async (kind) => {
      const f = fixture();

      f.inspectCoordinatedLogout.mockResolvedValue({
        kind,
      });

      expect(await f.service.inspectLogoutRecovery()).toEqual({ kind });

      f.verifyNoMutation();
    },
  );

  it.each([
    { kind: 'NO_LOCAL_LOGOUT' },
    {
      kind: 'CANCELLATION_CONFIRMED',
      requestId,
    },
    {
      kind: 'PREPARATION_CANCELLED',
      requestId,
    },
  ])('rejects incompatible operation discovery outcome $kind', async (value) => {
    const f = fixture();

    f.inspectCoordinatedLogout.mockResolvedValue({
      kind: 'COMPLETED',
      value,
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'UNCONFIRMED',
    });

    f.verifyNoMutation();
  });

  it('rejects a committed response after preparation classification', async () => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: preparationReadiness,
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'UNCONFIRMED',
    });

    f.verifyNoMutation();
  });

  it('rejects invalidation before startup inspection', async () => {
    const f = fixture();

    f.isCurrent.mockReturnValue(false);

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.inspectStartup).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('rejects cross-tab invalidation during startup classification', async () => {
    const f = fixture();

    f.inspectStartup.mockImplementation(async () => {
      f.revision.update((value) => value + 1n);

      return {
        kind: 'COMPLETED',
        value: operationReadiness,
      };
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('rejects cross-tab invalidation during authoritative status discovery', async () => {
    const f = fixture();

    f.inspectCoordinatedLogout.mockImplementation(async () => {
      f.revision.update((value) => value + 1n);

      return {
        kind: 'COMPLETED',
        value: committed(),
      };
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'SUPERSEDED',
    });

    f.verifyNoMutation();
  });

  it('rejects runtime closure during recovery discovery', async () => {
    const f = fixture();

    f.inspectCoordinatedLogout.mockImplementation(async () => {
      f.closeRuntime();

      return {
        kind: 'COMPLETED',
        value: committed(),
      };
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'SUPERSEDED',
    });

    f.verifyNoMutation();
  });

  it('rejects an unavailable runtime before discovery', async () => {
    const f = fixture();

    f.closeRuntime();

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.inspectStartup).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('does not reuse cached startup classification', async () => {
    const f = fixture();

    await f.service.initialize();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    });

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'NOT_APPLICABLE',
    });

    expect(f.inspectStartup).toHaveBeenCalledTimes(2);

    expect(f.inspectCoordinatedLogout).not.toHaveBeenCalled();

    f.verifyNoMutation();
  });

  it('permits a fresh explicitly requested discovery without automatic retry', async () => {
    const f = fixture();

    f.inspectCoordinatedLogout.mockRejectedValueOnce(new Error('Status uncertain'));

    expect(await f.service.inspectLogoutRecovery()).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(f.inspectCoordinatedLogout).toHaveBeenCalledTimes(1);

    expect(await f.service.inspectLogoutRecovery()).toEqual(committed());

    expect(f.inspectCoordinatedLogout).toHaveBeenCalledTimes(2);

    f.verifyNoMutation();
  });
});
