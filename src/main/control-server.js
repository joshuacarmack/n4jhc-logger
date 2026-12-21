'use strict';

// A small HTTP control link on this computer only (127.0.0.1), so a Stream
// Deck (or any button box) can fire messages even when the logger window is
// not in front. Every request needs the station's control key, so a web page
// open in a browser can't key the transmitter.
//
//   GET or POST /api/macro/1..8   F1-F8: CW text in CW, voice memory or synthesized voice in phone
//   GET or POST /api/voice/1..8   play voice memory T1-T8 (0 stops)
//   GET or POST /api/cw?text=...  key any CW text ({MYCALL} etc. work)
//   GET or POST /api/say?text=... speak any text on the air with synthesized voice
//   GET or POST /api/stop         stop CW or voice now
//   GET         /api/state        radio and station state as JSON
// Key: ?key=<control key> or header X-N4JHC-Key.

const http = require('node:http');
const crypto = require('node:crypto');

function startControlServer({ port, token, actions }) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const key = url.searchParams.get('key') || req.headers['x-n4jhc-key'] || '';
    const want = String(token());
    const ok = key.length === want.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want));
    if (!ok) return send(403, { ok: false, error: 'Missing or wrong control key' });
    try {
      let m;
      if ((m = /^\/api\/macro\/([1-8])$/.exec(url.pathname))) return send(200, { ok: true, result: await actions.macro(Number(m[1])) });
      if ((m = /^\/api\/voice\/([0-8])$/.exec(url.pathname))) return send(200, { ok: true, result: await actions.voice(Number(m[1])) });
      if (url.pathname === '/api/cw') return send(200, { ok: true, result: await actions.cw(url.searchParams.get('text') || '') });
      if (url.pathname === '/api/say') return send(200, { ok: true, result: await actions.say(url.searchParams.get('text') || '') });
      if (url.pathname === '/api/stop') return send(200, { ok: true, result: await actions.stop() });
      if (url.pathname === '/api/state') return send(200, { ok: true, result: await actions.state() });
      return send(404, { ok: false, error: 'Unknown command' });
    } catch (err) {
      return send(409, { ok: false, error: err.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

module.exports = { startControlServer };
