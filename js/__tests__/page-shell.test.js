import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const css = readFileSync('css/styles.css', 'utf8');

describe('page shell', () => {
  it('links an icon that exists, so browsers do not ask for a missing favicon.ico', () => {
    const href = html.match(/<link rel="icon"[^>]*href="([^"]+)"/)?.[1];
    expect(href).toBeTruthy();
    expect(existsSync(`public${href}`)).toBe(true);
  });

  it('highlights the active track button for every track, not only Spa', () => {
    expect(css).toMatch(/\.track-btn\.active\s*[,{]/);
  });
});
