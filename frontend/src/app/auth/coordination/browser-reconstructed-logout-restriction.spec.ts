import { signal } from '@angular/core';

import { describe, expect, it, vi } from 'vitest';

import type { BrowserAuthLock } from './browser-auth-lock';

import { BrowserCoordinationStorage } from './browser-coordination-storage';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import { BrowserStartupReadiness } from './browser-startup-readiness';

import {
  acceptLogoutPreparationMetadata,
  beginLogoutPreparationMetadata,
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const FUTURE = '2026-12-20T12:00:00.000Z';

const requestId = '11111111-1111-4111-8111-111111111111';

const operationId = '22222222-2222-4222-8222-222222222222';

function fixture() {
  const stable = parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '7',
      expiresAt: FUTURE,
    },
    operation: null,
    preparation: null,
    refresh: {
      slot: 'b'.repeat(64),
      generation: '4',
      expiresAt: FUTURE,
    },
  });

  const preparation = beginLogoutPreparationMetadata(stable, requestId);

  const operation = acceptLogoutPreparationMetadata(preparation, {
    requestId,
    operationId,
    kind: 'SESSION_LOGOUT',
    operationSlot: 'c'.repeat(64),
    expiresAt: FUTURE,
  });

  let raw: string | null = JSON.stringify(stable);
  let busy = false;

  const revision = signal(0n);

  const getItem = vi.fn(() => raw);
  const setItem = vi.fn();

  const storage = new BrowserCoordinationStorage({
    getItem,
    setItem,
  });

  const restriction = new BrowserRevocationRestriction();

  const lock = {
    run: async <T>(callback: () => Promise<T>) =>
      busy
        ? { kind: 'BUSY' as const }
        : {
            kind: 'COMPLETED' as const,
            value: await callback(),
          },
  } as unknown as BrowserAuthLock;

  const readiness = new BrowserStartupReadiness(
    lock,
    storage,
    () => NOW,
    restriction,
    revision.asReadonly(),
  );

  const owner = {
    kind: 'LOGOUT' as const,
    generation: 7,
    lifecycleId: 9,
    userId: 'original-user',
    sessionId: '33333333-3333-4333-8333-333333333333',
    contextSlot: stable.context.slot,
    originalRevision: stable.context.revision,
    requestId,
  };

  return {
    stable,
    preparation,
    operation,
    revision,
    restriction,
    readiness,
    getItem,
    setItem,
    owner,
    replace: (metadata: unknown) => {
      raw = metadata === null ? null : JSON.stringify(metadata);
    },
    makeBusy: () => {
      busy = true;
    },
  };
}

