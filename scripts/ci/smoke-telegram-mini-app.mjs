#!/usr/bin/env node
/* Post-deploy routing smoke test. Uses only the public app ID derived from the
 * CLI token; it never sends the token, initData, a user ID, or an answer.
 * Telegram documents missing/invalid initData as HTTP 401 before endpoint code.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveMiniAppUrl } from './prepare-telegram-deploy.mjs';

const ENDPOINTS = [
  'getProfile', 'getMeta', 'getQuestions', 'getAttempts', 'recordAttempt',
  'getCatalog', 'getQuestionSet', 'getSessions', 'saveSession', 'recordAttempts'
];

export async function verifyTelegramMiniApp(baseUrl, fetchImpl = fetch) {
  const request = (url, options = {}) => fetchImpl(url, {
    ...options,
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  });
  const page = await request(baseUrl);
  const html = await page.text();
  if (!page.ok || !html.includes('id="tg-diagnostics"') || !html.includes('dist/tg-diagnostics.js') ||
    !html.includes('dist/tg-studio.js') || !html.includes('dist/tg-store.js')) {
    throw new Error(`Static Mini App smoke failed at ${baseUrl} (HTTP ${page.status}); the new same-origin bundle is not being served`);
  }
  const marking = await request(new URL('marking-schemes.json', baseUrl));
  if (!marking.ok) throw new Error(`Frontend marking table smoke failed at ${baseUrl} (HTTP ${marking.status})`);

  const verified = [];
  for (const endpoint of ENDPOINTS) {
    const url = new URL(`api/${endpoint}`, baseUrl);
    const response = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    // Do not read or print the response body. A 401 proves the request reached
    // Telegram's initData gate rather than a static host's HTTP 405 page.
    if (response.status !== 401) {
      throw new Error(`${endpoint} routing smoke returned HTTP ${response.status} at ${url.origin}; expected 401 from Telegram's initData gate (405 means wrong host, 404 means missing route)`);
    }
    verified.push(endpoint);
  }
  return { baseUrl, endpoints: verified };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    const baseUrl = deriveMiniAppUrl(process.env.TGCLOUD_TOKEN || '');
    const result = await verifyTelegramMiniApp(baseUrl);
    for (const endpoint of result.endpoints) {
      console.log(`${endpoint}: HTTP 401 from Telegram initData gate (expected; no credentials sent)`);
    }
    console.log(`Telegram Mini App same-origin smoke passed at ${baseUrl}`);
  } catch (error) {
    console.error(`Telegram Mini App smoke failed: ${error.message}`);
    process.exitCode = 1;
  }
}
