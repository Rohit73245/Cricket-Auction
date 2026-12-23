import { describe, expect, it } from 'vitest';

import {
  BrowserRevocationRestriction,
  type RevocationRestrictionOwner,
} from './browser-revocation-restriction.service';

const original: RevocationRestrictionOwner = {
  kind: 'LOGOUT',
  generation: 10,
  lifecycleId: 8,
  userId: 'account-one',
  sessionId: '11111111-1111-4111-8111-111111111111',
  contextSlot: 'a'.repeat(64),
  originalRevision: '7',
  requestId: '22222222-2222-4222-8222-222222222222',
};

describe('shared revocation restriction ownership', () => {
  it('claims exact application-instance ownership', () => {
    const restriction = new BrowserRevocationRestriction();

    expect(restriction.required()).toBe(false);

    const owner = restriction.claim(original);

    expect(owner).not.toBeNull();
    expect(Object.isFrozen(owner)).toBe(true);
    expect(restriction.required()).toBe(true);
  });

  it('retains identical ownership during exact retry', () => {
    const restriction = new BrowserRevocationRestriction();

    const first = restriction.claim(original);

    expect(restriction.claim({ ...original })).toBe(first);
  });

  it.each([
    { generation: 11 },
    { lifecycleId: 9 },
    { userId: 'account-two' },
    { sessionId: 'different-session' },
    { contextSlot: 'b'.repeat(64) },
    { originalRevision: '8' },
    { requestId: 'different-request' },
    { kind: 'RECONCILIATION', requestId: null },
  ])('rejects replacement ownership %j', (change) => {
    const restriction = new BrowserRevocationRestriction();

    const first = restriction.claim(original);

    expect(
      restriction.claim({
        ...original,
        ...change,
      } as RevocationRestrictionOwner),
    ).toBeNull();

    expect(restriction.claim(original)).toBe(first);
    expect(restriction.required()).toBe(true);
  });

  it('rejects a fabricated finalization owner', () => {
    const restriction = new BrowserRevocationRestriction();

    restriction.claim(original);

    expect(restriction.releaseFinalized(original)).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('releases only the exact retained owner', () => {
    const restriction = new BrowserRevocationRestriction();

    const owner = restriction.claim(original);

    if (owner === null) {
      throw new Error('Missing owner');
    }

    expect(restriction.releaseFinalized(owner)).toBe(true);
    expect(restriction.required()).toBe(false);
  });

  it('rejects stale ownership after a replacement claim', () => {
    const restriction = new BrowserRevocationRestriction();

    const first = restriction.claim(original);

    if (first === null) {
      throw new Error('Missing owner');
    }

    restriction.releaseFinalized(first);

    restriction.claim({
      ...original,
      generation: 20,
    });

    expect(restriction.releaseFinalized(first)).toBe(false);
    expect(restriction.required()).toBe(true);
  });

  it.each([
    ['wrong-request', original.contextSlot, '7'],
    [original.requestId!, 'b'.repeat(64), '7'],
    [original.requestId!, original.contextSlot, '8'],
  ])('rejects mismatched preparation cancellation', (requestId, slot, revision) => {
    const restriction = new BrowserRevocationRestriction();

    restriction.claim(original);

    expect(restriction.releaseCancelledPreparation(requestId, slot, revision)).toBe(false);

    expect(restriction.required()).toBe(true);
  });

  it('releases verified exact preparation cancellation', () => {
    const restriction = new BrowserRevocationRestriction();

    restriction.claim(original);

    expect(
      restriction.releaseCancelledPreparation(
        original.requestId!,
        original.contextSlot,
        original.originalRevision,
      ),
    ).toBe(true);

    expect(restriction.required()).toBe(false);
  });

  it('cannot release reconciliation using preparation cancellation', () => {
    const restriction = new BrowserRevocationRestriction();

    restriction.claim({
      ...original,
      kind: 'RECONCILIATION',
      requestId: null,
    });

    expect(
      restriction.releaseCancelledPreparation(
        original.requestId!,
        original.contextSlot,
        original.originalRevision,
      ),
    ).toBe(false);

    expect(restriction.required()).toBe(true);
  });
});
