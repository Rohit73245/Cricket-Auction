import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BrowserAuthCoordinationService,
} from './browser-auth-coordination.service';

import {
  CoordinatedAuthStartupService,
} from './coordinated-auth-startup.service';

function fixture(available = true) {
  const revision = signal(0n);

  const isAvailable = vi.fn(() => available);

  const isCurrent = vi.fn(
    (expected: bigint) =>
      available && revision() === expected,
  );

  const inspectStartup = vi.fn(
    async (): Promise<unknown> => ({
      kind: 'COMPLETED',
      value: 'CONTEXT_AVAILABLE',
    }),
  );

  TestBed.configureTestingModule({
    providers: [{
      provide: BrowserAuthCoordinationService,
      useValue: {
        isAvailable,
        isCurrent,
        invalidationRevision: revision.asReadonly(),
        inspectStartup,
      },
    }],
  });

  const service = TestBed.inject(
    CoordinatedAuthStartupService,
  );

  return {
    service,
    revision,
    isAvailable,
    isCurrent,
    inspectStartup,
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('Coordinated authentication startup', () => {
  it('does not inspect during construction', () => {
    const f = fixture();

    expect(f.service.status()).toBe('NOT_STARTED');
    expect(f.service.result()).toBeNull();
    expect(f.inspectStartup).not.toHaveBeenCalled();
    expect(f.isAvailable).not.toHaveBeenCalled();
  });

  it.each([
    'CONTEXT_REQUIRED',
    'CONTEXT_CONFIRMATION_REQUIRED',
    'CONTEXT_AVAILABLE',
    'RESTORATION_REQUIRED',
    'PREPARATION_RECOVERY_REQUIRED',
    'OPERATION_RECOVERY_REQUIRED',
    'LOGOUT_PREPARATION_RECOVERY_REQUIRED',
    'LOGOUT_OPERATION_RECOVERY_REQUIRED',
    'RECOVERY_REQUIRED',
  ])('preserves readiness %s', async value => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({
      kind: 'COMPLETED',
      value,
    });

    expect(await f.service.initialize()).toBe(value);
    expect(f.service.status()).toBe('COMPLETED');
    expect(f.service.result()).toBe(value);
    expect(f.inspectStartup).toHaveBeenCalledTimes(1);
  });

  it.each([
    'BUSY', 'UNAVAILABLE', 'UNCONFIRMED',
  ])('preserves lock failure %s', async kind => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue({ kind });

    expect(await f.service.initialize()).toBe(kind);
    expect(f.service.result()).toBe(kind);
  });

  it('fails closed when runtime is unsupported', async () => {
    const f = fixture(false);

    expect(await f.service.initialize()).toBe(
      'UNAVAILABLE',
    );

    expect(f.inspectStartup).not.toHaveBeenCalled();
  });

  it('shares one startup operation', async () => {
    const f = fixture();

    const first = f.service.initialize();
    const second = f.service.initialize();

    expect(first).toBe(second);
    expect(f.service.status()).toBe('RUNNING');

    await first;

    expect(f.service.initialize()).toBe(first);
    expect(f.inspectStartup).toHaveBeenCalledTimes(1);
  });

  it('rejects invalidation before inspection', async () => {
    const f = fixture();

    f.isCurrent.mockReturnValue(false);

    expect(await f.service.initialize()).toBe(
      'SUPERSEDED',
    );

    expect(f.inspectStartup).not.toHaveBeenCalled();
  });

  it('rejects invalidation during inspection', async () => {
    const f = fixture();

    f.inspectStartup.mockImplementation(async () => {
      f.revision.update(value => value + 1n);

      return {
        kind: 'COMPLETED',
        value: 'CONTEXT_AVAILABLE',
      };
    });

    expect(await f.service.initialize()).toBe(
      'SUPERSEDED',
    );
  });

  it('rejects runtime closure during inspection', async () => {
    const f = fixture();

    f.isCurrent
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    expect(await f.service.initialize()).toBe(
      'SUPERSEDED',
    );
  });

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNKNOWN' },
    { kind: 'COMPLETED', value: 'AUTHENTICATED' },
    { kind: 'COMPLETED', value: null },
  ])('rejects invalid response %#', async response => {
    const f = fixture();

    f.inspectStartup.mockResolvedValue(response);

    expect(await f.service.initialize()).toBe(
      'UNCONFIRMED',
    );
  });

  it('sanitizes inspection errors', async () => {
    const f = fixture();

    f.inspectStartup.mockRejectedValue(
      new Error('private failure details'),
    );

    expect(await f.service.initialize()).toBe(
      'UNCONFIRMED',
    );

    expect(f.service.status()).toBe('COMPLETED');
  });

  it('starts without blocking application bootstrap', async () => {
    const f = fixture();

    expect(f.service.start()).toBeUndefined();

    expect(await f.service.initialize()).toBe(
      'CONTEXT_AVAILABLE',
    );

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);
  });

  it('never automatically retries a failed inspection', async () => {
    const f = fixture();

    f.inspectStartup.mockRejectedValue(
      new Error('interrupted'),
    );

    expect(await f.service.initialize()).toBe(
      'UNCONFIRMED',
    );

    expect(await f.service.initialize()).toBe(
      'UNCONFIRMED',
    );

    expect(f.inspectStartup).toHaveBeenCalledTimes(1);
  });
});
