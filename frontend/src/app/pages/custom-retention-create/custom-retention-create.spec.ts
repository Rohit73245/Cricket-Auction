import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomRetentionApiService } from '../../services/custom-retention-api';
import {
  CustomRetentionCreate,
  parsePreviousSquadCsv,
} from './custom-retention-create';

describe('CustomRetentionCreate', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const api = { createDraft: vi.fn() };
  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetAllMocks();
    api.createDraft.mockReturnValue(
      of({
        auctionId: id,
        revision: 1,
        contentDigest: 'a'.repeat(64),
        payload: {
          auctionId: id,
          mode: 'CUSTOM',
          format: 'CUSTOM_RETENTION',
          currency: 'INR',
          teamPurse: '100000000.00',
          teams: [],
          previousPlayers: [],
        },
      }),
    );

    await TestBed.configureTestingModule({
      imports: [CustomRetentionCreate],
      providers: [
        provideRouter([]),
        { provide: CustomRetentionApiService, useValue: api },
      ],
    }).compileComponents();

    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  });

  it('parses valid previous-squad CSV and rejects invalid decimal price', () => {
    const rows = parsePreviousSquadCsv(
      'name,role,nationality,basePrice,previousTeam\nAlice,BATTER,India,500000.00,TMA',
    );
    expect(rows).toEqual([
      { name: 'Alice', role: 'BATTER', nationality: 'India', basePrice: '500000.00', previousTeam: 'TMA' },
    ]);

    expect(() =>
      parsePreviousSquadCsv('name,role,basePrice,previousTeam\nBob,BOWLER,500,TMA'),
    ).toThrow(/Invalid CSV row 2/);
  });

  it('creates draft via authenticated API and navigates to custom retention setup', () => {
    const fixture = TestBed.createComponent(CustomRetentionCreate);
    const component = fixture.componentInstance;
    component.name.set('Weekend Custom Retention');
    component.newPlayerName.set('Player One');
    component.newPlayerBasePrice.set('1000000.00');
    component.newPlayerTeam.set('TMA');
    component.addPlayer();

    component.createDraft();

    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/auctions', id, 'custom-retention']);
  });

  it('handles creation errors cleanly without navigating', () => {
    api.createDraft.mockReturnValue(throwError(() => ({ status: 403 })));
    const fixture = TestBed.createComponent(CustomRetentionCreate);
    const component = fixture.componentInstance;
    component.name.set('Weekend Custom Retention');
    component.newPlayerName.set('Player One');
    component.addPlayer();

    component.createDraft();

    expect(navigate).not.toHaveBeenCalled();
    expect(component.submitting()).toBe(false);
    expect(component.error()).toContain('Unable to create');
  });
});
