import type {
  NextFunction,
  Request,
  Response,
} from 'express';

/**
 * Authentication responses must not be stored,
 * including errors generated before controller execution.
 */
export function authNoStoreMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  const path = request.path.toLowerCase();

  if (
    path === '/api/v1/auth'
    || path.startsWith('/api/v1/auth/')
  ) {
    response.setHeader('Cache-Control', 'no-store');
  }

  next();
}
