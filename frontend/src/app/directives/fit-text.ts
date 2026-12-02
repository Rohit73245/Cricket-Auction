import {
  Directive,
  ElementRef,
  AfterViewInit,
  OnDestroy,
  inject,
} from '@angular/core';

@Directive({
  selector: '[appFitText]',
  standalone: true,
})
export class FitText implements AfterViewInit, OnDestroy {
  private readonly element = inject(ElementRef<HTMLElement>).nativeElement;
  private resizeObserver?: ResizeObserver;
  private lastWidth = 0;
  private mutationObserver?: MutationObserver;

  ngAfterViewInit(): void {
    this.resizeObserver = new ResizeObserver(() => {
      const width = this.element.clientWidth;

      if (width !== this.lastWidth) {
        this.lastWidth = width;
        this.fit();
      }
    });

    this.resizeObserver.observe(
      this.element.parentElement ?? this.element
    );

    this.mutationObserver = new MutationObserver(() => this.fit());
    this.mutationObserver.observe(this.element, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    this.fit();
  }

  private fit(): void {
    const el = this.element;

    if (!el.clientWidth) return;

    el.style.fontSize = '';
    el.style.whiteSpace = 'nowrap';

    let size = parseFloat(getComputedStyle(el).fontSize);

    while (el.scrollWidth > el.clientWidth && size > 18) {
      size = Math.max(18, size - 1);
      el.style.fontSize = `${size}px`;
    }

    if (el.scrollWidth > el.clientWidth) {
      el.style.whiteSpace = 'normal';
    }
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.mutationObserver?.disconnect();
  }
}
