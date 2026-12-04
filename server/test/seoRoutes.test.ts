import { describe, expect, it } from 'vitest';
import app from '../src/index';

const MOCK_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>TwinFlow | Market Signal Intelligence</title>
    <link rel="canonical" href="https://twinflow.co/" />
    <meta property="og:url" content="https://twinflow.co/" />
  </head>
  <body><div id="root"></div></body>
</html>`;

function createMockAssets(overrides: Record<string, Response> = {}) {
  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (overrides[url.pathname]) {
        return overrides[url.pathname].clone();
      }
      if (url.pathname === '/index.html' || url.pathname === '/') {
        return new Response(MOCK_INDEX_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('', { status: 404 });
    },
  };
}

describe('SEO routing, canonicals, and www redirect', () => {
  it('redirects www.twinflow.co to apex twinflow.co with 301', async () => {
    const res = await app.fetch(
      new Request('https://www.twinflow.co/privacy?ref=nav'),
      { ASSETS: createMockAssets() } as never
    );
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://twinflow.co/privacy?ref=nav');
  });

  it('serves /privacy with 200 and self-referencing canonical', async () => {
    const res = await app.fetch(
      new Request('https://twinflow.co/privacy'),
      { ASSETS: createMockAssets() } as never
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Privacy Policy | TwinFlow</title>');
    expect(html).toContain('<link rel="canonical" href="https://twinflow.co/privacy" />');
    expect(html).toContain('<meta property="og:url" content="https://twinflow.co/privacy" />');
  });

  it('serves /terms with 200 and self-referencing canonical', async () => {
    const res = await app.fetch(
      new Request('https://twinflow.co/terms'),
      { ASSETS: createMockAssets() } as never
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Terms of Use | TwinFlow</title>');
    expect(html).toContain('<link rel="canonical" href="https://twinflow.co/terms" />');
    expect(html).toContain('<meta property="og:url" content="https://twinflow.co/terms" />');
  });

  it('keeps 404 for missing static asset files and unknown /api routes', async () => {
    const assetRes = await app.fetch(
      new Request('https://twinflow.co/missing-asset.js'),
      { ASSETS: createMockAssets() } as never
    );
    expect(assetRes.status).toBe(404);

    const apiRes = await app.fetch(
      new Request('https://twinflow.co/api/nonexistent'),
      { ASSETS: createMockAssets() } as never
    );
    expect(apiRes.status).toBe(404);
  });
});
