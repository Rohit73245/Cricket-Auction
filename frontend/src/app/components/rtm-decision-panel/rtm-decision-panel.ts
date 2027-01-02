import { Component, Input, OnChanges, OnDestroy, Output, EventEmitter, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ActiveRtmDecisionView, RtmDecisionCommandPayload } from '../../services/custom-retention-rtm-api';

const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

const IST_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
  timeStyle: 'medium',
  hour12: false,
});

/**
 * Shared live Right-to-Match (RTM) decision panel for both Custom Retention modes.
 *
 * Displays all three approved 15-second decision windows, IST deadline display,
 * pause state with frozen remaining time, exact decimal final-price input, and
 * settlement outcomes. Contains zero automated bidding or recommendations.
 */
@Component({
  selector: 'app-rtm-decision-panel',
  imports: [FormsModule],
  templateUrl: './rtm-decision-panel.html',
})
export class RtmDecisionPanel implements OnChanges, OnDestroy {
  @Input({ required: true }) decision: ActiveRtmDecisionView | null = null;
  @Input() currency = 'INR';
  @Input() busy = false;
  @Input() error = '';
  @Input() canHostControl = false;

  @Output() readonly command = new EventEmitter<RtmDecisionCommandPayload>();
  @Output() readonly pauseRequested = new EventEmitter<void>();
  @Output() readonly resumeRequested = new EventEmitter<void>();

  readonly finalPriceInput = signal('');
  readonly remainingSeconds = signal(0);
  private tickHandle: ReturnType<typeof setInterval> | null = null;

  readonly phaseLabel = computed(() => {
    switch (this.decision?.phase) {
      case 'FORMER_TEAM_EXERCISE':
        return 'Window 1 of 3 — Former team exercise or decline';
      case 'HIGHEST_BIDDER_FINAL_PRICE':
        return 'Window 2 of 3 — Highest bidder final price';
      case 'FORMER_TEAM_MATCH':
        return 'Window 3 of 3 — Former team match or decline';
      case 'RESOLVED':
        return 'RTM resolved';
      default:
        return '';
    }
  });

  readonly deadlineIst = computed(() => {
    const utc = this.decision?.deadlineAtUtc;
    if (!utc) return 'N/A';
    const parsed = new Date(utc);
    return Number.isFinite(parsed.getTime()) ? `${IST_FORMATTER.format(parsed)} IST` : 'N/A';
  });

  readonly finalPriceValid = computed(() => {
    const d = this.decision;
    if (!d) return false;
    const raw = this.finalPriceInput().trim();
    if (!DECIMAL_PATTERN.test(raw)) return false;
    const entered = BigInt(raw.replace('.', ''));
    const current = BigInt(d.currentPrice.replace('.', ''));
    return entered >= current;
  });

  ngOnChanges(): void {
    this.stopTimer();
    const d = this.decision;
    if (!d) {
      this.remainingSeconds.set(0);
      return;
    }

    if (this.finalPriceInput().trim() === '' && d.currentPrice) {
      this.finalPriceInput.set(d.currentPrice);
    }

    this.updateCountdown();
    if (!d.paused && d.phase !== 'RESOLVED' && d.deadlineAtMs !== null) {
      this.tickHandle = setInterval(() => this.updateCountdown(), 250);
    }
  }

  ngOnDestroy(): void {
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.tickHandle !== null) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private updateCountdown(): void {
    const d = this.decision;
    if (!d || d.phase === 'RESOLVED') {
      this.remainingSeconds.set(0);
      return;
    }
    if (d.paused || d.deadlineAtMs === null) {
      this.remainingSeconds.set(Math.ceil(Math.max(0, d.remainingMs) / 1000));
      return;
    }
    const leftMs = Math.max(0, d.deadlineAtMs - Date.now());
    this.remainingSeconds.set(Math.ceil(leftMs / 1000));
  }

  exercise(): void {
    const d = this.decision;
    if (!d || this.busy || !d.canActAsFormerTeam || d.phase !== 'FORMER_TEAM_EXERCISE') return;
    this.command.emit({
      auctionPlayerId: d.auctionPlayerId,
      kind: 'EXERCISE',
      actorTeamId: d.formerTeamId,
      expectedRevision: d.revision,
    });
  }

  decline(): void {
    const d = this.decision;
    if (!d || this.busy || !d.canActAsFormerTeam) return;
    if (d.phase !== 'FORMER_TEAM_EXERCISE' && d.phase !== 'FORMER_TEAM_MATCH') return;
    this.command.emit({
      auctionPlayerId: d.auctionPlayerId,
      kind: 'DECLINE',
      actorTeamId: d.formerTeamId,
      expectedRevision: d.revision,
    });
  }

  submitFinalPrice(keepCurrent = false): void {
    const d = this.decision;
    if (!d || this.busy || !d.canActAsHighestBidder || d.phase !== 'HIGHEST_BIDDER_FINAL_PRICE') return;
    const finalPrice = keepCurrent ? d.currentPrice : this.finalPriceInput().trim();
    if (!DECIMAL_PATTERN.test(finalPrice)) return;
    this.command.emit({
      auctionPlayerId: d.auctionPlayerId,
      kind: 'RAISE_PRICE',
      actorTeamId: d.highestBidderTeamId,
      expectedRevision: d.revision,
      finalPrice,
    });
  }

  match(): void {
    const d = this.decision;
    if (!d || this.busy || !d.canActAsFormerTeam || d.phase !== 'FORMER_TEAM_MATCH') return;
    this.command.emit({
      auctionPlayerId: d.auctionPlayerId,
      kind: 'MATCH',
      actorTeamId: d.formerTeamId,
      expectedRevision: d.revision,
    });
  }
}
