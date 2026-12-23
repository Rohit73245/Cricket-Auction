import {
  HttpClient,
  HttpHeaders,
} from '@angular/common/http';

import {
  inject,
  Injectable,
} from '@angular/core';

import {
  map,
  type Observable,
} from 'rxjs';

import {
  AUTH_API_BASE_URL,
  buildAuthApiUrl,
  normalizeAuthApiBaseUrl,
  type AuthApiEndpoint,
} from '../config/auth-api.config';

import type {
  RegisterRequest,
  RegisterResponse,
  UsernameAvailabilityRequest,
  UsernameAvailabilityResponse,
  LoginRequest,
  LoginResponse,
  RefreshResponse,
  LogoutResponse,
  OwnAccountResponse,
  VerifyEmailRequest,
  VerifyEmailResponse,
  ResendVerificationRequest,
  ResendVerificationResponse,
  ForgotPasswordRequest,
  ForgotPasswordResponse,
  ResetPasswordRequest,
  ResetPasswordResponse,
  GoogleChallengeRequest,
  GoogleChallengeResponse,
  GoogleAuthenticationRequest,
  GoogleAuthenticationResponse,
  GoogleEnrollmentRequest,
  GoogleEnrollmentResponse,
} from '../models/auth.models';

import {
  AuthResponseValidationError,
  parseAccessCredentialsResponse,
  parseOwnAccountResponse,
  parseUsernameAvailabilityResponse,
  parseLogoutResponse,
  parseVerifyEmailResponse,
  parseResendVerificationResponse,
  parseForgotPasswordResponse,
  parseResetPasswordResponse,
  parseGoogleChallengeResponse,
  parseGoogleAuthenticationResponse,
  parseGoogleEnrollmentResponse,
} from '../models/auth-response.validation';

import {
  PRODUCTION_COORDINATED_AUTH,
  isLegacyAuthMutationEndpoint,
} from '../config/production-coordinated-auth.config';

export class AuthRequestValidationError extends Error {
  constructor() {
    super('Invalid authentication request.');
    this.name = 'AuthRequestValidationError';
  }
}

/**
 * Authentication HTTP transport.
 *
 * This service does not own authentication state,
 * persist credentials, refresh automatically,
 * or retry authentication requests.
 *
 * Successful response bodies are treated as unknown
 * until validated against the public API contracts.
 */
@Injectable({
  providedIn: 'root',
})
export class AuthApiService {
  private readonly http = inject(HttpClient);

  private readonly productionCoordinated =
    inject(PRODUCTION_COORDINATED_AUTH);

  private readonly baseUrl =
    normalizeAuthApiBaseUrl(
      inject(AUTH_API_BASE_URL),
    );

  private url(endpoint: AuthApiEndpoint): string {
    if (
      this.productionCoordinated &&
      isLegacyAuthMutationEndpoint(endpoint)
    ) {
      // Reject before constructing or sending the HTTP request.
      throw new AuthRequestValidationError();
    }

    return buildAuthApiUrl(
      this.baseUrl,
      endpoint,
    );
  }

  private authorizationHeaders(
    accessToken: string,
  ): HttpHeaders {
    if (
      typeof accessToken !== 'string' ||
      accessToken.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
        accessToken,
      )
    ) {
      throw new AuthRequestValidationError();
    }

