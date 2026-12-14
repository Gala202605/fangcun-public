import test from 'node:test';
import assert from 'node:assert/strict';
import { requestLocale, siteMarket, siteOrigin, siteIndexable } from '../lib/site-config.ts';

test('market does not force UI language or override explicit saved choice', () => {
  assert.equal(siteMarket({ VERCEL: '1' }), 'global');
  assert.equal(siteMarket({ VERCEL: '1', DEPLOYMENT_MARKET: 'domestic' }), 'domestic');
  assert.equal(requestLocale('/', undefined, 'global'), 'en');
  assert.equal(requestLocale('/', 'zh', 'global'), 'zh');
  assert.equal(requestLocale('/en/studio', 'zh', 'domestic'), 'en');
  assert.equal(requestLocale('/zh', 'en', 'global'), 'zh');
});

test('Vercel metadata cannot publish a localhost or credential-bearing origin', () => {
  const preview = { VERCEL: '1', VERCEL_URL: 'fangcun-preview.vercel.app', VERCEL_ENV: 'preview' };
  assert.equal(siteOrigin({ ...preview, NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' }), 'https://fangcun-preview.vercel.app');
  assert.equal(siteOrigin({ ...preview, NEXT_PUBLIC_SITE_URL: 'https://user:secret@example.test/' }), 'https://fangcun-preview.vercel.app');
  assert.equal(siteOrigin({ ...preview, NEXT_PUBLIC_SITE_URL: 'https://fangcun.example.test/path' }), 'https://fangcun.example.test');
  assert.equal(siteIndexable({ VERCEL_ENV: 'preview', SITE_INDEXING_ENABLED: 'true' }), false);
  assert.equal(siteIndexable({ VERCEL_ENV: 'production', SITE_INDEXING_ENABLED: 'true' }), true);
  assert.equal(siteIndexable({}), false);
});
