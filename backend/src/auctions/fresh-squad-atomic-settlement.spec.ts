import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('./auctions.service.ts', import.meta.url),
  'utf8',
);

const start = source.indexOf(
  'private async settleLockedFreshSquadPlayer(',
);

const end = source.indexOf(
  'private async validateAutomaticWinningPurchase(',
  start,
);

const method = source.slice(start, end);

describe('Internal Fresh Squad settlement integration', () => {
  it('defines a private settlement primitive', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });

  it('locks the auction before the player', () => {
    expect(method.indexOf('public."Auction"'))
      .toBeLessThan(method.indexOf('public."AuctionPlayer"'));
  });

  it('restricts the workflow to official Fresh Squad', () => {
    expect(method).toContain("auction.format !== 'FRESH_SQUAD'");
    expect(method).toContain("auction.mode !== 'EXISTING_LEAGUE'");
  });

  it('rejects paused and final review states', () => {
    expect(method).toContain("auction.status !== 'ACTIVE'");
    expect(method).toContain("auction.phase !== 'BIDDING'");
    expect(method).toContain('auction.emergencyPausedAt !== null');
    expect(method).toContain('auction.finalReviewStartedAt !== null');
  });

  it('requires an expired live player', () => {
    expect(method).toContain("status: 'LIVE'");
    expect(method).toContain('biddingEndsAt: { lte: new Date() }');
  });

  it('selects the highest valid bid deterministically', () => {
    expect(method).toContain("status: 'VALID'");
    expect(method).toContain("{ amount: 'desc' }");
    expect(method).toContain("{ createdAt: 'asc' }");
    expect(method).toContain("{ id: 'asc' }");
  });

  it('validates UNSOLD before writing the result', () => {
    expect(method.indexOf('validateAutomaticUnsoldSettlement'))
      .toBeLessThan(method.indexOf('const unsoldUpdate'));
  });

  it('validates the winning purchase before purse deduction', () => {
    expect(method.indexOf('validateAutomaticWinningPurchase'))
      .toBeLessThan(method.indexOf('const purseUpdate'));
  });

  it('completes squads before evaluating progression', () => {
    expect(method.indexOf('await completeFreshSquadAtMaximum('))
      .toBeLessThan(method.indexOf('evaluateAutomaticSettlementLifecycle'));
  });

  it('reuses shared automatic squad completion', () => {
    expect(method).toContain(
      'await completeFreshSquadAtMaximum(',
    );
    expect(method).not.toContain(
      'await this.completeAutomaticWinningSquad(',
    );
  });

  it('does not invoke legacy automatic completion', () => {
    expect(method).not.toContain(
      'assertLegacyAutomaticCompletionAllowed',
    );
  });

  it('does not create a nested transaction or emit events', () => {
    expect(method).not.toContain('$transaction');
    expect(method).not.toContain('this.gateway');
    expect(method).not.toContain('this.auctionsGateway');
  });

  it('stops progression on final review', () => {
    expect(method.indexOf('if (!allowNewPlayerActivation)'))
      .toBeLessThan(method.indexOf('const nextPlayer'));
  });

  it('rejects unexpected remaining live players', () => {
    expect(method).toContain('if (liveCount !== 0)');
  });

  it('preserves settlement when the queue is exhausted', () => {
    expect(method).toContain("kind: 'POOL_EXHAUSTED'");
    expect(method).not.toContain("status: 'COMPLETED'");
  });

  it('uses the shared queue progression planner', () => {
    expect(method).toContain(
      'const transition = planFreshSquadQueueProgression(',
    );
  });

  it('requires a pristine queued player', () => {
    expect(method).toContain('Next queued player is not pristine.');
  });

  it('checks set preparation persistence', () => {
    expect(method).toContain("phase: 'SET_PREPARATION'");
    expect(method).toContain('if (updated.count !== 1)');
    expect(method).toContain(
      'setPreparationEndsAt: transition.preparationEndsAt,',
    );
    expect(method).not.toContain(
      'transition.setPreparationEndsAt',
    );
  });

  it('checks next player activation persistence', () => {
    expect(method).toContain('if (activated.count !== 1)');
  });

  it('returns the activated player identifier', () => {
    expect(method).toContain('nextPlayerId: nextPlayer.id');
  });

  it('is invoked only through the internal dispatch', () => {
    expect(
      source.match(/settleLockedFreshSquadPlayer\(/g),
    ).toHaveLength(2);

    expect(
      source.match(/processExpiredFreshSquadBiddingBatch\(/g),
    ).toHaveLength(1);
  });
});
