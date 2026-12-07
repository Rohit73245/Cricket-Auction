import { isEmail } from 'class-validator';

export const ACCOUNT_VALIDATION_POLICY = Object.freeze({
  fullNameMinLength: 2,
  fullNameMaxLength: 100,
  usernameMinLength: 3,
  usernameMaxLength: 20,
  emailMaxLength: 254,
  passwordMinLength: 8,
  passwordMaxLength: 128,
});

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,20}$/;

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

const UNPAIRED_SURROGATE_PATTERN = /[\uD800-\uDFFF]/u;

const ASCII_EMAIL_PATTERN = /^[\x21-\x7E]+$/;

const EMAIL_OPTIONS = Object.freeze({
  allow_utf8_local_part: false,
  require_tld: true,
  allow_display_name: false,
  allow_ip_domain: false,
});

function isWellFormedText(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    !UNPAIRED_SURROGATE_PATTERN.test(value) &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

function hasCodePointLength(
  value: string,
  minimum: number,
  maximum: number,
): boolean {
  if (value.length > maximum * 2) {
    return false;
  }

  const length = [...value].length;

  return length >= minimum && length <= maximum;
}

export function normalizeFullName(
  value: unknown,
): string | null {
  if (!isWellFormedText(value)) {
    return null;
  }

  const normalized = value.trim();

  if (
    !hasCodePointLength(
      normalized,
      ACCOUNT_VALIDATION_POLICY.fullNameMinLength,
      ACCOUNT_VALIDATION_POLICY.fullNameMaxLength,
    )
  ) {
    return null;
  }

  return normalized;
}

export function isValidUsername(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    USERNAME_PATTERN.test(value)
  );
}

export function normalizeUsername(
  value: unknown,
): string | null {
  if (!isValidUsername(value)) {
    return null;
  }

  return value.toLowerCase();
}

export function normalizeEmail(
  value: unknown,
): string | null {
  if (!isWellFormedText(value)) {
    return null;
  }

  const trimmed = value.trim();

  if (
    trimmed.length === 0 ||
    trimmed.length >
      ACCOUNT_VALIDATION_POLICY.emailMaxLength ||
    !ASCII_EMAIL_PATTERN.test(trimmed) ||
    trimmed.includes('"')
  ) {
    return null;
  }

  const normalized = trimmed.toLowerCase();

  if (!isEmail(normalized, { ...EMAIL_OPTIONS })) {
    return null;
  }

  return normalized;
}

export function isValidPassword(
  value: unknown,
): value is string {
  if (!isWellFormedText(value)) {
    return false;
  }

  if (
    !hasCodePointLength(
      value,
      ACCOUNT_VALIDATION_POLICY.passwordMinLength,
      ACCOUNT_VALIDATION_POLICY.passwordMaxLength,
    )
  ) {
    return false;
  }

  return value.trim().length > 0;
}

export function passwordsMatch(
  password: unknown,
  confirmation: unknown,
): boolean {
  return (
    isValidPassword(password) &&
    typeof confirmation === 'string' &&
    password === confirmation
  );
}
