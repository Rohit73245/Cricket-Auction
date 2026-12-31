import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuctionRealtimeService } from './auction-realtime';
import { AuthSessionService } from '../auth/services/auth-session.service';
import { AuthStateService } from '../auth/state/auth-state.service';
import { SessionValidationRestrictionService } from '../auth/services/session-validation-restriction.service';

describe('Auction realtime authentication', () => {
  const status = signal('ANONYMOUS');
  let lifecycle: number | null;
  let token: string | null;
  let restricted: boolean;
  let exclusive: boolean;

  type AuthHarness = {
    connectionGeneration: number;
    connectionStatus: string | null;
    connectionLifecycle: number | null;
    connectionAuthIsCurrent(): boolean;
    provideSocketAuth(
      generation: number,
      callback: (data: object) => void,
    ): Promise<void>;
  };

  let service: AuctionRealtimeService;
  let harness: AuthHarness;

  beforeEach(() => {
    status.set('ANONYMOUS');
    lifecycle = null;
    token = null;
    restricted = false;
    exclusive = false;

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthStateService,
          useValue: {
            status,
            state: status,
            getSessionLifecycleId: () => lifecycle,
            getAccessToken: () => token,
          },
        },
        {
          provide: AuthSessionService,
          useValue: {
            getValidAccessToken: async () => token,
            isExclusiveOperationPending: () => exclusive,
          },
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: () => restricted,
          },
        },
      ],
    });

    service = TestBed.inject(AuctionRealtimeService);
    harness = service as unknown as AuthHarness;
    harness.connectionGeneration = 1;
    harness.connectionStatus = 'ANONYMOUS';
    harness.connectionLifecycle = null;
  });

  function authenticate(): void {
    status.set('AUTHENTICATED');
    lifecycle = 10;
    token = 'header.payload.signature';
    harness.connectionStatus = 'AUTHENTICATED';
    harness.connectionLifecycle = 10;
  }

  it('preserves explicitly anonymous access', async () => {
    const received: object[] = [];
    await harness.provideSocketAuth(1, x => received.push(x));
    expect(received).toEqual([{}]);
  });

  it('supplies the current authenticated token', async () => {
    authenticate();
    const received: object[] = [];
    await harness.provideSocketAuth(1, x => received.push(x));
    expect(received).toEqual([{ token }]);
  });

  it('rejects malformed tokens without anonymous fallback', async () => {
    authenticate();
    token = 'invalid-token';
    const received: object[] = [];
    await harness.provideSocketAuth(1, x => received.push(x));
    expect(received.length).toBe(0);
  });

  it('rejects missing tokens', async () => {
    authenticate();
    token = null;
    const received: object[] = [];
    await harness.provideSocketAuth(1, x => received.push(x));
    expect(received.length).toBe(0);
  });

  it('rejects restricted sessions', () => {
    authenticate();
    restricted = true;
    expect(harness.connectionAuthIsCurrent()).toBe(false);
  });

  it('rejects exclusive authentication operations', () => {
    authenticate();
    exclusive = true;
    expect(harness.connectionAuthIsCurrent()).toBe(false);
  });

  it('rejects replaced session lifecycles', () => {
    authenticate();
    lifecycle = 11;
    expect(harness.connectionAuthIsCurrent()).toBe(false);
  });

  it('rejects stale connection generations', async () => {
    authenticate();
    const received: object[] = [];
    await harness.provideSocketAuth(0, x => received.push(x));
    expect(received.length).toBe(0);
  });

  it('invalidates credentials after leaving', () => {
    authenticate();
    service.leaveAuction();
    expect(harness.connectionAuthIsCurrent()).toBe(false);
    expect(harness.connectionGeneration).toBe(2);
  });

  it('rejects authentication state changes', () => {
    authenticate();
    status.set('ANONYMOUS');
    expect(harness.connectionAuthIsCurrent()).toBe(false);
  });
});
