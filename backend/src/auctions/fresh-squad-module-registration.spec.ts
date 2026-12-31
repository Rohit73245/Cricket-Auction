import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AuctionsModule } from './auctions.module.js';
import { AuctionsController } from './auctions.controller.js';
import { FreshSquadController } from './fresh-squad.controller.js';

describe('Fresh Squad module registration', () => {
  const controllers = (): unknown[] =>
    Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      AuctionsModule,
    ) ?? [];

  it('registers the authenticated Fresh Squad controller', () => {
    expect(controllers()).toContain(FreshSquadController);
  });

  it('preserves the existing legacy auction controller', () => {
    expect(controllers()).toContain(AuctionsController);
  });

  it('registers the Fresh Squad controller exactly once', () => {
    expect(
      controllers().filter(
        controller => controller === FreshSquadController,
      ),
    ).toHaveLength(1);
  });
});
