import { parseCoordinatedRevocationReconciliationResponse } from '../models/auth-response.validation';

import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

const MAX_REVISION = 9223372036854775807n;

/**
 * Pure transition for an authoritative, already-revoked
 * session. The caller must independently bind the server
 * response to an exact signed session identity and retain
 * the existing exclusive browser coordination lock.
 */
export function assertRevocationReconciliationEligible(
  value: BrowserCoordinationMetadata,
  now: number,
): BrowserCoordinationMetadata {
  const original = parseBrowserCoordinationMetadata(value);
  const revision = BigInt(original.context.revision);

  if (
    original.operation !== null ||
    original.preparation != null ||
    original.refresh === null ||
    revision < 1n ||
    revision >= MAX_REVISION ||
    !Number.isFinite(now) ||
    now >= Date.parse(original.context.expiresAt)
  ) {
    throw new Error('Revocation reconciliation is unavailable.');
  }

  return original;
}

/**
 * The verified backend must release authority by advancing
 * the exact original revision once.
 *
 * A response at the same revision, a larger advance or
 * an unrelated snapshot cannot remove refresh metadata.
 */
export function acceptReconciledRevocationMetadata(
  value: BrowserCoordinationMetadata,
  rawResponse: unknown,
): BrowserCoordinationMetadata {
  const original = parseBrowserCoordinationMetadata(value);

  const response = parseCoordinatedRevocationReconciliationResponse(rawResponse);

  const originalRevision = BigInt(original.context.revision);

  if (
    original.operation !== null ||
    original.preparation != null ||
    original.refresh === null ||
    originalRevision < 1n ||
    originalRevision >= MAX_REVISION ||
    response.contextRevision !== (originalRevision + 1n).toString()
  ) {
    throw new Error('Invalid revocation reconciliation outcome.');
  }

  return parseBrowserCoordinationMetadata({
    version: 2,
    context: {
      ...original.context,
      revision: response.contextRevision,
    },
    operation: null,
    preparation: null,
    refresh: null,
  });
}
