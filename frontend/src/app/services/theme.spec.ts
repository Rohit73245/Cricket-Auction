import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme';

describe('ThemeService', () => {
  const key = 'cricket-auction-theme';

  beforeEach(() => {
    localStorage.removeItem(key);
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    localStorage.removeItem(key);
    document.documentElement.removeAttribute('data-theme');
  });

  it('should initialize a valid theme', () => {
    const service = TestBed.inject(ThemeService);
    expect(['light', 'dark']).toContain(service.theme());
  });

  it('should restore saved dark theme', () => {
    localStorage.setItem(key, 'dark');
    const service = TestBed.inject(ThemeService);
    expect(service.theme()).toBe('dark');
  });

  it('should restore saved light theme', () => {
    localStorage.setItem(key, 'light');
    const service = TestBed.inject(ThemeService);
    expect(service.theme()).toBe('light');
  });

  it('should apply dark theme to document', () => {
    const service = TestBed.inject(ThemeService);
    service.setTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('should persist selected theme', () => {
    const service = TestBed.inject(ThemeService);
    service.setTheme('dark');
    expect(localStorage.getItem(key)).toBe('dark');
  });

  it('should toggle between both themes', () => {
    const service = TestBed.inject(ThemeService);
    service.setTheme('light');
    service.toggleTheme();
    expect(service.theme()).toBe('dark');
    service.toggleTheme();
    expect(service.theme()).toBe('light');
  });
});
