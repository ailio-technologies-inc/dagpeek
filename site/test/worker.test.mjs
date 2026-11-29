// src/index.js with a stub assets binding, and the pages it serves under the CSP in public/_headers.
// Run with `pnpm test:site` (node --test, no dependencies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import worker from '../src/index.js';

const PUBLIC = new URL('../public/', import.meta.url);
const NOT_FOUND = readFileSync(new URL('404.html', PUBLIC), 'utf8');

// Like the assets binding with not_found_handling "404-page": /404 is an ordinary page (200),
// /404.html redirects to it, and an unknown path gets the same page with 404.
const ASSETS = {
  requests: [],
  async fetch(request) {
    this.requests.push(request);
    const { pathname } = new URL(request.url);
    if (pathname === '/404.html') return new Response(null, { status: 307, headers: { location: '/404' } });
    if (pathname === '/404' && request.headers.has('if-none-match')) return new Response(null, { status: 304 });
    const status = pathname === '/404' ? 200 : 404;
    return new Response(NOT_FOUND, { status, headers: { 'content-type': 'text/html; charset=utf-8', etag: '"a"' } });
  },
};

const at = (host, path, init = {}) => worker.fetch(new Request(`https://${host}${path}`, init), { ASSETS });
const get = (path, headers = {}) => at('dagpeek.ailio.dev', path, { headers });

test('dagpeek.com and www send pages to dagpeek.ailio.dev with a 301, keeping the path and query', async () => {
  for (const host of ['dagpeek.com', 'www.dagpeek.com']) {
    for (const method of ['GET', 'HEAD']) {
      for (const path of ['/', '/terms', '/privacy?utm_source=x&bot=1', '/og.png', '/sitemap.xml', '/no-such-page']) {
        const response = await at(host, path, { method });
        assert.equal(response.status, 301, `${method} ${host}${path}`);
        assert.equal(response.headers.get('location'), `https://dagpeek.ailio.dev${path}`);
      }
    }
  }
});

test('machine paths keep answering on dagpeek.com, and www still sends them to dagpeek.com', async () => {
  for (const path of ['/data/consent', '/robots.txt', '/.well-known/security.txt']) {
    assert.notEqual((await at('dagpeek.com', path)).status, 301, path);
    const www = await at('www.dagpeek.com', path);
    assert.equal(www.status, 301);
    assert.equal(www.headers.get('location'), `https://dagpeek.com${path}`);
  }
  const consent = await at('dagpeek.com', '/data/consent');
  assert.equal(consent.status, 200);
  assert.equal((await consent.json()).consent, 'pending');
  const post = await at('dagpeek.com', '/data/consent', { method: 'POST', body: '{"choice":"denied"}' });
  assert.equal(post.status, 200);
  assert.match(post.headers.get('set-cookie'), /dagpeek_consent=denied/);
});

test('dagpeek.ailio.dev serves the pages itself', async () => {
  const before = ASSETS.requests.length;
  const terms = await get('/terms');
  assert.equal(terms.status, 404); // the stub knows only the not-found page; what matters is no redirect
  assert.equal(ASSETS.requests.length, before + 1);
  assert.equal(new URL(ASSETS.requests.at(-1).url).pathname, '/terms');
});

test('the pages, sitemap and robots.txt name dagpeek.ailio.dev, never dagpeek.com', () => {
  for (const name of ['index.html', 'terms.html', 'privacy.html', 'sitemap.xml', 'robots.txt', 'llms.txt']) {
    const text = readFileSync(new URL(name, PUBLIC), 'utf8');
    assert.doesNotMatch(text, /(?<!@)\bdagpeek\.com\b/, name);
  }
  assert.match(readFileSync(new URL('robots.txt', PUBLIC), 'utf8'), /^Sitemap: https:\/\/dagpeek\.ailio\.dev\/sitemap\.xml$/m);
});

test('/404 by name answers 404 with the not-found page, like an unknown path', async () => {
  const named = await get('/404');
  assert.equal(named.status, 404);
  assert.equal(named.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await named.text(), NOT_FOUND);
  assert.equal((await get('/no-such-page')).status, 404);
});

test('/404 never answers 304, and /404.html still redirects to it', async () => {
  assert.equal((await get('/404', { 'if-none-match': '"a"' })).status, 404);
  assert.equal(ASSETS.requests.at(-1).headers.has('if-none-match'), false);
  const html = await get('/404.html');
  assert.equal(html.status, 307);
  assert.equal(html.headers.get('location'), '/404');
});

test('no page has an inline style, which the CSP (style-src \'self\') refuses', () => {
  assert.match(readFileSync(new URL('_headers', PUBLIC), 'utf8'), /style-src 'self';/);
  for (const name of readdirSync(PUBLIC).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(new URL(name, PUBLIC), 'utf8');
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${name} has a style attribute`);
    assert.doesNotMatch(html, /<style[\s>]/i, `${name} has a <style> element`);
  }
});

test('the not-found page\'s classes are in site.css', () => {
  const css = readFileSync(new URL('site.css', PUBLIC), 'utf8');
  assert.match(NOT_FOUND, /<main class="not-found">/);
  assert.match(css, /\.not-found h1 \{[^}]*font-size: 44px/);
  assert.match(css, /\.not-found p \{[^}]*margin-top: 12px/);
});

test('the consent answer tells our own automated browsers no analytics, and a reader yes', async () => {
  const reader = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  assert.equal((await (await get('/data/consent', { 'user-agent': reader })).json()).analytics, true);
  assert.equal((await (await get('/data/consent', { 'user-agent': 'Mozilla/5.0 HeadlessChrome/142.0' })).json()).analytics, false);
  assert.equal((await (await get('/data/consent', { 'user-agent': `${reader} AilioE2E/1` })).json()).analytics, false);
});
