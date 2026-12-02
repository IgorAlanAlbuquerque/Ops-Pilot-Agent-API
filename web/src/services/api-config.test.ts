import { afterEach, describe, expect, it } from 'vitest';
import { API_CONFIG_KEY, normalizeApiBase, saveApiBase } from './api-config';

afterEach(() => localStorage.clear());

describe('API configuration', () => {
  it('normalizes HTTP origins to the /opspilot/ base', () => {
    expect(normalizeApiBase('http://localhost:3000')).toBe('http://localhost:3000/opspilot/');
  });

  it('rejects credentials and fragments', () => {
    expect(() => normalizeApiBase('https://user:secret@example.com')).toThrow();
    expect(() => normalizeApiBase('https://example.com/#settings')).toThrow();
  });

  it('persists a normalized base', () => {
    expect(saveApiBase('https://example.com')).toBe('https://example.com/opspilot/');
    expect(localStorage.getItem(API_CONFIG_KEY)).toBe('https://example.com/opspilot/');
  });
});
