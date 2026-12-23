import {
  provideHttpClient,
} from '@angular/common/http';

import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AUTH_API_BASE_URL } from '../config/auth-api.config';
import { AUTH_REQUIRED } from '../http/auth-request.context';
import { CoordinatedAuthApiService } from './coordinated-auth-api.service';

describe('restricted expired logout resolution transport', () => {
  const operation = {
    contextSlot: 'a'.repeat(64),
    contextRevision: '4',
    operationSlot: 'b'.repeat(64),
  };

  const refreshSlot = 'c'.repeat(64);

  const operationId =
    '12345678-1234-4234-8234-123456789abc';

  const base = 'http://localhost:3000/api/v1/auth';

  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue: base,
        },
      ],
    });

    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(CoordinatedAuthApiService);
  });

  afterEach(() => {
    try {
      http?.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('uses an exact cookie-bound POST without bearer evidence', async () => {
    const result = firstValueFrom(
      api.resolveExpiredLogout(
        operation,
        refreshSlot,
        operationId,
      ),
    );

    const request = http.expectOne(
      base + '/coordinated/logout/resolve-expired',
    );

    expect(request.request.method).toBe('POST');

    expect(request.request.body).toEqual({
      ...operation,
      refreshSlot,
      operationId,
    });

    expect(request.request.withCredentials).toBe(true);
    expect(request.request.credentials).toBe('include');
    expect(request.request.redirect).toBe('error');
    expect(request.request.context.get(AUTH_REQUIRED)).toBe(false);
    expect(request.request.headers.has('Authorization')).toBe(false);

    request.flush({
      operationId,
      contextRevision: '5',
    });

    await expect(result).resolves.toMatchObject({
      operationId,
      contextRevision: '5',
    });
  });

  it('rejects a zero context revision without a request', () => {
    expect(() => api.resolveExpiredLogout(
      { ...operation, contextRevision: '0' },
      refreshSlot,
      operationId,
    )).toThrow();
  });

  it('rejects an invalid operation identifier', () => {
    expect(() => api.resolveExpiredLogout(
      operation,
      refreshSlot,
      'invalid',
    )).toThrow();
  });

  it('rejects a refresh slot equal to the context slot', () => {
    expect(() => api.resolveExpiredLogout(
      operation,
      operation.contextSlot,
      operationId,
    )).toThrow();
  });

  it('rejects a refresh slot equal to the operation slot', () => {
    expect(() => api.resolveExpiredLogout(
      operation,
      operation.operationSlot,
      operationId,
    )).toThrow();
  });

  it('rejects a mismatched committed operation receipt', async () => {
    const result = firstValueFrom(
      api.resolveExpiredLogout(
        operation,
        refreshSlot,
        operationId,
      ),
    );

    const assertion = expect(result).rejects.toBeDefined();

    http.expectOne(
      base + '/coordinated/logout/resolve-expired',
    ).flush({
      operationId: '87654321-1234-4234-8234-123456789abc',
      contextRevision: '5',
    });

    await assertion;
  });

  it('rejects a receipt without a committed revision advance', async () => {
    const result = firstValueFrom(
      api.resolveExpiredLogout(
        operation,
        refreshSlot,
        operationId,
      ),
    );

    const assertion = expect(result).rejects.toBeDefined();

    http.expectOne(
      base + '/coordinated/logout/resolve-expired',
    ).flush({
      operationId,
      contextRevision: '4',
    });

    await assertion;
  });

  it('rejects a receipt advancing more than one revision', async () => {
    const result = firstValueFrom(
      api.resolveExpiredLogout(
        operation,
        refreshSlot,
        operationId,
      ),
    );

    const assertion = expect(result).rejects.toBeDefined();

    http.expectOne(
      base + '/coordinated/logout/resolve-expired',
    ).flush({
      operationId,
      contextRevision: '6',
    });

    await assertion;
  });

  it('rejects unexpected fields in an otherwise exact receipt', async () => {
    const result = firstValueFrom(
      api.resolveExpiredLogout(
        operation,
        refreshSlot,
        operationId,
      ),
    );

    const assertion = expect(result).rejects.toBeDefined();

    http.expectOne(
      base + '/coordinated/logout/resolve-expired',
    ).flush({
      operationId,
      contextRevision: '5',
      unexpected: true,
    });

    await assertion;
  });
});
