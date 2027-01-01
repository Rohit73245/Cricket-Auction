import { describe, expect, it } from 'vitest';
import {
  importPreviousSquadCsv,
  importPreviousSquadEntries,
  importPreviousSquadSheet,
} from './custom-retention-previous-squad-import.js';

const valid = {
  name: 'Synthetic Player',
  role: 'Batter',
  basePrice: '500000',
  previousTeam: 'Team A',
  previousPrice: '1000000.5',
};

const header = [
  'Player Name',
  'Role',
  'Base Price',
  'Previous Team',
  'Previous Price',
];

describe('Previous squad draft import', () => {
  it('normalizes individual entry using exact money', () => {
    expect(importPreviousSquadEntries([valid])).toEqual([
      expect.objectContaining({
        name: 'Synthetic Player',
        role: 'BATTER',
        basePrice: '500000.00',
        previousPrice: '1000000.50',
        nationality: null,
        playerId: null,
      }),
    ]);
  });

  it('preserves optional approved player information', () => {
    const result = importPreviousSquadEntries([{
      ...valid,
      playerId: 'custom-1',
      nationality: 'India',
      age: '25',
      city: 'Pune',
      photoUrl: 'https://example.com/player.jpg',
      battingStyle: 'Right hand',
      bowlingStyle: 'Off break',
      classification: 'uncapped',
    }]);

    expect(result[0]).toMatchObject({
      playerId: 'custom-1',
      age: 25,
      classification: 'UNCAPPED',
      city: 'Pune',
    });
  });

  it('accepts supported spreadsheet numeric cells', () => {
    const result = importPreviousSquadSheet([
      header,
      ['Player A', 'All Rounder', 100, 'Team A', 250.25],
    ]);

    expect(result[0]).toMatchObject({
      role: 'ALL_ROUNDER',
      basePrice: '100.00',
      previousPrice: '250.25',
    });
  });

  it('supports maximum database-compatible exact price', () => {
    const result = importPreviousSquadEntries([{
      ...valid,
      basePrice: '9999999999.99',
    }]);

    expect(result[0].basePrice).toBe('9999999999.99');
  });

  it('accepts a recorded zero historical price', () => {
    expect(importPreviousSquadEntries([{
      ...valid,
      previousPrice: 0,
    }])[0].previousPrice).toBe('0.00');
  });

  it.each([
    '',
    '0',
    '-10',
    '1.001',
    '1e5',
    '10,000',
    '10000000000.00',
    '=SUM(A1:A2)',
    Number.NaN,
    Infinity,
  ])('rejects invalid base price %s', value => {
    expect(() => importPreviousSquadEntries([
      { ...valid, basePrice: value },
    ])).toThrow();
  });

  it.each([
    'name',
    'role',
    'basePrice',
    'previousTeam',
    'previousPrice',
  ])('requires %s', field => {
    expect(() => importPreviousSquadEntries([
      { ...valid, [field]: '' },
    ])).toThrow();
  });

  it('rejects unknown player roles', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, role: 'INVALID' },
    ])).toThrow();
  });

  it('rejects negative previous prices', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, previousPrice: '-1' },
    ])).toThrow();
  });

  it('rejects duplicate supplied player identifiers', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, playerId: 'P1' },
      {
        ...valid,
        playerId: 'P1',
        name: 'Another Player',
        previousTeam: 'Team B',
      },
    ])).toThrow(/duplicate player ID/);
  });

  it('rejects ambiguous duplicate names without identifiers', () => {
    expect(() => importPreviousSquadEntries([
      valid,
      { ...valid, name: 'synthetic player' },
    ])).toThrow(/duplicate player name/);
  });

  it('accepts distinct explicitly identified players with the same name', () => {
    expect(importPreviousSquadEntries([
      { ...valid, playerId: 'P1' },
      { ...valid, playerId: 'P2' },
    ])).toHaveLength(2);
  });

  it('does not modify the original input', () => {
    const original = Object.freeze({ ...valid });
    const result = importPreviousSquadEntries([original]);

    expect(original.basePrice).toBe('500000');
    expect(Object.isFrozen(result[0])).toBe(true);
  });

  it('rejects formula-like spreadsheet cell objects', () => {
    expect(() => importPreviousSquadSheet([
      header,
      ['Player A', 'BATTER', { formula: 'A1' }, 'Team A', 100],
    ])).toThrow();
  });

  it('rejects invalid optional classification', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, classification: 'UNKNOWN' },
    ])).toThrow();
  });

  it('rejects non-HTTP photo URLs', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, photoUrl: 'javascript:alert(1)' },
    ])).toThrow();
  });

  it('rejects fractional ages', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, age: '20.5' },
    ])).toThrow();
  });

  it('rejects unexpected fields', () => {
    expect(() => importPreviousSquadEntries([
      { ...valid, arbitrary: true },
    ])).toThrow();
  });
});

