'use strict';

// Icom CI-V protocol pieces, kept free of serial I/O so they can be tested.
// Frame: FE FE <to> <from> <cmd> [sub] [data...] FD
// References: IC-7300 CI-V command table (commands 03, 04, 14 0C, 17, 28).

const PRE = 0xfe;
const END = 0xfd;
const OK = 0xfb;
const NG = 0xfa;

const CMD = {
  READ_FREQ: 0x03,
  READ_MODE: 0x04,
  LEVEL: 0x14, // sub 0x0C = CW keying speed
  SEND_CW: 0x17,
  FUNC: 0x16, // sub 0x47 = break-in: 00 off, 01 semi, 02 full
  VOICE: 0x28, // sub 0x00, data 0x00 stop, 0x01-0x08 = T1-T8
  PTT: 0x1c, // sub 0x00, data 0x00 receive, 0x01 transmit
};

const RIG_MODES = { 0x00: 'LSB', 0x01: 'USB', 0x02: 'AM', 0x03: 'CW', 0x04: 'RTTY', 0x05: 'FM', 0x07: 'CW-R', 0x08: 'RTTY-R' };

function frame(to, from, cmd, sub = null, data = []) {
  const bytes = [PRE, PRE, to, from, cmd];
  if (sub !== null && sub !== undefined) bytes.push(sub);
  bytes.push(...data, END);
  return Buffer.from(bytes);
}

// Collects bytes from the serial port and yields whole frames.
class FrameParser {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const frames = [];
    for (;;) {
      const start = this.buf.indexOf(Buffer.from([PRE, PRE]));
      if (start < 0) { this.buf = this.buf.subarray(this.buf.length > 0 && this.buf.at(-1) === PRE ? this.buf.length - 1 : this.buf.length); break; }
      const end = this.buf.indexOf(END, start + 2);
      if (end < 0) { this.buf = this.buf.subarray(start); break; }
      let body = this.buf.subarray(start + 2, end);
      // Collisions can leave extra FE bytes in front of a frame.
      while (body.length && body[0] === PRE) body = body.subarray(1);
      this.buf = this.buf.subarray(end + 1);
      if (body.length < 3) continue;
      frames.push({ to: body[0], from: body[1], cmd: body[2], data: Buffer.from(body.subarray(3)) });
    }
    return frames;
  }
}

// Frequency: 5 bytes BCD, least significant first, in Hz.
function decodeFreq(bytes) {
  let hz = 0;
  for (let i = bytes.length - 1; i >= 0; i--) {
    const b = bytes[i];
    hz = hz * 100 + (b >> 4) * 10 + (b & 0x0f);
  }
  return hz;
}

function encodeFreq(hz) {
  const out = [];
  let n = Math.round(hz);
  for (let i = 0; i < 5; i++) {
    const two = n % 100;
    out.push(((Math.floor(two / 10)) << 4) | (two % 10));
    n = Math.floor(n / 100);
  }
  return out;
}

// Keying speed: 0000-0255 maps to 6-48 WPM, as two BCD bytes.
function wpmToLevel(wpm) {
  const w = Math.min(48, Math.max(6, Number(wpm) || 25));
  const v = Math.round(((w - 6) * 255) / 42);
  const d = String(v).padStart(4, '0');
  return [(Number(d[0]) << 4) | Number(d[1]), (Number(d[2]) << 4) | Number(d[3])];
}

// The radio's CW memory keyer takes these characters, 30 at a time.
// "^" joins the next two letters into one prosign (e.g. ^AR).
function cwChunks(text, size = 30) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z0-9/?.,\-:'()=+"@^ ]/g, '').replace(/\s+/g, ' ').trim();
  const chunks = [];
  let rest = clean;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(' ', size);
    if (cut <= 0) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// Morse code, for working out how long text takes to send. Dot = 1 unit,
// dash = 3, gap inside a character 1, between characters 3, between words 7.
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '/': '-..-.', '?': '..--..', '.': '.-.-.-', ',': '--..--', '-': '-....-', ':': '---...', "'": '.----.',
  '(': '-.--.', ')': '-.--.-', '=': '-...-', '+': '.-.-.', '"': '.-..-.', '@': '.--.-.',
};

function charUnits(c) {
  const code = MORSE[c];
  if (!code) return 0;
  return [...code].reduce((n, x) => n + (x === '-' ? 3 : 1), 0) + (code.length - 1);
}

// Units at the end of each character, so a progress bar can follow the keyer.
function cwTimeline(text) {
  const t = String(text || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const ends = [];
  let u = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === ' ') { u += 4; ends.push(u); continue; } // 3 already added after the last character
    if (c === '^') { ends.push(u); continue; }
    u += charUnits(c);
    ends.push(u);
    u += 3;
  }
  return { text: t, ends, units: Math.max(0, u - 3) };
}

// Sending time at the keyer speed: PARIS timing (1 unit = 1200 / WPM ms).
function cwDurationMs(text, wpm) {
  return Math.round(cwTimeline(text).units * (1200 / (Number(wpm) || 25)));
}

// Map what the radio reports to the logger's modes. Data on USB/LSB (FT8 and
// friends) can't be told apart from phone by mode alone, so a digital mode the
// operator picked is kept.
function loggerMode(rigMode, currentMode, digitalModes = ['FT8', 'FT4', 'RTTY', 'PSK31']) {
  switch (rigMode) {
    case 'CW': case 'CW-R': return 'CW';
    case 'RTTY': case 'RTTY-R': return 'RTTY';
    case 'PSK': case 'PSK-R': return 'PSK31';
    case 'FM': return 'FM';
    case 'AM': return 'AM';
    case 'USB': case 'LSB': return digitalModes.includes(currentMode) ? currentMode : 'SSB';
    default: return currentMode;
  }
}

module.exports = { MORSE, cwTimeline, PRE, END, OK, NG, CMD, RIG_MODES, frame, FrameParser, decodeFreq, encodeFreq, wpmToLevel, cwChunks, cwDurationMs, loggerMode };
