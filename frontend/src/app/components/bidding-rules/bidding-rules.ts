import { Component, input } from '@angular/core';
import { BidIncrements } from '../../services/auction';
import { formatAuctionPrice } from '../../utils/auction-price';

@Component({
  selector: 'app-bidding-rules',
  templateUrl: './bidding-rules.html',
  styleUrl: './bidding-rules.css',
})
export class BiddingRules {
  config = input<BidIncrements | null | undefined>();
  currency = input<string | null | undefined>();

  tierLabel(index: number): string {
    const tiers = this.config()?.tiers ?? [];
    const tier = tiers[index];
    const previous = tiers[index - 1];

    if (tier.below !== undefined) {
      return previous?.below !== undefined
        ? `${this.format(previous.below)} – below ${this.format(tier.below)}`
        : `Below ${this.format(tier.below)}`;
    }

    if (tier.upTo !== undefined) {
      return previous?.upTo !== undefined
        ? `Above ${this.format(previous.upTo)} – up to ${this.format(tier.upTo)}`
        : `Up to ${this.format(tier.upTo)}`;
    }

    return 'Unspecified range';
  }

  finalTierLabel(): string {
    const tiers = this.config()?.tiers ?? [];
    const last = tiers[tiers.length - 1];

    if (last?.below !== undefined) {
      return `${this.format(last.below)} and above`;
    }

    if (last?.upTo !== undefined) {
      return `Above ${this.format(last.upTo)}`;
    }

    return 'All bid amounts';
  }

  format(amount: number): string {
    return formatAuctionPrice(amount, this.currency());
  }
}
