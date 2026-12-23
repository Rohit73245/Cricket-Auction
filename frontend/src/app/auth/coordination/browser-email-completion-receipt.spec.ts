import { describe, expect, it } from 'vitest';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserEmailCompletionReceiptStore,
  type EmailCompletionOutcome,
} from './browser-email-completion-receipt';

const ID = '18000000-0000-4000-8000-000000000001';
const OTHER = '18000000-0000-4000-8000-000000000002';

const NOW = Date.parse('2026-12-15T01:00:00.000Z');
const EXPIRES = '2026-12-16T00:00:00.000Z';

function fixture() {
  let now = NOW;

  const original = {
    version: 2,
    context: {
      slot: 'a'.repeat(64),
      revision: '2',
      expiresAt: '2027-01-14T00:00:00.000Z',
    },
    preparation: null,
    operation: {
      id: ID,
      kind: 'EMAIL_LOGIN',
      slot: 'b'.repeat(64),
      expiresAt: EXPIRES,
    },
    refresh: null,
  } as BrowserCoordinationMetadata;

  function candidate(
    revision = '2',
    withRefresh = false,
  ): BrowserCoordinationMetadata {
    return {
      ...original,
      context: {
        ...original.context,
        revision,
      },
      operation: null,
      refresh: withRefresh
        ? {
            slot: 'c'.repeat(64),
            generation: '0',
            expiresAt: original.context.expiresAt,
          }
        : null,
    } as BrowserCoordinationMetadata;
  }

  const store = new BrowserEmailCompletionReceiptStore(
    () => now,
  );

  return {
    store,
    original,
    candidate,
    expire: () => {
      now = Date.parse(EXPIRES);
    },
    setNow: (value: number) => {
      now = value;
    },
  };
}

