import { TestBed } from '@angular/core/testing';
import { BiddingRules } from './bidding-rules';

describe('BiddingRules', () => {
  const config = {
    mode: 'FIXED_EXACT',
    source: 'PLATFORM_STANDARDIZED_IPL',
    tiers: [
      { below: 10000000, increment: 500000 },
      { below: 20000000, increment: 1000000 },
      { below: 100000000, increment: 2000000 },
    ],
    aboveLastTier: {
      mode: 'FIXED',
      increment: 2500000,
    },
  };

  function setup(rules: unknown = config) {
    const fixture = TestBed.createComponent(BiddingRules);
    fixture.componentRef.setInput('config', rules);
    fixture.componentRef.setInput('currency', 'INR');
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [BiddingRules],
    });
  });

  it('displays the first tier correctly', () => {
    expect(setup().componentInstance.tierLabel(0))
      .toBe('Below ₹1 Cr');
  });

  it('displays the second tier correctly', () => {
    expect(setup().componentInstance.tierLabel(1))
      .toBe('₹1 Cr – below ₹2 Cr');
  });

  it('displays the third tier correctly', () => {
    expect(setup().componentInstance.tierLabel(2))
      .toBe('₹2 Cr – below ₹10 Cr');
  });

  it('displays the final tier correctly', () => {
    expect(setup().componentInstance.finalTierLabel())
      .toBe('₹10 Cr and above');
  });

  it('formats increments correctly', () => {
    expect(setup().componentInstance.format(2500000))
      .toBe('₹25 L');
  });

  it('identifies platform-standardized rules', () => {
    expect(setup().nativeElement.textContent)
      .toContain('Platform-standardized IPL');
  });

  it('displays the 30-second timer', () => {
    expect(setup().nativeElement.textContent)
      .toContain('30 seconds');
  });

  it('warns when configuration is missing', () => {
    expect(setup(null).nativeElement.textContent)
      .toContain('Bidding configuration is not available');
  });

  it('supports legacy inclusive ranges', () => {
    const fixture = setup({
      tiers: [
        { upTo: 10000000, increment: 500000 },
        { upTo: 20000000, increment: 1000000 },
      ],
    });

    expect(fixture.componentInstance.tierLabel(1))
      .toBe('Above ₹1 Cr – up to ₹2 Cr');

    expect(fixture.componentInstance.finalTierLabel())
      .toBe('Above ₹2 Cr');
  });

  it('keeps bidding rules collapsed initially', () => {
    expect(setup().nativeElement.querySelector('details').open)
      .toBe(false);
  });
});
