import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { AUTH_API_BASE_URL } from '../config/auth-api.config';
import { AUTH_REQUIRED } from '../http/auth-request.context';

import {
  CoordinatedAuthApiService,
} from './coordinated-auth-api.service';

const baseUrl = 'https://api.example.test/api/v1/auth';

const endpoint =
  baseUrl + '/coordinated/google/enrollment/verify-successor';

const predecessor = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
  operationSlot: 'b'.repeat(64),
};

const successorSlot = 'c'.repeat(64);

const evidence = {
  predecessorOperationId: '11111111-1111-4111-8111-111111111111',
  successorOperationId: '22222222-2222-4222-8222-222222222222',
  operationExpiresAt: '2026-12-16T12:00:00.000Z',
  enrollmentExpiresAt: '2026-12-15T12:05:00.000Z',
  enrollmentSlot: 'd'.repeat(64),
};

const response = {
  verified: true,
  contextRevision: predecessor.contextRevision,
  ...evidence,
};

describe('coordinated Google successor verification transport', () => {
  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue: baseUrl,
        },
      ],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('sends only approved fields and accepts exact evidence', () => {
    let received: unknown;

    api.verifyGoogleEnrollmentSuccessor(
      predecessor, successorSlot, evidence,
    ).subscribe(value => received = value);

    const request = http.expectOne(endpoint);

    expect(request.request.method).toBe('POST');

    expect(request.request.body).toEqual({
      contextSlot: predecessor.contextSlot,
      contextRevision: predecessor.contextRevision,
      predecessorSlot: predecessor.operationSlot,
      successorSlot,
    });

    expect(request.request.withCredentials).toBe(true);
    expect(request.request.credentials).toBe('include');
    expect(request.request.redirect).toBe('error');
    expect(request.request.context.get(AUTH_REQUIRED)).toBe(false);
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(request.request.headers.get('Content-Type'))
      .toBe('application/json');

    request.flush(response);

    expect(received).toEqual(response);
    expect(Object.isFrozen(received)).toBe(true);
  });

  it.each([
    { ...response, contextRevision: '8' },
    { ...response, contextRevision: '6' },
    {
      ...response,
      predecessorOperationId: '33333333-3333-4333-8333-333333333333',
    },
    {
      ...response,
      successorOperationId: '33333333-3333-4333-8333-333333333333',
    },
    {
      ...response,
      operationExpiresAt: '2026-12-16T13:00:00.000Z',
    },
    {
      ...response,
      enrollmentExpiresAt: '2026-12-15T12:04:00.000Z',
    },
    { ...response, enrollmentSlot: 'e'.repeat(64) },
    { ...response, verified: false },
    { ...response, token: 'synthetic-secret' },
  ])('rejects mismatched server evidence %#', candidate => {
    let accepted = false;
    let rejected = false;

    api.verifyGoogleEnrollmentSuccessor(
      predecessor, successorSlot, evidence,
    ).subscribe({
      next: () => accepted = true,
      error: () => rejected = true,
    });

    http.expectOne(endpoint).flush(candidate);

    expect(accepted).toBe(false);
    expect(rejected).toBe(true);
  });

  it.each([
    predecessor.contextSlot,
    predecessor.operationSlot,
    '',
    'C'.repeat(64),
    'c'.repeat(63),
    'c'.repeat(64) + String.fromCharCode(10),
  ])('rejects invalid successor slot %# without HTTP', candidate => {
    expect(() => api.verifyGoogleEnrollmentSuccessor(
      predecessor, candidate, evidence,
    )).toThrow();

    http.expectNone(endpoint);
  });

  it.each([
    predecessor.contextSlot,
    predecessor.operationSlot,
    successorSlot,
  ])('rejects enrollment slot collisions %#', candidate => {
    expect(() => api.verifyGoogleEnrollmentSuccessor(
      predecessor,
      successorSlot,
      { ...evidence, enrollmentSlot: candidate },
    )).toThrow();

    http.expectNone(endpoint);
  });

  it.each([
    '0',
    '01',
    '-1',
    '9223372036854775808',
  ])('rejects invalid context revision %s', candidate => {
    expect(() => api.verifyGoogleEnrollmentSuccessor(
      { ...predecessor, contextRevision: candidate },
      successorSlot,
      evidence,
    )).toThrow();

    http.expectNone(endpoint);
  });

  it('rejects identical predecessor and successor IDs', () => {
    expect(() => api.verifyGoogleEnrollmentSuccessor(
      predecessor,
      successorSlot,
      {
        ...evidence,
        successorOperationId: evidence.predecessorOperationId,
      },
    )).toThrow();

    http.expectNone(endpoint);
  });

  it('snapshots expected evidence before sending the request', () => {
    const mutable = { ...evidence };
    let received: unknown;

    const result = api.verifyGoogleEnrollmentSuccessor(
      predecessor, successorSlot, mutable,
    );

    mutable.enrollmentSlot = 'e'.repeat(64);

    result.subscribe(value => received = value);

    http.expectOne(endpoint).flush(response);

    expect(received).toEqual(response);
  });

  it.each([401, 409, 429, 503])(
    'preserves HTTP failure %s without automatic retry',
    status => {
      let rejectedStatus: number | undefined;

      api.verifyGoogleEnrollmentSuccessor(
        predecessor, successorSlot, evidence,
      ).subscribe({
        error: error => rejectedStatus = error.status,
      });

      http.expectOne(endpoint).flush(
        {},
        { status, statusText: 'Rejected' },
      );

      expect(rejectedStatus).toBe(status);
      http.expectNone(endpoint);
    },
  );
});