describe('shared email completion receipt store', () => {

  it.each([
    ['FAILED', '2', false],
    ['ACKNOWLEDGED', '3', true],
    ['RECOVERED', '4', false],
  ] as const)(
    'routes exact %s completion without consuming it',
    (outcome, revision, withRefresh) => {
      const f = fixture();

      const receipt = f.store.retain(
        f.original,
        f.candidate(revision, withRefresh),
        outcome,
      );

      expect(receipt).not.toBeNull();

      expect(f.store.completionOutcome(ID, '2')).toBe(outcome);
      expect(f.store.completionOutcome(ID, '2')).toBe(outcome);

      expect(f.store.find(ID, '2')).toBe(receipt);
      expect(f.store.hasUnresolvedReceipt()).toBe(true);
    },
  );

  it('retains exact live acknowledged restoration evidence', () => {
    const f = fixture();
    const receipt = f.store.retain(
      f.original, f.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(true);
    expect(f.store.retainsAcknowledgedReceipt({ ...receipt! })).toBe(false);
    expect(f.store.find(ID, '2')).toBe(receipt);
  });

  it.each([
    ['FAILED', '2'],
    ['RECOVERED', '4'],
  ] as const)('rejects %s as acknowledged restoration evidence', (outcome, revision) => {
    const f = fixture();
    const receipt = f.store.retain(
      f.original, f.candidate(revision), outcome,
    );

    expect(receipt).not.toBeNull();
    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('rejects expired acknowledged restoration evidence', () => {
    const f = fixture();
    const receipt = f.store.retain(
      f.original, f.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    f.expire();

    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('rejects acknowledged evidence with an invalid clock', () => {
    const f = fixture();
    const receipt = f.store.retain(
      f.original, f.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    f.setNow(Number.NaN);

    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('rejects consumed and replaced acknowledged evidence', () => {
    const f = fixture();
    const receipt = f.store.retain(
      f.original, f.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    expect(f.store.consumeAfterVerifiedRelease(receipt!)).toBe(true);
    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);

    const replacement = f.store.retain(
      f.original, f.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(replacement).not.toBeNull();
    expect(f.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);
    expect(f.store.retainsAcknowledgedReceipt(replacement!)).toBe(true);
  });

  it('rejects acknowledged evidence from another store', () => {
    const first = fixture();
    const second = fixture();

    const receipt = first.store.retain(
      first.original, first.candidate('3', true), 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    expect(second.store.retainsAcknowledgedReceipt(receipt!)).toBe(false);
    expect(first.store.retainsAcknowledgedReceipt(receipt!)).toBe(true);
  });

  it('returns no routing outcome without a receipt', () => {
    const f = fixture();

    expect(f.store.completionOutcome(ID, '2')).toBeNull();
    expect(f.store.hasUnresolvedReceipt()).toBe(false);
  });

  it.each([
    [OTHER, '2'],
    [ID, '3'],
    [ID, '02'],
    [ID, '0'],
    [ID, ''],
    ['', '2'],
  ])(
    'rejects mismatched routing identity %s at %s',
    (operationId, revision) => {
      const f = fixture();

      const receipt = f.store.retain(
        f.original, f.candidate(), 'FAILED',
      );

      expect(receipt).not.toBeNull();

      expect(
        f.store.completionOutcome(operationId, revision),
      ).toBeNull();

      expect(f.store.find(ID, '2')).toBe(receipt);
    },
  );

  it('does not route an expired unresolved receipt', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate(), 'FAILED',
    )).not.toBeNull();

    f.expire();

    expect(f.store.completionOutcome(ID, '2')).toBeNull();
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('does not route a consumed receipt', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();
    expect(f.store.acknowledge(receipt!)).toBe(true);

    expect(f.store.completionOutcome(ID, '2')).toBeNull();
    expect(f.store.hasUnresolvedReceipt()).toBe(false);
  });

  it('fails closed when the routing clock is invalid', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate(), 'FAILED',
    )).not.toBeNull();

    f.setNow(Number.NaN);

    expect(f.store.completionOutcome(ID, '2')).toBeNull();
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });


  it.each([
    '2027-01-15T01:00:00.000Z',
    '2027-01-13T01:00:00.000Z',
  ])('accepts authoritative session expiration %s', expiresAt => {
    const f = fixture();
    const base = f.candidate('3', true);

    const candidate = {
      ...base,
      context: {
        ...base.context,
        expiresAt,
      },
      refresh: {
        ...base.refresh!,
        expiresAt,
      },
    };

    const receipt = f.store.retain(
      f.original, candidate, 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    expect(receipt!.expiresAt).toBe(Date.parse(EXPIRES));
    expect(f.store.matchesCandidate(receipt!, candidate)).toBe(true);

    f.expire();

    expect(f.store.find(ID, '2')).toBeNull();
    expect(f.store.acknowledge(receipt!)).toBe(false);
  });

  it.each([
    ['FAILED', '2'],
    ['RECOVERED', '4'],
  ] as const)(
    'rejects changed context expiration for %s',
    (outcome, revision) => {
      const f = fixture();
      const base = f.candidate(revision);

      expect(f.store.retain(
        f.original,
        {
          ...base,
          context: {
            ...base.context,
            expiresAt: '2027-01-15T01:00:00.000Z',
          },
        },
        outcome,
      )).toBeNull();
    },
  );

  it('rejects inconsistent acknowledged refresh expiration', () => {
    const f = fixture();
    const base = f.candidate('3', true);

    expect(f.store.retain(
      f.original,
      {
        ...base,
        refresh: {
          ...base.refresh!,
          expiresAt: '2027-01-15T01:00:00.000Z',
        },
      },
      'ACKNOWLEDGED',
    )).toBeNull();
  });

  it('rejects a nonzero acknowledged refresh generation', () => {
    const f = fixture();
    const base = f.candidate('3', true);

    expect(f.store.retain(
      f.original,
      {
        ...base,
        refresh: {
          ...base.refresh!,
          generation: '1',
        },
      },
      'ACKNOWLEDGED',
    )).toBeNull();
  });

  it.each(['a', 'b'])(
    'rejects refresh slot collision with %s',
    slot => {
      const f = fixture();
      const base = f.candidate('3', true);

      expect(f.store.retain(
        f.original,
        {
          ...base,
          refresh: {
            ...base.refresh!,
            slot: slot.repeat(64),
          },
        },
        'ACKNOWLEDGED',
      )).toBeNull();
    },
  );

  it('rejects reuse of the original refresh slot', () => {
    const f = fixture();
    const candidate = f.candidate('3', true);

    const original = {
      ...f.original,
      refresh: {
        ...candidate.refresh!,
      },
    };

    expect(f.store.retain(
      original, candidate, 'ACKNOWLEDGED',
    )).toBeNull();
  });

  it('rejects an expired acknowledged candidate', () => {
    const f = fixture();
    const base = f.candidate('3', true);
    const expiresAt = new Date(NOW).toISOString();

    expect(f.store.retain(
      f.original,
      {
        ...base,
        context: {
          ...base.context,
          expiresAt,
        },
        refresh: {
          ...base.refresh!,
          expiresAt,
        },
      },
      'ACKNOWLEDGED',
    )).toBeNull();
  });

  it('bounds receipt lifetime by candidate expiration', () => {
    const f = fixture();
    const base = f.candidate('3', true);
    const expiresAt = new Date(NOW + 60000).toISOString();

    const candidate = {
      ...base,
      context: {
        ...base.context,
        expiresAt,
      },
      refresh: {
        ...base.refresh!,
        expiresAt,
      },
    };

    const receipt = f.store.retain(
      f.original, candidate, 'ACKNOWLEDGED',
    );

    expect(receipt).not.toBeNull();
    expect(receipt!.expiresAt).toBe(NOW + 60000);

    f.setNow(NOW + 60000);

    expect(f.store.find(ID, '2')).toBeNull();
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });


  it.each([
    ['FAILED', '2', false],
    ['ACKNOWLEDGED', '3', true],
    ['RECOVERED', '4', false],
  ] as const)(
    'retains exact %s completion',
    (outcome, revision, withRefresh) => {
      const f = fixture();
      const candidate = f.candidate(revision, withRefresh);

      const receipt = f.store.retain(
        f.original, candidate, outcome,
      );

      expect(receipt).not.toBeNull();
      expect(f.store.find(ID, '2')).toBe(receipt);
      expect(f.store.hasUnresolvedReceipt()).toBe(true);

      expect(
        f.store.matchesCandidate(receipt!, candidate),
      ).toBe(true);

      expect(Object.isFrozen(receipt)).toBe(true);
      expect(Object.isFrozen(receipt!.original)).toBe(true);
      expect(Object.isFrozen(receipt!.candidate.context)).toBe(true);
    },
  );

  it.each([
    ['FAILED', '3'],
    ['ACKNOWLEDGED', '2'],
    ['ACKNOWLEDGED', '4'],
    ['RECOVERED', '3'],
    ['RECOVERED', '5'],
    ['RECOVERED', '04'],
    ['RECOVERED', '4\\n'],
    ['RECOVERED', '9223372036854775808'],
  ] as const)(
    'rejects %s at revision %j',
    (outcome, revision) => {
      const f = fixture();

      expect(f.store.retain(
        f.original,
        f.candidate(revision, outcome === 'ACKNOWLEDGED'),
        outcome,
      )).toBeNull();

      expect(f.store.hasUnresolvedReceipt()).toBe(false);
    },
  );

  it('rejects unknown completion outcomes', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original,
      f.candidate(),
      'UNKNOWN' as EmailCompletionOutcome,
    )).toBeNull();
  });

  it('rejects recovered metadata retaining a refresh slot', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate('4', true), 'RECOVERED',
    )).toBeNull();
  });

  it('rejects acknowledged metadata without a refresh slot', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate('3'), 'ACKNOWLEDGED',
    )).toBeNull();
  });

  it('rejects failed metadata introducing a refresh slot', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate('2', true), 'FAILED',
    )).toBeNull();
  });

  it('returns the same receipt for identical evidence', () => {
    const f = fixture();

    const first = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(first).not.toBeNull();

    expect(f.store.retain(
      f.original, f.candidate(), 'FAILED',
    )).toBe(first);
  });

  it('does not replace an unresolved receipt', () => {
    const f = fixture();

    const first = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(first).not.toBeNull();

    expect(f.store.retain(
      f.original, f.candidate('4'), 'RECOVERED',
    )).toBeNull();

    expect(f.store.find(ID, '2')).toBe(first);
  });

  it('rejects mismatched lookup identity', () => {
    const f = fixture();

    expect(f.store.retain(
      f.original, f.candidate(), 'FAILED',
    )).not.toBeNull();

    expect(f.store.find(OTHER, '2')).toBeNull();
    expect(f.store.find(ID, '3')).toBeNull();
  });

  it('rejects a different current metadata revision', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();

    expect(f.store.matchesCandidate(
      receipt!, f.candidate('3'),
    )).toBe(false);
  });

  it('does not acknowledge a copied receipt', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();
    expect(f.store.acknowledge({ ...receipt! })).toBe(false);
    expect(f.store.find(ID, '2')).toBe(receipt);
  });

  it('acknowledges only the exact retained receipt', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();
    expect(f.store.acknowledge(receipt!)).toBe(true);
    expect(f.store.hasUnresolvedReceipt()).toBe(false);
    expect(f.store.acknowledge(receipt!)).toBe(false);
  });

  it('fails closed at the exact operation expiry', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();

    f.expire();

    expect(f.store.find(ID, '2')).toBeNull();
    expect(f.store.matchesCandidate(
      receipt!, f.candidate(),
    )).toBe(false);
    expect(f.store.acknowledge(receipt!)).toBe(false);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it.each([
    ['FAILED', '2', false],
    ['ACKNOWLEDGED', '3', true],
    ['RECOVERED', '4', false],
  ] as const)(
    'consumes exact %s receipt after verified release',
    (outcome, revision, withRefresh) => {
      const f = fixture();

      const receipt = f.store.retain(
        f.original,
        f.candidate(revision, withRefresh),
        outcome,
      );

      expect(receipt).not.toBeNull();

      expect(
        f.store.consumeAfterVerifiedRelease(receipt!),
      ).toBe(true);

      expect(f.store.hasUnresolvedReceipt()).toBe(false);
      expect(f.store.find(ID, '2')).toBeNull();

      expect(
        f.store.consumeAfterVerifiedRelease(receipt!),
      ).toBe(false);
    },
  );

  it('rejects copied post-release cleanup evidence', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();

    expect(
      f.store.consumeAfterVerifiedRelease({ ...receipt! }),
    ).toBe(false);

    expect(f.store.find(ID, '2')).toBe(receipt);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('allows exact memory cleanup after expiry without authorizing recovery', () => {
    const f = fixture();

    const receipt = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(receipt).not.toBeNull();

    f.expire();

    expect(f.store.find(ID, '2')).toBeNull();
    expect(f.store.completionOutcome(ID, '2')).toBeNull();

    expect(
      f.store.matchesCandidate(receipt!, f.candidate()),
    ).toBe(false);

    expect(f.store.acknowledge(receipt!)).toBe(false);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);

    expect(
      f.store.consumeAfterVerifiedRelease(receipt!),
    ).toBe(true);

    expect(f.store.hasUnresolvedReceipt()).toBe(false);
  });

  it('does not consume a replacement receipt using obsolete evidence', () => {
    const f = fixture();

    const first = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(first).not.toBeNull();

    expect(
      f.store.consumeAfterVerifiedRelease(first!),
    ).toBe(true);

    const replacement = f.store.retain(
      f.original, f.candidate(), 'FAILED',
    );

    expect(replacement).not.toBeNull();
    expect(replacement).not.toBe(first);

    expect(
      f.store.consumeAfterVerifiedRelease(first!),
    ).toBe(false);

    expect(f.store.find(ID, '2')).toBe(replacement);
    expect(f.store.hasUnresolvedReceipt()).toBe(true);
  });

  it('rejects cleanup evidence belonging to another store', () => {
    const first = fixture();
    const second = fixture();

    const foreign = first.store.retain(
      first.original, first.candidate(), 'FAILED',
    );

    const owned = second.store.retain(
      second.original, second.candidate(), 'FAILED',
    );

    expect(foreign).not.toBeNull();
    expect(owned).not.toBeNull();

    expect(
      second.store.consumeAfterVerifiedRelease(foreign!),
    ).toBe(false);

    expect(second.store.find(ID, '2')).toBe(owned);
    expect(first.store.find(ID, '2')).toBe(foreign);
  });

  it('rejects an invalid clock', () => {
    const f = fixture();

    f.setNow(Number.NaN);

    expect(f.store.retain(
      f.original, f.candidate(), 'FAILED',
    )).toBeNull();
  });

  it('rejects a different browser context', () => {
    const f = fixture();

    const candidate = f.candidate();

    expect(f.store.retain(
      f.original,
      {
        ...candidate,
        context: {
          ...candidate.context,
          slot: 'd'.repeat(64),
        },
      },
      'FAILED',
    )).toBeNull();
  });
});
