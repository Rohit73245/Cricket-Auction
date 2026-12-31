import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import {
  AUCTION_SOCKET_FACTORY,
  AuctionRealtimeService,
} from './auction-realtime';
import { AuthSessionService } from '../auth/services/auth-session.service';
import { AuthStateService } from '../auth/state/auth-state.service';
import { SessionValidationRestrictionService } from '../auth/services/session-validation-restriction.service';

const mocks = {
  io: vi.fn(),
};

type SocketOptions = {
  autoConnect: boolean;
  forceNew: boolean;
  auth: (callback: (data: object) => void) => void;
};

function createSocket() {
  const listeners = new Map<
    string,
    (...args: any[]) => void
  >();

  const socket = {
    connected: false,
    on: vi.fn((event: string, callback: (...args: any[]) => void) => {
      listeners.set(event, callback);
      return socket;
    }),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(() => listeners.clear()),
    listeners,
  };

  return socket;
}

describe('Auction realtime socket connection', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const secondId = '22222222-2222-4222-8222-222222222222';

  const status = signal('ANONYMOUS');
  const lifecycle = signal<number | null>(null);
  const restricted = signal(false);

  let token: string | null;
  let service: AuctionRealtimeService;
  let socket: ReturnType<typeof createSocket>;
  let options: SocketOptions;
  let getValidAccessToken: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    status.set('ANONYMOUS');
    lifecycle.set(null);
    restricted.set(false);
    token = null;

    socket = createSocket();

    mocks.io.mockReset();
    mocks.io.mockImplementation(
      (_url: string, supplied: SocketOptions) => {
        options = supplied;
        return socket;
      },
    );

    getValidAccessToken = vi.fn(async () => token);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AUCTION_SOCKET_FACTORY,
          useValue: mocks.io,
        },
        {
          provide: AuthStateService,
          useValue: {
            status,
            state: status,
            getSessionLifecycleId: lifecycle,
            getAccessToken: () => token,
          },
        },
        {
          provide: AuthSessionService,
          useValue: {
            getValidAccessToken,
            isExclusiveOperationPending: () => false,
          },
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: restricted,
          },
        },
      ],
    });

    service = TestBed.inject(AuctionRealtimeService);
  });

  afterEach(() => {
    service.leaveAuction();
  });

  function authenticate() {
    status.set('AUTHENTICATED');
    lifecycle.set(10);
    token = 'header.payload.signature';
  }

  async function credentials(): Promise<object[]> {
    const received: object[] = [];
    options.auth(value => received.push(value));
    await Promise.resolve();
    await Promise.resolve();
    return received;
  }

  it('connects explicitly anonymous viewers without a token', async () => {
    service.connectToAuction(id);

    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(await credentials()).toEqual([{}]);
    expect(getValidAccessToken).not.toHaveBeenCalled();
  });

  it('supplies authenticated handshake credentials', async () => {
    authenticate();
    service.connectToAuction(id);

    expect(await credentials()).toEqual([{ token }]);
    expect(getValidAccessToken).toHaveBeenCalledTimes(1);
  });

  it('uses the configured auction destination', () => {
    service.connectToAuction(id);

    expect(mocks.io).toHaveBeenCalledWith(
      'http://localhost:3000',
      expect.objectContaining({
        autoConnect: false,
        forceNew: true,
      }),
    );
  });

  it('revalidates credentials for another handshake', async () => {
    authenticate();
    service.connectToAuction(id);

    expect(await credentials()).toEqual([{ token }]);

    token = 'new.payload.signature';

    expect(await credentials()).toEqual([{ token }]);
    expect(getValidAccessToken).toHaveBeenCalledTimes(2);
  });

  it('does not downgrade a missing token to anonymous', async () => {
    authenticate();
    service.connectToAuction(id);
    token = null;

    expect(await credentials()).toEqual([]);
    expect(socket.disconnect).toHaveBeenCalled();
  });

  it('rejects credentials after a lifecycle change', async () => {
    authenticate();
    service.connectToAuction(id);
    lifecycle.set(11);

    expect(await credentials()).toEqual([]);
    expect(socket.disconnect).toHaveBeenCalled();
  });

  it('does not open a restricted authenticated connection', () => {
    authenticate();
    restricted.set(true);

    service.connectToAuction(id);

    expect(mocks.io).not.toHaveBeenCalled();
  });

  it('does not connect while authentication is unresolved', () => {
    status.set('INITIALIZING');

    service.connectToAuction(id);

    expect(mocks.io).not.toHaveBeenCalled();
  });

  it('joins the requested auction after connection', () => {
    service.connectToAuction(id);
    socket.connected = true;

    socket.listeners.get('connect')?.();

    expect(socket.emit).toHaveBeenCalledWith(
      'auction:join',
      { auctionId: id },
    );
  });

  it('rejects a captured connect handler after leaving', () => {
    service.connectToAuction(id);

    const oldConnect = socket.listeners.get('connect');

    expect(oldConnect).toBeDefined();

    service.leaveAuction();
    socket.emit.mockClear();

    oldConnect?.();

    expect(socket.emit).not.toHaveBeenCalled();
  });

  it('invalidates the old handshake when switching auctions', async () => {
    authenticate();
    service.connectToAuction(id);

    const oldAuth = options.auth;
    const oldSocket = socket;

    socket = createSocket();

    service.connectToAuction(secondId);

    const received: object[] = [];

    oldAuth(value => received.push(value));

    await Promise.resolve();
    await Promise.resolve();

    expect(received).toEqual([]);
    expect(oldSocket.disconnect).toHaveBeenCalled();
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('rejects a token resolved after leaving the auction', async () => {
    authenticate();

    let resolveToken!: (value: string) => void;

    getValidAccessToken.mockImplementationOnce(
      () => new Promise<string>(resolve => {
        resolveToken = resolve;
      }),
    );

    service.connectToAuction(id);

    const received: object[] = [];

    options.auth(value => received.push(value));

    service.leaveAuction();

    resolveToken('header.payload.signature');

    await Promise.resolve();
    await Promise.resolve();

    expect(received).toEqual([]);
  });
});
