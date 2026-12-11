// @vitest-environment node
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanBundle } from '../../scripts/check-bundle';

describe('D10 production frontend bundle without secrets', () => {
  it.skipIf(!existsSync('dist'))('built dist/ contains no server SDKs, provider endpoints or keys', () => {
    expect(scanBundle('dist')).toEqual([]);
  });

  it('the scanner detects a leaked key or SDK', () => {
    const d = mkdtempSync(path.join(tmpdir(), 'bundle-'));
    mkdirSync(path.join(d, 'assets'));
    writeFileSync(path.join(d, 'assets', 'a.js'), 'const k="sk-ant-abcdefghijklmnopqrstuvwxyz123"; fetch("https://api.anthropic.com/v1/messages")');
    expect(scanBundle(d).length).toBeGreaterThanOrEqual(2);
  });
});
