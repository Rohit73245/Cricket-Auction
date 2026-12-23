export type BrowserOperationKind =
  | 'EMAIL_LOGIN'
  | 'GOOGLE_CHALLENGE'
  | 'GOOGLE_LOGIN'
  | 'GOOGLE_ENROLLMENT'
  | 'SESSION_REFRESH'
  | 'SESSION_RESTORE';

export interface BrowserContextMetadata {
  readonly slot: string;
  readonly revision: string;
  readonly expiresAt: string;
}

export interface BrowserOperationMetadata {
  readonly id: string;
  readonly kind: BrowserOperationKind;
  readonly slot: string;
  readonly expiresAt: string;
}

export interface BrowserRefreshMetadata {
  readonly slot: string;
  readonly generation: string;
  readonly expiresAt: string;
}

export type BrowserPreparationKind = Exclude<
  BrowserOperationKind,
  'GOOGLE_ENROLLMENT'
>;

export interface BrowserPreparationMetadata {
  readonly requestId: string;
  readonly kind: BrowserPreparationKind;
  readonly contextRevision: string;
}

export interface BrowserCoordinationMetadata {
  readonly version: 1 | 2;
  readonly preparation?: BrowserPreparationMetadata | null;
  readonly context: BrowserContextMetadata;
  readonly operation: BrowserOperationMetadata | null;
  readonly refresh: BrowserRefreshMetadata | null;
}

export class BrowserCoordinationMetadataError extends Error {
  constructor() {
    super('Invalid browser coordination metadata.');
    this.name = 'BrowserCoordinationMetadataError';
  }
}

function invalid(): never {
  throw new BrowserCoordinationMetadataError();
}

function exact(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const prototype = Object.getPrototypeOf(value);

  if (
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    return invalid();
  }

  const actual = Reflect.ownKeys(value);

  if (
    actual.length !== keys.length ||
    actual.some(
      key => typeof key !== 'string' || !keys.includes(key),
    )
  ) {
    return invalid();
  }

  const result: Record<string, unknown> = Object.create(null);

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      return invalid();
    }

    result[key] = descriptor.value;
  }

  return result;
}

function slot(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 64 ||
    /[^a-f0-9]/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function counter(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 19 ||
    !/^(?:0|[1-9][0-9]*)$(?![\s\S])/.test(value) ||
    BigInt(value) > 9223372036854775807n
  ) {
    return invalid();
  }

  return value;
}

function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function timestamp(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 24
  ) {
    return invalid();
  }

  const parsed = Date.parse(value);

  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString() !== value
  ) {
    return invalid();
  }

  return value;
}

function kind(value: unknown): BrowserOperationKind {
  switch (value) {
    case 'EMAIL_LOGIN':
    case 'GOOGLE_CHALLENGE':
    case 'GOOGLE_LOGIN':
    case 'GOOGLE_ENROLLMENT':
    case 'SESSION_REFRESH':
    case 'SESSION_RESTORE':
      return value;
    default:
      return invalid();
  }
}

export function parseBrowserCoordinationMetadata(
  value: unknown,
): BrowserCoordinationMetadata {
  if (typeof value !== 'object' || value === null) {
    return invalid();
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    value, 'version',
  );

  if (
    !descriptor ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value')
  ) {
    return invalid();
  }

  const version: unknown = descriptor.value;

  if (version !== 1 && version !== 2) {
    return invalid();
  }

  const root = exact(value, [
    'version',
    'context',
    'operation',
    'refresh',
    ...(version === 2 ? ['preparation'] : []),
  ]);

  const contextRecord = exact(root['context'], [
    'slot',
    'revision',
    'expiresAt',
  ]);

  const context = Object.freeze({
    slot: slot(contextRecord['slot']),
    revision: counter(contextRecord['revision']),
    expiresAt: timestamp(contextRecord['expiresAt']),
  });

  let operation: BrowserOperationMetadata | null = null;

  if (root['operation'] !== null) {
    const record = exact(root['operation'], [
      'id',
      'kind',
      'slot',
      'expiresAt',
    ]);

    operation = Object.freeze({
      id: uuid(record['id']),
      kind: kind(record['kind']),
      slot: slot(record['slot']),
      expiresAt: timestamp(record['expiresAt']),
    });
  }

  let refresh: BrowserRefreshMetadata | null = null;

  if (root['refresh'] !== null) {
    const record = exact(root['refresh'], [
      'slot',
      'generation',
      'expiresAt',
    ]);

    refresh = Object.freeze({
      slot: slot(record['slot']),
      generation: counter(record['generation']),
      expiresAt: timestamp(record['expiresAt']),
    });
  }

  const slots = [
    context.slot,
    ...(operation === null ? [] : [operation.slot]),
    ...(refresh === null ? [] : [refresh.slot]),
  ];

  if (new Set(slots).size !== slots.length) {
    return invalid();
  }

  let preparation: BrowserPreparationMetadata | null = null;

  if (version === 2 && root['preparation'] !== null) {
    const record = exact(root['preparation'], [
      'requestId',
      'kind',
      'contextRevision',
    ]);

    const preparationKind = kind(record['kind']);
    const contextRevision = counter(record['contextRevision']);

    if (
      preparationKind === 'GOOGLE_ENROLLMENT' ||
      contextRevision !== context.revision ||
      BigInt(contextRevision) < 1n ||
      operation !== null
    ) {
      return invalid();
    }

    preparation = Object.freeze({
      requestId: uuid(record['requestId']),
      kind: preparationKind,
      contextRevision,
    });
  }

  return Object.freeze({
    version,
    context,
    operation,
    refresh,
    ...(version === 2 ? { preparation } : {}),
  });
}

