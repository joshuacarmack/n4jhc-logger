'use strict';

// Normalize a typed callsign: upper case, no spaces. Portable suffixes such as
// /P or /M stay, since they are part of what was sent.
function normalizeCall(text) {
  return String(text || '').toUpperCase().replace(/\s+/g, '');
}

// A loose sanity check: letters and digits with at least one of each, optional
// slashes, 3 to 15 characters. Field Day sees odd calls, so this only stops typos
// like a lone number or an empty field.
function looksLikeCall(call) {
  const c = normalizeCall(call);
  if (c.length < 3 || c.length > 15) return false;
  if (!/^[A-Z0-9/]+$/.test(c)) return false;
  if (c.startsWith('/') || c.endsWith('/')) return false;
  return /[A-Z]/.test(c) && /[0-9]/.test(c);
}

module.exports = { normalizeCall, looksLikeCall };
