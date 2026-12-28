'use strict';

// Looks for a newer release on GitHub. Quiet by design: no internet, a slow
// answer or any error simply means "nothing to report". It never downloads or
// installs anything; the operator decides when to update (not mid-contest).

const REPO = 'joshuacarmack/n4jhc-logger';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;

// 1.2.10 > 1.2.9; a leading v is ignored; anything after - (pre-release) ranks lower.
function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v || '').trim().replace(/^v/i, '').split('-', 2);
    return { nums: core.split('.').map((n) => Number(n) || 0), pre: pre || '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

// The "What's new" part of a release's notes (the CHANGELOG section the release
// job puts first), as plain text.
function whatsNew(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const m = /^##\s+What's new[^\n]*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(text);
  return (m ? m[1] : '').trim().slice(0, 3000);
}

// Returns { reached, update }: reached is false when GitHub could not be asked
// (offline, timeout, error); update is { version, url, name, publishedAt } or null.
async function checkForUpdate(currentVersion, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  try {
    const ctrl = new AbortController();
    let t;
    const timeout = new Promise((resolve) => { t = setTimeout(() => { ctrl.abort(); resolve(null); }, timeoutMs); });
    const get = (async () => {
      const res = await fetchImpl(LATEST_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'N4JHC-Logger' }, signal: ctrl.signal });
      return res && res.ok ? res.json() : null;
    })();
    let rel;
    try {
      rel = await Promise.race([get, timeout]);
    } finally {
      clearTimeout(t);
    }
    get.catch(() => {});
    if (!rel) return { reached: false, update: null };
    if (rel.draft || rel.prerelease || !rel.tag_name) return { reached: true, update: null };
    if (compareVersions(rel.tag_name, currentVersion) <= 0) return { reached: true, update: null };
    // Only ever hand the UI a link on this repository's release pages.
    const url = String(rel.html_url || '');
    const safeUrl = url.startsWith(`https://github.com/${REPO}/releases/`) ? url : `https://github.com/${REPO}/releases/latest`;
    return { reached: true, update: { version: rel.tag_name.replace(/^v/i, ''), url: safeUrl, name: rel.name || rel.tag_name, publishedAt: rel.published_at || null, notes: whatsNew(rel.body) } };
  } catch {
    return { reached: false, update: null };
  }
}

const HOLD_AFTER_CONTACT_MS = 12 * 60 * 60 * 1000;

// Should closing the logger leave a downloaded update for later? Yes during the
// contest, and while contacts have been logged in the last 12 hours.
// window: contestWindow(event), or null. lastContact: ms, 0 if none.
function holdInstall({ now, window, lastContact }) {
  if (window && now >= window.start && now < window.end) return true;
  return lastContact > 0 && now - lastContact < HOLD_AFTER_CONTACT_MS;
}

module.exports = { holdInstall, compareVersions, checkForUpdate, whatsNew, LATEST_URL, REPO };