describe('Reconstructed logout recovery restriction', () => {
  it('does not activate the restriction before coordinated inspection', () => {
    const f = fixture();

    expect(f.restriction.required()).toBe(false);

    expect(f.getItem).not.toHaveBeenCalled();
  });

  it('resolves an ordinary verified startup inspection', async () => {
    const f = fixture();

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RESTORATION_REQUIRED',
    });

    expect(f.restriction.required()).toBe(false);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it.each(['preparation', 'operation'] as const)(
    'reconstructs restriction for an unresolved logout %s',
    async (kind) => {
      const f = fixture();

      f.replace(f[kind]);

      const result = await f.readiness.inspect();

      expect(result).toEqual({
        kind: 'COMPLETED',
        value:
          kind === 'preparation'
            ? 'LOGOUT_PREPARATION_RECOVERY_REQUIRED'
            : 'LOGOUT_OPERATION_RECOVERY_REQUIRED',
      });

      expect(f.restriction.required()).toBe(true);
      expect(f.setItem).not.toHaveBeenCalled();
    },
  );

  it('retains restriction after a previously observed marker disappears', async () => {
    const f = fixture();

    f.replace(f.operation);

    await f.readiness.inspect();

    f.replace(null);
    f.revision.update((value) => value + 1n);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(true);

    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('does not release reconstructed ownership from ordinary metadata alone', async () => {
    const f = fixture();

    f.replace(f.preparation);

    await f.readiness.inspect();

    f.replace(f.stable);
    f.revision.update((value) => value + 1n);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(true);
  });

  it('fails closed when a different unresolved marker appears', async () => {
    const f = fixture();

    f.replace(f.preparation);

    await f.readiness.inspect();

    f.replace(f.operation);

    f.revision.update((value) => value + 1n);

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.restriction.required()).toBe(true);
    expect(f.setItem).not.toHaveBeenCalled();
  });

  it('makes a previously verified ordinary inspection stale after invalidation', async () => {
    const f = fixture();

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(false);

    f.revision.update((value) => value + 1n);

    expect(f.restriction.required()).toBe(true);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(false);
  });

  it('discovers a logout marker following cross-tab invalidation', async () => {
    const f = fixture();

    await f.readiness.inspect();

    f.replace(f.operation);

    f.revision.update((value) => value + 1n);

    expect(f.restriction.required()).toBe(true);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(true);
  });

  it('remains restricted when startup lock acquisition fails', async () => {
    const f = fixture();

    f.makeBusy();

    expect(await f.readiness.inspect()).toEqual({
      kind: 'BUSY',
    });

    expect(f.restriction.required()).toBe(true);
    expect(f.getItem).not.toHaveBeenCalled();
  });

  it('remains restricted when durable metadata is malformed', async () => {
    const f = fixture();

    f.replace({
      version: 2,
      malformed: true,
    });

    expect(await f.readiness.inspect()).toEqual({
      kind: 'COMPLETED',
      value: 'RECOVERY_REQUIRED',
    });

    expect(f.restriction.required()).toBe(true);
  });

  it('does not duplicate the exact existing in-memory logout owner', async () => {
    const f = fixture();

    const retained = f.restriction.claim(f.owner);

    expect(retained).not.toBeNull();

    f.replace(f.preparation);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(true);

    // Simulate a verified finalization by the original owner.
    f.restriction.releaseFinalized(retained!);

    expect(f.restriction.required()).toBe(false);
  });

  it('preserves reconstructed ownership after an unrelated existing owner is released', async () => {
    const f = fixture();

    const retained = f.restriction.claim({
      ...f.owner,
      contextSlot: 'd'.repeat(64),
    });

    f.replace(f.operation);

    await f.readiness.inspect();

    expect(f.restriction.required()).toBe(true);

    f.restriction.releaseFinalized(retained!);

    expect(f.restriction.required()).toBe(true);
  });

  it('cannot confirm a copied startup inspection fence', () => {
    const f = fixture();

    const inspection = f.restriction.beginStartupInspection(f.revision.asReadonly());

    expect(
      f.restriction.confirmStartupInspection({
        ...inspection,
      }),
    ).toBe(false);

    expect(f.restriction.required()).toBe(true);

    expect(f.restriction.confirmStartupInspection(inspection)).toBe(true);

    expect(f.restriction.required()).toBe(false);
  });

  it('cannot confirm a superseded startup inspection fence', () => {
    const f = fixture();

    const inspection = f.restriction.beginStartupInspection(f.revision.asReadonly());

    f.revision.update((value) => value + 1n);

    expect(f.restriction.confirmStartupInspection(inspection)).toBe(false);

    expect(f.restriction.required()).toBe(true);
  });

  it('cannot replace the current fence with an earlier inspection result', () => {
    const f = fixture();

    const earlier = f.restriction.beginStartupInspection(f.revision.asReadonly());

    const later = f.restriction.beginStartupInspection(f.revision.asReadonly());

    expect(f.restriction.confirmStartupInspection(earlier)).toBe(false);

    expect(f.restriction.required()).toBe(true);

    expect(f.restriction.confirmStartupInspection(later)).toBe(true);

    expect(f.restriction.required()).toBe(false);
  });
});
