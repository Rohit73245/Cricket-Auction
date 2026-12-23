import { describe, expect, it } from 'vitest';
import { Prisma } from '../../../generated/prisma/client.js';
import { isRetentionTransientConflict } from './auth-operation-retention.service.js';

function knownError(
  code: string,
  meta?: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Synthetic database error', {
    code,
    clientVersion: 'test',
    meta,
  });
}

describe('retention transient database conflicts', () => {
  it('recognises Prisma P2034', () => {
    expect(isRetentionTransientConflict(knownError('P2034'))).toBe(true);
  });

  it.each(['55P03', '40001'])('recognises direct SQLSTATE %s', (code) => {
    expect(isRetentionTransientConflict(knownError('P2010', { code }))).toBe(
      true,
    );
  });

  it.each(['55P03', '40001'])(
    'recognises adapter SQLSTATE %s',
    (originalCode) => {
      expect(
        isRetentionTransientConflict(
          knownError('P2010', {
            driverAdapterError: {
              cause: { originalCode },
            },
          }),
        ),
      ).toBe(true);
    },
  );

  it.each([
    '23503',
    '22012',
    '23505',
    '42601',
    '42501',
    '08006',
    '40P01',
    'UNKNOWN',
  ])('does not suppress SQLSTATE %s', (code) => {
    expect(isRetentionTransientConflict(knownError('P2010', { code }))).toBe(
      false,
    );

    expect(
      isRetentionTransientConflict(
        knownError('P2010', {
          driverAdapterError: {
            cause: { originalCode: code },
          },
        }),
      ),
    ).toBe(false);
  });

  it('rejects conflicting error metadata', () => {
    expect(
      isRetentionTransientConflict(
        knownError('P2010', {
          code: '55P03',
          driverAdapterError: {
            cause: { originalCode: '23503' },
          },
        }),
      ),
    ).toBe(false);
  });

  it.each(['P2003', 'P2002', 'P2028', 'P1001'])(
    'does not suppress unrelated Prisma error %s',
    (code) => {
      expect(
        isRetentionTransientConflict(knownError(code, { code: '55P03' })),
      ).toBe(false);
    },
  );

  it('does not classify errors using message text', () => {
    expect(isRetentionTransientConflict(new Error('55P03 40001 P2034'))).toBe(
      false,
    );
  });

  it('rejects untrusted error-shaped objects', () => {
    expect(
      isRetentionTransientConflict({
        code: 'P2034',
      }),
    ).toBe(false);
  });

  it('rejects missing error metadata', () => {
    expect(isRetentionTransientConflict(knownError('P2010'))).toBe(false);
  });
});
