import {
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthUsernameAvailabilityController,
} from './auth-username-availability.controller.js';

import type {
  UsernameAvailabilityService,
} from '../account/username-availability.service.js';

describe('AuthUsernameAvailabilityController', () => {
  const check = vi.fn();

  let controller: AuthUsernameAvailabilityController;

  beforeEach(() => {
    check.mockReset();

    controller = new AuthUsernameAvailabilityController(
      { check } as unknown as UsernameAvailabilityService,
    );
  });

  it.each([true, false])(
    'returns availability %s only',
    async available => {
      check.mockResolvedValue({
        available,
        id: 'internal-id',
        email: 'private@example.com',
      });

      const result = await controller.check({
        username: 'ValidUser',
      });

      expect(result).toEqual({ available });
      expect(Object.isFrozen(result)).toBe(true);

      expect(check).toHaveBeenCalledExactlyOnceWith(
        'ValidUser',
      );
    },
  );

  it('preserves safe service errors', async () => {
    const error = new ServiceUnavailableException(
      'Authentication temporarily unavailable.',
    );

    check.mockRejectedValue(error);

    await expect(
      controller.check({ username: 'ValidUser' }),
    ).rejects.toBe(error);
  });
});
