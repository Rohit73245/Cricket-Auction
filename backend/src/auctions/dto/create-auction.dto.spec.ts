import { describe, it, expect } from 'vitest';
import { ValidationPipe, BadRequestException } from '@nestjs/common';
import { CreateAuctionDto } from './create-auction.dto.js';

describe('Auction name validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  function validate(name: unknown) {
    return pipe.transform(
      {
        name,
        mode: 'EXISTING_LEAGUE',
        visibility: 'PRIVATE',
        leagueId: 'IPL',
        season: '2026',
      },
      {
        type: 'body',
        metatype: CreateAuctionDto,
      },
    );
  }

  it.each([
    '',
    '   ',
    'A',
    'MI',
    'A'.repeat(41),
    'A'.repeat(100),
    123,
    undefined,
  ])('rejects invalid name: %s', async (name) => {
    await expect(validate(name))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts a 3-character name', async () => {
    expect((await validate('IPL')).name).toBe('IPL');
  });

  it('accepts a 40-character name', async () => {
    const name = 'A'.repeat(40);
    expect((await validate(name)).name).toBe(name);
  });

  it('trims leading and trailing spaces', async () => {
    expect((await validate('  IPL 2026  ')).name)
      .toBe('IPL 2026');
  });

  it('accepts a name containing an emoji', async () => {
    expect((await validate('IPL 🏏')).name).toBe('IPL 🏏');
  });

  it('accepts 20 cricket emojis', async () => {
    const name = '🏏'.repeat(20);
    expect((await validate(name)).name).toBe(name);
  });

  it('rejects 21 cricket emojis', async () => {
    await expect(validate('🏏'.repeat(21)))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts Marathi auction names', async () => {
    const name = 'महाराष्ट्र प्रीमियर लीग';
    expect((await validate(name)).name).toBe(name);
  });

  it('rejects a single cricket emoji', async () => {
    await expect(validate('🏏'))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});
