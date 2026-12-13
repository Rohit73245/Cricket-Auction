import { TestBed } from '@angular/core/testing';
import { describe, beforeEach, expect, it } from 'vitest';

import { AuthRecoveryService } from './auth-recovery.service';

describe('AuthRecoveryService', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it('starts without a recovery restriction', () => {
    const recovery = TestBed.inject(AuthRecoveryService);

    expect(recovery.required()).toBe(false);
  });

  it('activates the restriction synchronously', () => {
    const recovery = TestBed.inject(AuthRecoveryService);

    recovery.requireRecovery();

    expect(recovery.required()).toBe(true);
  });

  it('preserves the restriction across repeated activation', () => {
    const recovery = TestBed.inject(AuthRecoveryService);

    recovery.requireRecovery();
    recovery.requireRecovery();

    expect(recovery.required()).toBe(true);
  });

  it('shares one restriction within the root injector', () => {
    const first = TestBed.inject(AuthRecoveryService);
    const second = TestBed.inject(AuthRecoveryService);

    expect(first).toBe(second);

    first.requireRecovery();

    expect(second.required()).toBe(true);
  });

  it('does not expose a writable recovery signal', () => {
    const recovery = TestBed.inject(AuthRecoveryService);

    expect('set' in recovery.required).toBe(false);
    expect('update' in recovery.required).toBe(false);
  });

  it('does not expose an unverified reset operation', () => {
    const recovery = TestBed.inject(AuthRecoveryService);

    expect('clear' in recovery).toBe(false);
    expect('reset' in recovery).toBe(false);
  });
});
