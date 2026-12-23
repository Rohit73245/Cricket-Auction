import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { describe, it, expect, afterEach } from 'vitest';

import { AUTH_API_ENDPOINTS, DEFAULT_AUTH_API_BASE_URL } from '../config/auth-api.config';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { AuthApiService } from '../services/auth-api.service';

import {
  productionAuthTransportInterceptor,
  targetsLegacyAuthMutation,
} from './production-auth-transport.interceptor';

const base = DEFAULT_AUTH_API_BASE_URL;

const forbidden = [
  'login',
  'refresh',
  'logout',
  'session-recovery',
  'google/challenge',
  'google/login',
  'google/enrollment',
];

describe('Production authentication transport restriction', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup(enabled: boolean) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: enabled,
        },
        provideHttpClient(withInterceptors([productionAuthTransportInterceptor])),
        provideHttpClientTesting(),
      ],
    });

    return {
      client: TestBed.inject(HttpClient),
      http: TestBed.inject(HttpTestingController),
      api: TestBed.inject(AuthApiService),
    };
  }

  it.each(forbidden)('identifies legacy endpoint %s', (endpoint) => {
    expect(targetsLegacyAuthMutation(`${base}/${endpoint}`, base)).toBe(true);
  });

  it.each(forbidden)('blocks direct HTTP fallback to %s', async (endpoint) => {
    const { client, http } = setup(true);
    const url = `${base}/${endpoint}`;

    await expect(firstValueFrom(client.post(url, null))).rejects.toMatchObject({ status: 400 });

    http.expectNone(url);
    http.verify();
  });

  it.each(forbidden)('blocks query and trailing-slash variants of %s', (endpoint) => {
    expect(targetsLegacyAuthMutation(`${base}/${endpoint}/?example=1`, base)).toBe(true);
  });

  it.each(forbidden)('preserves isolated compatibility for %s', async (endpoint) => {
    const { client, http } = setup(false);
    const url = `${base}/${endpoint}`;

    const result = firstValueFrom(client.post(url, null));
    http.expectOne(url).flush({ accepted: true });

    await expect(result).resolves.toEqual({ accepted: true });
    http.verify();
  });

  const allowed = Object.values(AUTH_API_ENDPOINTS).filter(
    (endpoint) => !forbidden.includes(endpoint),
  );

  it.each(allowed)('preserves approved endpoint %s', (endpoint) => {
    expect(targetsLegacyAuthMutation(`${base}/${endpoint}`, base)).toBe(false);
  });

  it('does not classify unrelated external destinations', () => {
    expect(targetsLegacyAuthMutation('https://example.org/api/v1/auth/login', base)).toBe(false);
  });

  it('prevents direct legacy refresh before HTTP transmission', () => {
    const { api, http } = setup(true);

    expect(() => api.refresh()).toThrow();
    http.expectNone(`${base}/refresh`);
    http.verify();
  });

  it('prevents direct legacy login before HTTP transmission', () => {
    const { api, http } = setup(true);

    expect(() =>
      api.login({
        identifier: 'example',
        password: 'example-password',
      }),
    ).toThrow();

    http.expectNone(`${base}/login`);
    http.verify();
  });

  it('prevents direct bound refresh before HTTP transmission', () => {
    const { api, http } = setup(true);

    expect(() => api.refreshBound('aaa.bbb.ccc')).toThrow();

    http.expectNone(`${base}/refresh`);
    http.verify();
  });

  it('prevents direct legacy logout before HTTP transmission', () => {
    const { api, http } = setup(true);

    expect(() => api.logout('aaa.bbb.ccc')).toThrow();

    http.expectNone(`${base}/logout`);
    http.verify();
  });

  it('prevents direct legacy session recovery', () => {
    const { api, http } = setup(true);

    expect(() => api.recoverSession('aaa.bbb.ccc')).toThrow();

    http.expectNone(`${base}/session-recovery`);
    http.verify();
  });

  it('prevents direct legacy Google challenge acquisition', () => {
    const { api, http } = setup(true);

    expect(() => api.googleChallenge()).toThrow();

    http.expectNone(`${base}/google/challenge`);
    http.verify();
  });

  it('prevents direct legacy Google login', () => {
    const { api, http } = setup(true);

    expect(() =>
      api.googleLogin({
        credential: 'example',
        nonce: 'example',
      }),
    ).toThrow();

    http.expectNone(`${base}/google/login`);
    http.verify();
  });

  it('prevents direct legacy Google enrollment', () => {
    const { api, http } = setup(true);

    expect(() =>
      api.googleEnrollment({
        token: 'example',
        username: 'example',
      }),
    ).toThrow();

    http.expectNone(`${base}/google/enrollment`);
    http.verify();
  });
});
