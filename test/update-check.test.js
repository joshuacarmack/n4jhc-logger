'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, checkForUpdate } = require('../src/main/update-check');

test('compareVersions', () => {
  assert.equal(compareVersions('v0.1.2', '0.1.1'), 1);
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.1.1', '0.1.1'), 0);
  assert.equal(compareVersions('0.2.0-beta', '0.2.0'), -1);
  assert.equal(compareVersions('1.0', '0.9.9'), 1);
});

const fake = (body, ok = true) => async () => ({ ok, json: async () => body });

test('reports only a newer, published release with a safe link', async () => {
  const rel = { tag_name: 'v0.1.2', html_url: 'https://github.com/joshuacarmack/n4jhc-logger/releases/tag/v0.1.2', name: 'v0.1.2' };
  assert.deepEqual(await checkForUpdate('0.1.1', { fetchImpl: fake(rel) }), { reached: true, update: { version: '0.1.2', url: rel.html_url, name: 'v0.1.2', publishedAt: null } });
  assert.deepEqual(await checkForUpdate('0.1.2', { fetchImpl: fake(rel) }), { reached: true, update: null });
  assert.equal((await checkForUpdate('0.1.1', { fetchImpl: fake({ ...rel, prerelease: true }) })).update, null);
  const odd = await checkForUpdate('0.1.1', { fetchImpl: fake({ ...rel, html_url: 'https://evil.example/x' }) });
  assert.equal(odd.update.url, 'https://github.com/joshuacarmack/n4jhc-logger/releases/latest');
});

test('offline or errors mean nothing to report', async () => {
  const off = { reached: false, update: null };
  assert.deepEqual(await checkForUpdate('0.1.1', { fetchImpl: async () => { throw new Error('ENOTFOUND'); } }), off);
  assert.deepEqual(await checkForUpdate('0.1.1', { fetchImpl: fake({}, false) }), off);
  assert.deepEqual(await checkForUpdate('0.1.1', { fetchImpl: () => new Promise(() => {}), timeoutMs: 50 }), off);
});