/**
 * Logout uses a distinct metadata contract.
 *
 * These snapshots contain non-secret references only.
 * They must not enter session-issuance transitions.
 * The original context revision is retained until the
 * exact logout operation has been acknowledged.
 *
 * Persistence, authorization and lock ownership are
 * responsibilities of the calling coordination workflow.
 */
interface BrowserLogoutMetadataBase {
  readonly version: 2;
  readonly context: BrowserContextMetadata;
  readonly refresh: BrowserRefreshMetadata;
}

export type BrowserLogoutMetadata = BrowserLogoutMetadataBase &
  (
    | Readonly<{
        preparation: Readonly<{
          requestId: string;
          kind: 'SESSION_LOGOUT';
          contextRevision: string;
        }>;
        operation: null;
      }>
    | Readonly<{
        preparation: null;
        operation: Readonly<{
          id: string;
          kind: 'SESSION_LOGOUT';
          slot: string;
          expiresAt: string;
        }>;
      }>
  );

const MAX_LOGOUT_REVISION = 9223372036854775807n;

export function parseBrowserLogoutMetadata(value: unknown): BrowserLogoutMetadata {
  const root = exact(value, ['version', 'context', 'operation', 'refresh', 'preparation']);

  if (root['version'] !== 2) {
    return invalid();
  }

  // Reuse the existing strict context and refresh validators.
  const base = parseBrowserCoordinationMetadata({
    version: 2,
    context: root['context'],
    refresh: root['refresh'],
    preparation: null,
    operation: null,
  });

  const revision = BigInt(base.context.revision);

  if (
    base.refresh === null ||
    revision < 1n ||
    revision >= MAX_LOGOUT_REVISION ||
    (root['preparation'] === null) === (root['operation'] === null)
  ) {
    return invalid();
  }

  const common = {
    version: 2 as const,
    context: base.context,
    refresh: base.refresh,
  };

  if (root['preparation'] !== null) {
    const record = exact(root['preparation'], ['requestId', 'kind', 'contextRevision']);

    if (
      record['kind'] !== 'SESSION_LOGOUT' ||
      record['contextRevision'] !== base.context.revision
    ) {
      return invalid();
    }

    return Object.freeze({
      ...common,
      operation: null,
      preparation: Object.freeze({
        requestId: uuid(record['requestId']),
        kind: 'SESSION_LOGOUT' as const,
        contextRevision: base.context.revision,
      }),
    });
  }

  const record = exact(root['operation'], ['id', 'kind', 'slot', 'expiresAt']);

  const operationSlot = slot(record['slot']);

  if (
    record['kind'] !== 'SESSION_LOGOUT' ||
    operationSlot === base.context.slot ||
    operationSlot === base.refresh.slot
  ) {
    return invalid();
  }

  return Object.freeze({
    ...common,
    preparation: null,
    operation: Object.freeze({
      id: uuid(record['id']),
      kind: 'SESSION_LOGOUT' as const,
      slot: operationSlot,
      expiresAt: timestamp(record['expiresAt']),
    }),
  });
}

/**
 * Build a preparation marker before sending a logout
 * preparation request. The caller must persist and verify
 * it under the exclusive browser coordination lock.
 */
export function beginLogoutPreparationMetadata(
  value: BrowserCoordinationMetadata,
  requestId: string,
): BrowserLogoutMetadata {
  const metadata = parseBrowserCoordinationMetadata(value);

  if (metadata.operation !== null || metadata.preparation != null || metadata.refresh === null) {
    return invalid();
  }

  return parseBrowserLogoutMetadata({
    ...metadata,
    version: 2,
    preparation: {
      requestId,
      kind: 'SESSION_LOGOUT',
      contextRevision: metadata.context.revision,
    },
  });
}

export function acceptLogoutPreparationMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): BrowserLogoutMetadata {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, [
    'requestId',
    'operationId',
    'kind',
    'operationSlot',
    'expiresAt',
  ]);

  if (
    metadata.preparation === null ||
    response['requestId'] !== metadata.preparation.requestId ||
    response['kind'] !== 'SESSION_LOGOUT'
  ) {
    return invalid();
  }

  return parseBrowserLogoutMetadata({
    ...metadata,
    preparation: null,
    operation: {
      id: response['operationId'],
      kind: response['kind'],
      slot: response['operationSlot'],
      expiresAt: response['expiresAt'],
    },
  });
}

/**
 * Cancellation requires exact server confirmation.
 * Missing status or an HTTP error is never confirmation.
 */
export function acceptCancelledLogoutPreparationMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, ['requestId', 'cancelled']);

  if (
    metadata.preparation === null ||
    response['requestId'] !== metadata.preparation.requestId ||
    response['cancelled'] !== true
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    ...metadata,
    preparation: null,
    operation: null,
  });
}

/**
 * The same original revision must be used for execution,
 * authoritative status and acknowledgement.
 */
export function logoutOperationReference(value: BrowserLogoutMetadata) {
  const metadata = parseBrowserLogoutMetadata(value);

  if (metadata.operation === null) {
    return invalid();
  }

  return Object.freeze({
    contextSlot: metadata.context.slot,
    contextRevision: metadata.context.revision,
    operationSlot: metadata.operation.slot,
  });
}

export function assertLogoutConfirmationMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): void {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, ['operationId', 'confirmed']);

  if (
    metadata.operation === null ||
    response['operationId'] !== metadata.operation.id ||
    response['confirmed'] !== true
  ) {
    return invalid();
  }
}

function nextLogoutRevision(metadata: BrowserLogoutMetadata): string {
  return (BigInt(metadata.context.revision) + 1n).toString();
}

/**
 * Execution success is not acknowledgement.
 * Never advance or clear durable metadata at this boundary.
 */
export function assertCommittedLogoutExecutionMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): void {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, ['operationId', 'contextRevision']);

  if (
    metadata.operation === null ||
    response['operationId'] !== metadata.operation.id ||
    response['contextRevision'] !== nextLogoutRevision(metadata)
  ) {
    return invalid();
  }
}

export function readLogoutStatusMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): 'PENDING' | 'LOGOUT_COMMITTED' {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, [
    'operationId',
    'outcome',
    'originalRevision',
    'contextRevision',
  ]);

  if (
    metadata.operation === null ||
    response['operationId'] !== metadata.operation.id ||
    response['originalRevision'] !== metadata.context.revision
  ) {
    return invalid();
  }

  if (
    response['outcome'] === 'PENDING' &&
    response['contextRevision'] === metadata.context.revision
  ) {
    return 'PENDING';
  }

  if (
    response['outcome'] === 'LOGOUT_COMMITTED' &&
    response['contextRevision'] === nextLogoutRevision(metadata)
  ) {
    return 'LOGOUT_COMMITTED';
  }

  return invalid();
}

/**
 * Build the final non-authenticated coordination snapshot
 * only after exact server-confirmed acknowledgement.
 *
 * The caller must independently verify the current stored
 * snapshot, lock ownership and immutable local session target
 * before persistence or any local credential changes.
 */
export function acceptAcknowledgedLogoutMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, [
    'operationId',
    'outcome',
    'originalRevision',
    'contextRevision',
    'acknowledgedAt',
  ]);

  if (
    metadata.operation === null ||
    response['operationId'] !== metadata.operation.id ||
    response['outcome'] !== 'LOGOUT_ACKNOWLEDGED' ||
    response['originalRevision'] !== metadata.context.revision ||
    response['contextRevision'] !== nextLogoutRevision(metadata) ||
    Date.parse(timestamp(response['acknowledgedAt'])) >= Date.parse(metadata.operation.expiresAt)
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      ...metadata.context,
      revision: response['contextRevision'],
    },
    operation: null,
    preparation: null,
    refresh: null,
  });
}


/**
 * Apply an exact server-confirmed expired logout resolution.
 *
 * This transition is distinct from normal logout acknowledgement.
 * It never reconstructs authentication or fabricates an
 * acknowledgement timestamp.
 *
 * Local metadata and clock checks are supplementary only.
 * The dedicated backend transaction remains authoritative.
 * Production callers must hold the existing browser lock.
 */
export function acceptResolvedExpiredLogoutMetadata(
  value: BrowserLogoutMetadata,
  rawResponse: unknown,
  now: number,
): BrowserCoordinationMetadata {
  const metadata = parseBrowserLogoutMetadata(value);

  const response = exact(rawResponse, [
    'operationId',
    'contextRevision',
  ]);

  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    metadata.preparation !== null ||
    metadata.operation === null ||
    now < Date.parse(metadata.operation.expiresAt) ||
    now >= Date.parse(metadata.context.expiresAt) ||
    now >= Date.parse(metadata.refresh.expiresAt) ||
    response['operationId'] !== metadata.operation.id ||
    response['contextRevision'] !== nextLogoutRevision(metadata)
  ) {
    return invalid();
  }

  return parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      ...metadata.context,
      revision: response['contextRevision'],
    },
    operation: null,
    preparation: null,
    refresh: null,
  });
}

/**
 * Local snapshot equality is a consistency check only.
 * It does not prove server-side revocation or identity.
 */
export function sameBrowserLogoutMetadata(first: unknown, second: unknown): boolean {
  try {
    return (
      JSON.stringify(parseBrowserLogoutMetadata(first)) ===
      JSON.stringify(parseBrowserLogoutMetadata(second))
    );
  } catch {
    return false;
  }
}
