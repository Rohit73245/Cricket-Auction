import type {
  UserSelect,
  UserGetPayload,
} from '../../../generated/prisma/models/User.js';

/**
 * Minimal identity for authorized participant-facing
 * functionality. This selection does not grant access.
 */
export const PARTICIPANT_IDENTITY_SELECT = Object.freeze({
  id: true,
  username: true,
} as const satisfies UserSelect);

/**
 * Account information intended only for the account
 * owner after authorization.
 */
export const OWN_ACCOUNT_SELECT = Object.freeze({
  id: true,
  fullName: true,
  username: true,
  email: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies UserSelect);

/**
 * Sensitive internal authentication record.
 * Never serialize this record into an HTTP response.
 */
export const AUTHENTICATION_ACCOUNT_SELECT = Object.freeze({
  id: true,
  passwordHash: true,
  emailVerifiedAt: true,
} as const satisfies UserSelect);

export type ParticipantIdentityRecord = UserGetPayload<{
  select: typeof PARTICIPANT_IDENTITY_SELECT;
}>;

export type OwnAccountRecord = UserGetPayload<{
  select: typeof OWN_ACCOUNT_SELECT;
}>;

export type AuthenticationAccountRecord = UserGetPayload<{
  select: typeof AUTHENTICATION_ACCOUNT_SELECT;
}>;

export type ParticipantIdentityResponse = Readonly<{
  id: string;
  username: string;
}>;

export type OwnAccountResponse = Readonly<{
  id: string;
  fullName: string;
  username: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}>;

/**
 * Explicit mapping provides a second protection layer
 * if a caller supplies a wider database record.
 */
export function toParticipantIdentityResponse(
  account: ParticipantIdentityRecord,
): ParticipantIdentityResponse {
  return Object.freeze({
    id: account.id,
    username: account.username,
  });
}

export function toOwnAccountResponse(
  account: OwnAccountRecord,
): OwnAccountResponse {
  return Object.freeze({
    id: account.id,
    fullName: account.fullName,
    username: account.username,
    email: account.email,
    emailVerified: account.emailVerifiedAt !== null,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  });
}
