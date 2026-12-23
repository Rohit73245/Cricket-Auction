import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { AuthHttpModule } from './auth/http/auth-http.module.js';
import { CoordinatedHttpModule } from './auth/http/coordinated-http.module.js';

describe('Application authentication HTTP activation', () => {
  it('registers the existing authentication HTTP module', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AppModule,
    ) as unknown[];

    expect(imports.filter((entry) => entry === AuthHttpModule)).toHaveLength(1);
  });

  it('registers the coordinated authentication HTTP module exactly once', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AppModule,
    ) as unknown[];

    expect(
      imports.filter((entry) => entry === CoordinatedHttpModule),
    ).toHaveLength(1);
  });
});
