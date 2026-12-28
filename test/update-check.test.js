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
  assert.deepEqual(await checkForUpdate('0.1.1', { fetchImpl: fake(rel) }), { reached: true, update: { version: '0.1.2', url: rel.html_url, name: 'v0.1.2', publishedAt: null, notes: '' } });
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

test('whatsNew takes the changelog part of the release notes', () => {
  const { whatsNew } = require('../src/main/update-check');
  const body = "## What's new in 0.1.4\r\n\r\n- Faster sync\r\n- Fix map\r\n\r\n## Download\r\n\r\n| a | b |";
  assert.equal(whatsNew(body), '- Faster sync\n- Fix map');
  assert.equal(whatsNew("## What's new in 0.1.5\n\n- Only this"), '- Only this');
  assert.equal(whatsNew('no notes'), '');
});

test('release notes script uses the changelog and refuses a version without one', () => {
  const { changelogSection } = require('../scripts/release-notes');
  const log = '# Changelog\n\n## Unreleased\n\n## 0.1.4 - 2026-12-21\n\n- A\n- B\n\n## 0.1.3 - 2026-12-20\n\n- C\n';
  assert.equal(changelogSection(log, '0.1.4'), '- A\n- B');
  assert.equal(changelogSection(log, 'v0.1.3'), '- C');
  assert.equal(changelogSection(log, '0.1.40'), null);
  assert.equal(changelogSection('## 0.2.0\n\n## 0.1.0\n- x', '0.2.0'), null);
});

test('closing the logger holds an update back during an event', () => {
  const { holdInstall } = require('../src/main/update-check');
  const { contestWindow } = require('../src/core/rules');
  const window = contestWindow({ contest: 'WFD', year: 2027 });
  const h = 3600000;
  assert.equal(holdInstall({ now: window.start + h, window, lastContact: 0 }), true);
  assert.equal(holdInstall({ now: window.start - h, window, lastContact: 0 }), false);
  assert.equal(holdInstall({ now: window.end + h, window, lastContact: window.end - h }), true);
  assert.equal(holdInstall({ now: window.end + 13 * h, window, lastContact: window.end - h }), false);
  assert.equal(holdInstall({ now: window.start, window: null, lastContact: 0 }), false);
});

test('the computer mark is steady, differs between computers, and is null when unknown', () => {
  const { machineMark } = require('../src/main/machine');
  const pc = (id) => ({ win32: () => [id, id] });
  assert.equal(machineMark('win32', pc('a')), machineMark('win32', pc('a')));
  assert.notEqual(machineMark('win32', pc('a')), machineMark('win32', pc('b')));
  assert.equal(machineMark('win32', { win32: () => null }), null);
  assert.equal(machineMark('win32', { win32: () => { throw new Error('no'); } }), null);
  assert.equal(machineMark('plan9'), null);
});

test('a real Windows PC or Mac gives a mark', { skip: !['win32', 'darwin'].includes(process.platform) }, () => {
  assert.match(require('../src/main/machine').machineMark(), /^[0-9a-f]{32}$/);
});
