import {
  createCoordinatedEmailRecoveryTarget,
  type CoordinatedEmailRecoveryTarget,
} from './coordinated-recovery-ownership.policy';

export type EmailRecoveryAction =
  | 'FINALIZE_FAILURE'
  | 'RECOVER_SESSION'
  | 'RECONCILE_SESSION'
  | 'FINALIZE_RECOVERY'
  | 'KEEP_RESTRICTED';

export function selectEmailRecoveryAction(
  target: CoordinatedEmailRecoveryTarget,
  evidence: unknown,
): EmailRecoveryAction {
  try {
    if (
      target.kind !== 'EMAIL_LOGIN' ||
      createCoordinatedEmailRecoveryTarget(
        target.operationId,
        target.contextRevision,
        target.generation,
      ) === null ||
      typeof evidence !== 'object' ||
      evidence === null
    ) {
      return 'KEEP_RESTRICTED';
    }

    const result = evidence as Record<string, unknown>;

    if (
      result['kind'] !== 'OPERATION_STATUS' ||
      result['operationId'] !== target.operationId ||
      typeof result['contextRevision'] !== 'string' ||
      result['contextRevision'].length > 19 ||
      !/^[1-9][0-9]*$(?![\\s\\S])/.test(
        result['contextRevision'],
      )
    ) {
      return 'KEEP_RESTRICTED';
    }

    const original = BigInt(target.contextRevision);
    const current = BigInt(result['contextRevision']);

    if (
      current > 9223372036854775807n ||
      current < original
    ) {
      return 'KEEP_RESTRICTED';
    }

    switch (result['outcome']) {
      case 'PENDING':
      case 'FAILED':
        return current === original
          ? 'FINALIZE_FAILURE'
          : 'KEEP_RESTRICTED';

      case 'SESSION_COMMITTED':
        return current === original + 1n
          ? 'RECOVER_SESSION'
          : 'KEEP_RESTRICTED';

      case 'ACKNOWLEDGED':
        return current === original + 1n
          ? 'RECONCILE_SESSION'
          : 'KEEP_RESTRICTED';

      case 'RECOVERED':
        return current === original + 2n
          ? 'FINALIZE_RECOVERY'
          : 'KEEP_RESTRICTED';

      default:
        return 'KEEP_RESTRICTED';
    }
  } catch {
    return 'KEEP_RESTRICTED';
  }
}
