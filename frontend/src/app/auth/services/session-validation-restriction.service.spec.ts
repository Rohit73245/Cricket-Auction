import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

describe('Session validation restriction', () => {
  let service: SessionValidationRestrictionService;

  beforeEach(() => {
    TestBed.configureTestingModule({});

    service = TestBed.inject(
      SessionValidationRestrictionService,
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('starts unrestricted', () => {
    expect(service.restriction()).toBeNull();
    expect(service.isRestricted(5)).toBe(false);
    expect(service.isRestricted(null)).toBe(false);
  });

  it('restricts the matching lifecycle', () => {
    const restriction = service.restrict(5, 5);

    expect(restriction).not.toBeNull();
    expect(service.isRestricted(5)).toBe(true);
  });

  it('preserves an unrelated lifecycle', () => {
    service.restrict(5, 5);

    expect(service.isRestricted(6)).toBe(false);
  });

  it('does not restrict an anonymous application', () => {
    service.restrict(5, 5);

    expect(service.isRestricted(null)).toBe(false);
  });

  it('rejects a superseded restriction request', () => {
    expect(service.restrict(5, 6)).toBeNull();
    expect(service.restriction()).toBeNull();
  });

  it('rejects restriction without a current session', () => {
    expect(service.restrict(5, null)).toBeNull();
  });

  it('does not replace a newer restriction with a stale request', () => {
    const current = service.restrict(6, 6);

    expect(service.restrict(5, 6)).toBeNull();
    expect(service.restriction()).toBe(current);
  });

  it('releases an exactly matching restriction', () => {
    const restriction = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(restriction, 5),
    ).toBe(true);

    expect(service.isRestricted(5)).toBe(false);
    expect(service.restriction()).toBeNull();
  });

  it('rejects release for another lifecycle', () => {
    const restriction = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(restriction, 6),
    ).toBe(false);

    expect(service.isRestricted(5)).toBe(true);
  });

  it('rejects release after the session has ended', () => {
    const restriction = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(restriction, null),
    ).toBe(false);
  });

  it('rejects fabricated restriction metadata', () => {
    const restriction = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(
        { ...restriction },
        5,
      ),
    ).toBe(false);

    expect(service.isRestricted(5)).toBe(true);
  });

  it('rejects an earlier validation result for the same lifecycle', () => {
    const first = service.restrict(5, 5)!;
    const second = service.restrict(5, 5)!;

    expect(second.revision)
      .toBeGreaterThan(first.revision);

    expect(
      service.releaseAfterValidation(first, 5),
    ).toBe(false);

    expect(service.restriction()).toBe(second);
    expect(service.isRestricted(5)).toBe(true);
  });

  it('allows release of the latest restriction', () => {
    service.restrict(5, 5);
    const latest = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(latest, 5),
    ).toBe(true);
  });

  it('preserves a newer lifecycle restriction', () => {
    const old = service.restrict(5, 5)!;
    const current = service.restrict(6, 6)!;

    expect(
      service.releaseAfterValidation(old, 6),
    ).toBe(false);

    expect(service.restriction()).toBe(current);
  });

  it('cannot release a restriction twice', () => {
    const restriction = service.restrict(5, 5)!;

    expect(
      service.releaseAfterValidation(restriction, 5),
    ).toBe(true);

    expect(
      service.releaseAfterValidation(restriction, 5),
    ).toBe(false);
  });

  it('cannot discard the current restriction', () => {
    service.restrict(5, 5);

    expect(service.discardObsolete(5)).toBe(false);
    expect(service.isRestricted(5)).toBe(true);
  });

  it('discards metadata after the session ends', () => {
    service.restrict(5, 5);

    expect(service.discardObsolete(null)).toBe(true);
    expect(service.restriction()).toBeNull();
  });

  it('discards metadata for a replaced lifecycle', () => {
    service.restrict(5, 5);

    expect(service.discardObsolete(6)).toBe(true);
    expect(service.restriction()).toBeNull();
  });

  it('does nothing when no restriction exists', () => {
    expect(service.discardObsolete(5)).toBe(false);
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'rejects invalid lifecycle identifier %s',
    value => {
      expect(
        service.restrict(value, value),
      ).toBeNull();

      expect(
        service.restrict(5, value),
      ).toBeNull();

      expect(service.restriction()).toBeNull();
    },
  );

  it.each([
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    'fails closed for invalid current lifecycle %s',
    value => {
      const restriction = service.restrict(5, 5)!;

      expect(service.isRestricted(value)).toBe(true);

      expect(
        service.releaseAfterValidation(
          restriction,
          value,
        ),
      ).toBe(false);

      expect(
        service.discardObsolete(value),
      ).toBe(false);

      expect(service.restriction()).toBe(restriction);
    },
  );

  it('exposes immutable metadata only', () => {
    const restriction = service.restrict(5, 5)!;

    expect(Object.isFrozen(restriction)).toBe(true);

    expect(Object.keys(restriction).sort()).toEqual([
      'lifecycleId',
      'revision',
    ]);
  });

  it('shares the restriction application-wide', () => {
    service.restrict(5, 5);

    const another = TestBed.inject(
      SessionValidationRestrictionService,
    );

    expect(another).toBe(service);
    expect(another.isRestricted(5)).toBe(true);
  });

  it('retains an unresolved reset restriction', () => {
    expect(service.retainAfterUnconfirmedReset(5, 5))
      .toBe(true);
    expect(service.hasUnresolvedReset(5)).toBe(true);
    expect(service.isRestricted(5)).toBe(true);
  });

  it('does not release an unresolved reset after validation', () => {
    service.retainAfterUnconfirmedReset(5, 5);
    const current = service.restriction()!;

    expect(service.releaseAfterValidation(current, 5))
      .toBe(false);
    expect(service.isRestricted(5)).toBe(true);
  });

  it('cannot downgrade an unresolved reset through ordinary restriction', () => {
    service.retainAfterUnconfirmedReset(5, 5);
    const newer = service.restrict(5, 5)!;

    expect(service.releaseAfterValidation(newer, 5))
      .toBe(false);
    expect(service.hasUnresolvedReset(5)).toBe(true);
  });

  it('rejects a stale unresolved reset request', () => {
    expect(service.retainAfterUnconfirmedReset(5, 6))
      .toBe(false);
    expect(service.isRestricted(6)).toBe(false);
  });

  it('does not restrict a newer independent lifecycle', () => {
    service.retainAfterUnconfirmedReset(5, 5);

    expect(service.hasUnresolvedReset(6)).toBe(false);
    expect(service.isRestricted(6)).toBe(false);
  });

  it('does not discard the current unresolved reset', () => {
    service.retainAfterUnconfirmedReset(5, 5);

    expect(service.discardObsolete(5)).toBe(false);
    expect(service.hasUnresolvedReset(5)).toBe(true);
  });

  it('discards unresolved reset metadata after lifecycle replacement', () => {
    service.retainAfterUnconfirmedReset(5, 5);

    expect(service.discardObsolete(6)).toBe(true);
    expect(service.hasUnresolvedReset(5)).toBe(false);
    expect(service.isRestricted(6)).toBe(false);
  });

  it('discards unresolved reset metadata after session termination', () => {
    service.retainAfterUnconfirmedReset(5, 5);

    expect(service.discardObsolete(null)).toBe(true);
    expect(service.hasUnresolvedReset(5)).toBe(false);
    expect(service.isRestricted(null)).toBe(false);
  });

  it('preserves a newer unresolved reset against stale requests', () => {
    service.retainAfterUnconfirmedReset(6, 6);

    expect(service.retainAfterUnconfirmedReset(5, 6))
      .toBe(false);
    expect(service.hasUnresolvedReset(6)).toBe(true);
  });

  it('does not restrict an anonymous application', () => {
    expect(service.retainAfterUnconfirmedReset(5, null))
      .toBe(false);
    expect(service.hasUnresolvedReset(null)).toBe(false);
    expect(service.isRestricted(null)).toBe(false);
  });

  it('rejects invalid unresolved reset lifecycle identifiers', () => {
    for (const value of [NaN, Infinity, -1, 1.5]) {
      expect(service.retainAfterUnconfirmedReset(value, value))
        .toBe(false);
    }

    expect(service.restriction()).toBeNull();
  });

  it('preserves ordinary validation release for a newer lifecycle', () => {
    service.retainAfterUnconfirmedReset(5, 5);
    const newer = service.restrict(6, 6)!;

    expect(service.releaseAfterValidation(newer, 6))
      .toBe(true);
    expect(service.isRestricted(6)).toBe(false);
  });

  it('does not discard unresolved metadata using invalid lifecycle evidence', () => {
    service.retainAfterUnconfirmedReset(5, 5);

    expect(service.discardObsolete(NaN)).toBe(false);
    expect(service.hasUnresolvedReset(5)).toBe(true);
  });

});
