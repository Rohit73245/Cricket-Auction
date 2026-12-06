import type {
  AuthConfig,
} from '../../config/auth.config.js';

export function isTrustedOrigin(
  origin: unknown,
  config: AuthConfig,
): boolean {
  return (
    typeof origin === 'string'
    && origin === config.frontendOrigin
  );
}