describe('Previous squad CSV and shared sheet parsing', () => {
  const csvHeader = header.join(',');

  it('imports UTF-8 BOM and CRLF CSV', () => {
    const csv = `\uFEFF${csvHeader}\r\nPlayer A,BATTER,50,Team A,100\r\n`;

    expect(importPreviousSquadCsv(csv)[0]).toMatchObject({
      name: 'Player A',
      previousPrice: '100.00',
    });
  });

  it('supports quoted commas and escaped double quotes', () => {
    const csv =
      `${csvHeader}\n"Player ""A""",BOWLER,50,"Team A, Club",100`;

    expect(importPreviousSquadCsv(csv)[0]).toMatchObject({
      name: 'Player "A"',
      previousTeam: 'Team A, Club',
    });
  });

  it('supports quoted multiline fields', () => {
    const csv =
      `${csvHeader},City\nPlayer A,BOWLER,50,Team A,100,"New\nCity"`;

    expect(importPreviousSquadCsv(csv)[0].city).toBe('New\nCity');
  });

  it('ignores empty spreadsheet rows', () => {
    expect(importPreviousSquadSheet([
      header,
      [],
      ['Player A', 'BATTER', 50, 'Team A', 100],
      [],
    ])).toHaveLength(1);
  });

  it('rejects duplicate header aliases', () => {
    expect(() => importPreviousSquadSheet([
      [...header, 'name'],
      ['Player A', 'BATTER', 50, 'Team A', 100, 'Player B'],
    ])).toThrow(/duplicate column/);
  });

  it('rejects unknown headers', () => {
    expect(() => importPreviousSquadSheet([
      [...header, 'unknown'],
      ['Player A', 'BATTER', 50, 'Team A', 100, 'x'],
    ])).toThrow(/unknown header/);
  });

  it('rejects missing mandatory columns', () => {
    expect(() => importPreviousSquadSheet([
      header.slice(0, -1),
      ['Player A', 'BATTER', 50, 'Team A'],
    ])).toThrow(/missing previousPrice/);
  });

  it('rejects unexpected extra cells', () => {
    expect(() => importPreviousSquadSheet([
      header,
      ['Player A', 'BATTER', 50, 'Team A', 100, 'extra'],
    ])).toThrow(/extra columns/);
  });

  it.each([
    '"unclosed',
    'invalid"quote',
    '"closed"x',
  ])('rejects malformed CSV: %s', value => {
    expect(() => importPreviousSquadCsv(
      `${csvHeader}\n${value},BATTER,50,Team A,100`,
    )).toThrow();
  });

  it('rejects an empty previous squad', () => {
    expect(() => importPreviousSquadCsv(csvHeader)).toThrow();
  });

  it('rejects CSV beyond the safe input-size limit', () => {
    expect(() => importPreviousSquadCsv(
      'x'.repeat(5 * 1024 * 1024 + 1),
    )).toThrow();
  });
});
