import { describe, expect, it } from 'vitest';
import { resolvePagesBasePath } from './pages-base';

describe('resolvePagesBasePath', () => {
  it('uses the root path outside GitHub Actions', () => {
    expect(resolvePagesBasePath(false, undefined)).toBe('/');
  });

  it('uses the repository path in GitHub Actions', () => {
    expect(resolvePagesBasePath(true, 'IgorAlanAlbuquerque/Ops-Pilot-Agent-API')).toBe(
      '/Ops-Pilot-Agent-API/',
    );
  });

  it('fails explicitly when the Actions repository context is invalid', () => {
    expect(() => resolvePagesBasePath(true, undefined)).toThrow('GITHUB_REPOSITORY');
    expect(() => resolvePagesBasePath(true, 'owner/')).toThrow('GITHUB_REPOSITORY');
  });
});
