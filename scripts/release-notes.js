#!/usr/bin/env node
'use strict';
// Release notes for one version: its CHANGELOG.md section, then the download
// and first-run notes. Fails when the changelog has nothing for the version,
// so a release can't go out without saying what changed.
//   node scripts/release-notes.js 0.1.4 > notes.md

const fs = require('node:fs');
const path = require('node:path');

function changelogSection(text, version) {
  const v = String(version).replace(/^v/i, '');
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+\\[?v?${v.replace(/\./g, '\\.')}\\]?(\\s|$)`).test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end).join('\n').trim();
  return body || null;
}

function releaseNotes(root, version) {
  const section = changelogSection(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
  if (!section) throw new Error(`CHANGELOG.md has no entries for ${version}: rename "## Unreleased" to "## ${version} - <date>"`);
  const extra = fs.readFileSync(path.join(root, 'docs', 'RELEASE_NOTES.md'), 'utf8').trim();
  return `## What's new in ${version}\n\n${section}\n\n${extra}\n`;
}

if (require.main === module) {
  const version = process.argv[2] || require('../package.json').version;
  try {
    process.stdout.write(releaseNotes(path.join(__dirname, '..'), version));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { changelogSection, releaseNotes };
