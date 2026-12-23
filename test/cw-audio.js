'use strict';
// Made-up CW audio for the decoder tests and demos.
const { MORSE } = require('../src/core/morse');

function random(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function gauss(rnd) { return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()); }

// Mix signals into noise. Each signal: { text, wpm, hz, amp, at (s), sloppy
// (timing spread, 0.15 is a rough fist), fade (depth 0-1, every fadeS seconds) }.
function makeAudio({ signals, seconds, noise = 0.05, seed = 1, rate = 8000, crashes = 0 }) {
  const rnd = random(seed);
  const out = new Float32Array(Math.round(seconds * rate));
  for (const s of signals) {
    const unit = (1.2 / s.wpm) * rate;
    const wobble = () => Math.exp((s.sloppy || 0) * gauss(rnd));
    let at = (s.at || 0) * rate;
    const phase = rnd() * 6.28;
    const rise = 0.005 * rate;
    for (const ch of s.text.toUpperCase()) {
      if (ch === ' ') { at += 4 * unit * wobble(); continue; }
      for (const e of MORSE[ch]) {
        const len = (e === '-' ? 3 : 1) * unit * wobble();
        const a = Math.round(at);
        for (let i = 0; i < len && a + i < out.length; i++) {
          const env = Math.min(1, i / rise, (len - i) / rise);
          const t = (a + i) / rate;
          const fade = s.fade ? 1 - s.fade * (0.5 + 0.5 * Math.sin((2 * Math.PI * t) / (s.fadeS || 4))) : 1;
          out[a + i] += (s.amp || 0.2) * env * fade * Math.sin(2 * Math.PI * (s.hz + (s.drift || 0) * t) * t + phase);
        }
        at += len + unit * wobble();
      }
      at += 2 * unit * wobble();
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += noise * gauss(rnd);
  for (let c = 0; c < crashes; c++) { const a = Math.floor(rnd() * out.length); for (let i = 0; i < 0.03 * rate && a + i < out.length; i++) out[a + i] += 0.6 * gauss(rnd); }
  return out;
}

module.exports = { makeAudio };