    return new HttpHeaders({
      Authorization: `Bearer ${accessToken}`,
    });
  }

  private post<T>(
    endpoint: AuthApiEndpoint,
    body: object | null,
    parser: (value: unknown) => T,
    withCredentials = false,
  ): Observable<T> {
    return this.http.post<unknown>(
      this.url(endpoint),
      body,
      {
        withCredentials,
      },
    ).pipe(
      map(parser),
    );
  }

  checkUsernameAvailability(
    request: UsernameAvailabilityRequest,
  ): Observable<UsernameAvailabilityResponse> {
    const username = request?.username;

    if (
      typeof username !== 'string' ||
      username.length < 3 ||
      username.length > 20 ||
      /[^A-Za-z0-9_.-]/u.test(username)
    ) {
      throw new AuthRequestValidationError();
    }

    return this.post(
      'usernameAvailability',
      { username },
      parseUsernameAvailabilityResponse,
    );
  }

  register(
    request: RegisterRequest,
  ): Observable<RegisterResponse> {
    return this.post(
      'register',
      {
        fullName: request.fullName,
        username: request.username,
        email: request.email,
        password: request.password,
        confirmPassword: request.confirmPassword,
      },
      parseOwnAccountResponse,
    );
  }

  login(
    request: LoginRequest,
  ): Observable<LoginResponse> {
    return this.post(
      'login',
      {
        identifier: request.identifier,
        password: request.password,
      },
      parseAccessCredentialsResponse,
      true,
    );
  }

  refresh(): Observable<RefreshResponse> {
    return this.post(
      'refresh',
      null,
      parseAccessCredentialsResponse,
      true,
    );
  }

  /**
   * Refresh an established session using signed evidence.
   * Initial restoration uses refresh() instead.
   */
  refreshBound(
    signedEvidence: string,
  ): Observable<RefreshResponse> {
    return this.http.post<unknown>(
      this.url('refresh'),
      null,
      {
        headers: this.authorizationHeaders(
          signedEvidence,
        ),
        withCredentials: true,
      },
    ).pipe(
      map(parseAccessCredentialsResponse),
    );
  }

  logout(
    accessToken: string,
  ): Observable<LogoutResponse> {
    return this.http.post<unknown>(
      this.url('logout'),
      null,
      {
        headers: this.authorizationHeaders(
          accessToken,
        ),
        withCredentials: true,
      },
    ).pipe(
      map(parseLogoutResponse),
    );
  }

  /**
   * Revoke only the session identified by the supplied
   * signed access credential. Never refresh or rotate.
   */
  recoverSession(
    accessToken: string,
  ): Observable<void> {
    return this.http.post<unknown>(
      this.url('sessionRecovery'),
      null,
      {
        headers: this.authorizationHeaders(
          accessToken,
        ),
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
        observe: 'response',
      },
    ).pipe(
      map((response): void => {
        if (
          response.status !== 204 ||
          response.body !== null
        ) {
          throw new AuthResponseValidationError();
        }
      }),
    );
  }

  me(
    accessToken: string,
  ): Observable<OwnAccountResponse> {
    return this.http.get<unknown>(
      this.url('me'),
      {
        headers: this.authorizationHeaders(
          accessToken,
        ),
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      },
    ).pipe(
      map(parseOwnAccountResponse),
    );
  }

  verifyEmail(
    request: VerifyEmailRequest,
  ): Observable<VerifyEmailResponse> {
    return this.http.post<unknown>(
      this.url('verifyEmail'),
      {
        token: request.token,
      },
      {
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      },
    ).pipe(
      map(parseVerifyEmailResponse),
    );
  }

  resendVerification(
    request: ResendVerificationRequest,
  ): Observable<ResendVerificationResponse> {
    return this.http.post<unknown>(
      this.url('resendVerification'),
      {
        email: request.email,
      },
      {
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      },
    ).pipe(
      map(parseResendVerificationResponse),
    );
  }

  forgotPassword(
    request: ForgotPasswordRequest,
  ): Observable<ForgotPasswordResponse> {
    return this.http.post<unknown>(
      this.url('forgotPassword'),
      {
        email: request.email,
      },
      {
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      },
    ).pipe(
      map(parseForgotPasswordResponse),
    );
  }

  resetPassword(
    request: ResetPasswordRequest,
  ): Observable<ResetPasswordResponse> {
    return this.http.post<unknown>(
      this.url('resetPassword'),
      {
        token: request.token,
        password: request.password,
        confirmPassword: request.confirmPassword,
      },
      {
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      },
    ).pipe(
      map(parseResetPasswordResponse),
    );
  }

  googleChallenge(): Observable<GoogleChallengeResponse> {
    const request: GoogleChallengeRequest = {};

    return this.post(
      'googleChallenge',
      request,
      parseGoogleChallengeResponse,
      true,
    );
  }

  googleLogin(
    request: GoogleAuthenticationRequest,
  ): Observable<GoogleAuthenticationResponse> {
    return this.post(
      'googleLogin',
      {
        credential: request.credential,
        nonce: request.nonce,
      },
      parseGoogleAuthenticationResponse,
      true,
    );
  }

  googleEnrollment(
    request: GoogleEnrollmentRequest,
  ): Observable<GoogleEnrollmentResponse> {
    return this.post(
      'googleEnrollment',
      {
        token: request.token,
        ...(request.fullName === undefined
          ? {}
          : { fullName: request.fullName }),
        username: request.username,
      },
      parseGoogleEnrollmentResponse,
      true,
    );
  }
}
