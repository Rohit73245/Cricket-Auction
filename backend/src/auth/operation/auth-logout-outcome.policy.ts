const MAX_REVISION = 9223372036854775807n;

export function hasLogoutOutcomeRevision(
  kind: unknown,
  status: unknown,
  originalRevision: unknown,
  currentRevision: unknown,
): boolean {
  if (
    kind !== 'SESSION_LOGOUT' ||
    typeof originalRevision !== 'bigint' ||
    typeof currentRevision !== 'bigint' ||
    originalRevision < 0n ||
    originalRevision > MAX_REVISION ||
    currentRevision < 0n ||
    currentRevision > MAX_REVISION
  ) {
    return false;
  }

  switch (status) {
    case 'PENDING':
      return currentRevision === originalRevision;

    case 'LOGOUT_COMMITTED':
      return (
        originalRevision < MAX_REVISION &&
        currentRevision === originalRevision + 1n
      );

    default:
      return false;
  }
}
