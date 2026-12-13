import type {
  RegisterRequest,
} from '../models/auth.models';

export const REGISTRATION_VALIDATION_LIMITS =
  Object.freeze({
    fullNameMinLength: 2,
    fullNameMaxLength: 100,
    usernameMinLength: 3,
    usernameMaxLength: 20,
    emailMaxLength: 254,
    passwordMinLength: 8,
    passwordMaxLength: 128,
  });

export type RegistrationField =
  keyof RegisterRequest;

export type RegistrationValidationErrors =
  Readonly<Partial<Record<RegistrationField, string>>>;

function isWellFormedText(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    !/\p{Cc}/u.test(value)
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

export function isValidRegistrationFullName(
  value: unknown,
): value is string {
  return (
    isWellFormedText(value) &&
    hasCodePointLength(
      value.trim(),
      REGISTRATION_VALIDATION_LIMITS.fullNameMinLength,
      REGISTRATION_VALIDATION_LIMITS.fullNameMaxLength,
    )
  );
}

export function isValidRegistrationUsername(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length >=
      REGISTRATION_VALIDATION_LIMITS.usernameMinLength &&
    value.length <=
      REGISTRATION_VALIDATION_LIMITS.usernameMaxLength &&
    !/[^A-Za-z0-9_.-]/u.test(value)
  );
}

/**
 * Client-side email screening only.
 * The backend remains authoritative for email validity.
 */
export function isValidRegistrationEmail(
  value: unknown,
): value is string {
  if (!isWellFormedText(value)) {
    return false;
  }

  const email = value.trim();

  if (
    email.length === 0 ||
    email.length >
      REGISTRATION_VALIDATION_LIMITS.emailMaxLength ||
    /[^\x21-\x7E]/u.test(email) ||
    email.includes('"')
  ) {
    return false;
  }

  const parts = email.split('@');

  if (parts.length !== 2) {
    return false;
  }

  const [local, domain] = parts;

  if (
    local.length === 0 ||
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    /[^A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]/u.test(local)
  ) {
    return false;
  }

  const labels = domain.split('.');

  if (labels.length < 2) {
    return false;
  }

  if (
    labels.some(
      label =>
        label.length === 0 ||
        label.length > 63 ||
        /[^A-Za-z0-9-]/u.test(label) ||
        label.startsWith('-') ||
        label.endsWith('-'),
    )
  ) {
    return false;
  }

  const tld = labels[labels.length - 1];

  return (
    /^[A-Za-z]{2,63}$/u.test(tld) ||
    /^xn--[A-Za-z0-9-]+$/iu.test(tld)
  );
}

export function isValidRegistrationPassword(
  value: unknown,
): value is string {
  return (
    isWellFormedText(value) &&
    hasCodePointLength(
      value,
      REGISTRATION_VALIDATION_LIMITS.passwordMinLength,
      REGISTRATION_VALIDATION_LIMITS.passwordMaxLength,
    ) &&
    value.trim().length > 0
  );
}

export function registrationPasswordsMatch(
  password: unknown,
  confirmation: unknown,
): boolean {
  return (
    isValidRegistrationPassword(password) &&
    typeof confirmation === 'string' &&
    password === confirmation
  );
}

export function validateRegistration(
  request: RegisterRequest,
): RegistrationValidationErrors {
  const errors:
    Partial<Record<RegistrationField, string>> = {};

  if (!isValidRegistrationFullName(request.fullName)) {
    errors.fullName =
      'Enter a full name containing 2 to 100 valid characters.';
  }

  if (!isValidRegistrationUsername(request.username)) {
    errors.username =
      'Use 3 to 20 letters, numbers, underscores, dots or hyphens.';
  }

  if (!isValidRegistrationEmail(request.email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (!isValidRegistrationPassword(request.password)) {
    errors.password =
      'Use a password containing 8 to 128 valid characters.';
  }

  if (
    !registrationPasswordsMatch(
      request.password,
      request.confirmPassword,
    )
  ) {
    errors.confirmPassword =
      'Passwords must match exactly.';
  }

  return Object.freeze(errors);
}
