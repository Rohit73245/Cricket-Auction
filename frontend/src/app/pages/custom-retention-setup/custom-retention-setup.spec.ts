import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomRetentionSetup } from './custom-retention-setup';
import { CustomRetentionApiService } from '../../services/custom-retention-api';

describe('CustomRetentionSetup', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const digest = 'c'.repeat(64);
  const api = {
    readDraft: vi.fn(),
    readRetentionConfiguration: vi.fn(),
    saveRetentionConfiguration: vi.fn(),
    createInvitation: vi.fn(),
    acceptInvitation: vi.fn(),
    revokeInvitation: vi.fn(),
    readTeamDecision: vi.fn(),
    submitTeamDecision: vi.fn(),
    finalizeDraft: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    api.readDraft.mockReturnValue(
      of({
        auctionId: id,
        revision: 1,
        contentDigest: digest,
        payload: {
          auctionId: id,
          mode: 'CUSTOM',
          format: 'CUSTOM_RETENTION',
          currency: 'INR',
          teamPurse: '100000000.00',
          teams: [
            { teamCode: 'A', teamName: 'Alpha', logoUrl: null, teamPurse: '100000000.00' },
            { teamCode: 'B', teamName: 'Beta', logoUrl: null, teamPurse: '100000000.00' },
          ],
          previousPlayers: [],
        },
      }),
    );
    api.readRetentionConfiguration.mockReturnValue(
      of({
        auctionId: id,
        draftRevision: 1,
        draftDigest: digest,
        settings: null,
        teams: [
          { teamCode: 'A', ownerUserId: null, finalized: false },
          { teamCode: 'B', ownerUserId: null, finalized: false },
        ],
      }),
    );
    api.saveRetentionConfiguration.mockReturnValue(of({}));

    await TestBed.configureTestingModule({
      imports: [CustomRetentionSetup],
      providers: [
        provideRouter([]),
        { provide: CustomRetentionApiService, useValue: api },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({ id })).asObservable(),
            snapshot: { paramMap: { get: () => id } },
          },
        },
      ],
    }).compileComponents();
  });

  it('shows no overseas restriction and saves TIERED host bid increments', () => {
    const fixture = TestBed.createComponent(CustomRetentionSetup);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Overseas limit');
    expect(text).toContain('None');

    const comp = fixture.componentInstance;
    comp.minimumSquadSize.set(12);
    comp.maximumSquadSize.set(22);
    comp.incrementMode.set('TIERED');
    comp.bidTiers.set([
      { below: '10000000.00', increment: '500000.00' },
      { below: '50000000.00', increment: '2000000.00' },
    ]);
    comp.aboveLastTierIncrement.set('5000000.00');
    comp.saveRetentionConfiguration();

    expect(api.saveRetentionConfiguration).toHaveBeenCalledWith(id, {
      draftRevision: 1,
      draftDigest: digest,
      settings: {
        minimumSquadSize: 12,
        maximumSquadSize: 22,
        maximumRetentionSlots: 6,
        minimumRetentionPrice: '1000000.00',
        rtmEnabled: true,
        queueMode: 'SET_WISE',
        removedTeamCodes: [],
        bidIncrements: {
          mode: 'TIERED',
          tiers: [
            { below: '10000000.00', increment: '500000.00' },
            { below: '50000000.00', increment: '2000000.00' },
          ],
          aboveLastTier: {
            mode: 'FIXED',
            increment: '5000000.00',
          },
        },
      },
    });
  });

  it('saves FIXED bid increments and disables live activation controls', () => {
    const fixture = TestBed.createComponent(CustomRetentionSetup);
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    comp.incrementMode.set('FIXED');
    comp.fixedIncrement.set('750000.00');
    comp.saveRetentionConfiguration();

    expect(api.saveRetentionConfiguration).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        settings: expect.objectContaining({
          bidIncrements: { mode: 'FIXED', increment: '750000.00' },
        }),
      }),
    );
    expect(comp.canFinalize()).toBe(false);
  });
});
