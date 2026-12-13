/**
 * Public authentication HTTP contracts.
 *
 * These models describe the backend's public JSON responses
 * and request payloads, not internal authentication records.
 *
 * Refresh credentials and browser-binding cookies must never
 * be represented as frontend-managed credentials.
 */

export interface RegisterRequest {
  readonly fullName: string;
  readonly username: string;
  readonly email: string;
  readonly password: string;
  readonly confirmPassword: string;
}

export interface LoginRequest {
  readonly identifier: string;
  readonly password: string;
}

export interface OwnAccountResponse {
  readonly id: string;
  readonly fullName: string;
  readonly username: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Public access credentials returned by login and refresh.
 *
 * expiresIn is expressed in seconds.
 * Access tokens must be held in memory only.
 */
export interface AccessCredentialsResponse {
  readonly userId: string;
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
}

export type RegisterResponse = OwnAccountResponse;

export type LoginResponse = AccessCredentialsResponse;

export type RefreshResponse = AccessCredentialsResponse;

export type LogoutResponse = void;

export interface VerifyEmailRequest {
  readonly token: string;
}

export interface VerifyEmailResponse {
  readonly verified: true;
}

export interface ResendVerificationRequest {
  readonly email: string;
}

export interface ResendVerificationResponse {
  readonly message: string;
}

export interface ForgotPasswordRequest {
  readonly email: string;
}

export interface ForgotPasswordResponse {
  readonly message: string;
}

export interface ResetPasswordRequest {
  readonly token: string;
  readonly password: string;
  readonly confirmPassword: string;
}

export interface ResetPasswordResponse {
  readonly reset: true;
}

/**
 * Google challenge issuance requires an empty JSON object.
 */
export type GoogleChallengeRequest =
  Readonly<Record<string, never>>;

export interface GoogleChallengeResponse {
  readonly nonce: string;
  readonly expiresAt: string;
}

export interface GoogleAuthenticationRequest {
  readonly credential: string;
  readonly nonce: string;
}

export interface GoogleAuthenticatedResponse
  extends AccessCredentialsResponse {
  readonly status: 'AUTHENTICATED';
}

export interface GoogleRegistrationRequiredResponse {
  readonly status: 'REGISTRATION_REQUIRED';
  readonly token: string;
  readonly expiresAt: string;
  readonly fullName: string | null;
}

export type GoogleAuthenticationResponse =
  | GoogleAuthenticatedResponse
  | GoogleRegistrationRequiredResponse;

export interface GoogleEnrollmentRequest {
  readonly token: string;
  readonly fullName?: string;
  readonly username: string;
}

export interface GoogleEnrollmentResponse
  extends GoogleAuthenticatedResponse {
  readonly account: OwnAccountResponse;
}

/**
 * Public username availability contracts.
 * Availability is advisory and does not reserve a username.
 */
export interface UsernameAvailabilityRequest {
  readonly username: string;
}

export interface UsernameAvailabilityResponse {
  readonly available: boolean;
}
