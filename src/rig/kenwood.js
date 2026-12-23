'use strict';

// Talks to a Kenwood HF radio over its USB or RS-232 (COM) port: reads
// frequency and mode, keys CW text from the radio's own keyer, sets the keyer
// speed, plays the radio's voice memories, and keys the transmitter (PTT)
// while the logger plays synthesized voice into the radio.
//
// Commands are plain text ending in ";". Reads are answered; settings are not,
// except "?;" when the radio refuses one. So each setting is followed by "ID;",
// which is always answered: a "?;" before that answer means it was refused.
//
// The model is read from the radio (ID), because they differ in places.
// References: Kenwood's PC control command guides for the TS-480, TS-590S/SG,
// TS-890S and TS-990S. The TS-2000 is assumed to work like the TS-480 of the
// same years, apart from TX.

const civ = require('./civ');
const { SerialRig } = require('./serial-rig');

//   om       mode is read with OM (has the data modes), not IF and MD
//   breakIn  'BI' has its own command; 'VX' is the VOX command, which means break-in in CW
//   stop     KY that stops the keyer: '0', or 24 blanks on the older radios
//   voices   number of voice memories; list: they are behind the message list (PB0/PB1)
//   dataTx   TX1 transmits the rear (ACC2/USB) audio instead of the microphone
const MODELS = {
  '019': { name: 'TS-2000', breakIn: 'VX', stop: 'blank', voices: 3, minWpm: 10 },
  '020': { name: 'TS-480', breakIn: 'VX', stop: 'blank', voices: 3, minWpm: 10, dataTx: true },
  '021': { name: 'TS-590S', breakIn: 'VX', stop: '0', voices: 4, minWpm: 4, dataTx: true },
  '022': { name: 'TS-990S', om: true, breakIn: 'BI', fullIs: 'BI2', stop: '0', voices: 6, list: true, minWpm: 4, dataTx: true },
  '023': { name: 'TS-590SG', breakIn: 'VX', stop: '0', voices: 4, minWpm: 4, dataTx: true },
  '024': { name: 'TS-890S', om: true, breakIn: 'BI', stop: '0', voices: 6, list: true, minWpm: 4, dataTx: true },
};
const OTHER = { name: 'Kenwood', breakIn: 'VX', stop: '0', voices: 3, minWpm: 10 };

const MODES = {
  1: 'LSB', 2: 'USB', 3: 'CW', 4: 'FM', 5: 'AM', 6: 'RTTY', 7: 'CW-R', 9: 'RTTY-R', A: 'PSK', B: 'PSK-R',
  // Data modes (TS-890S C-F, TS-990S C-N).
  C: 'LSB', D: 'USB', E: 'FM', F: 'AM', G: 'LSB', H: 'USB', I: 'FM', J: 'AM', K: 'LSB', L: 'USB', M: 'FM', N: 'AM',
};

// USB ports are usually left at 115200 and COM ports at 9600, so try those first.
const BAUDS = [115200, 9600, 57600, 38400, 19200, 4800];

// "^AR" and friends (one prosign) have their own characters on a Kenwood.
const PROSIGNS = { BT: '[', AR: '_', AS: '<', KN: ']', SK: '>', BK: '\\', SN: '%', HH: '#' };
const KY_SIZE = 24;

const VOICE_POLL_MS = 300;
const VOICE_LIMIT_MS = 100000; // the longest recording a TS-890S can hold
const SEMI_DELAY = '0300'; // ms, when the radio's delay is 0 (which is full break-in)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanCw(text) {
  return String(text || '').toUpperCase().replace(/[^A-Z0-9/?.,\-:'()=+"^ ]/g, '').replace(/\s+/g, ' ').trim();
}

// CW text as the 24-character pieces KY takes. Blanks at the end of a piece are
// not keyed, so the gap between words goes at the start of the next one.
function kyChunks(text) {
  let rest = cleanCw(text).replace(/\^([A-Z]{2})/g, (_, p) => PROSIGNS[p] || p).replace(/\^/g, '');
  const chunks = [];
  while (rest.length > KY_SIZE) {
    let cut = rest.lastIndexOf(' ', KY_SIZE);
    if (cut <= 0) cut = KY_SIZE;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

class KenwoodRig extends SerialRig {
  // baudRate: a number, or 'auto' to try each until the radio answers.
  constructor({ baudRate = 'auto', timeoutMs = 600, probeMs = 300, voicePollMs = VOICE_POLL_MS, ...options }) {
    super({ baudRate, timeoutMs, ...options });
    this.probeMs = probeMs;
    this.voicePollMs = voicePollMs;
    this.model = OTHER;
    this.text = '';
    this.misses = 0;
    this.cwPieces = [];
    this.cwRun = 0; // changes when CW is stopped
    this.voiceRun = 0; // changes when a voice memory is stopped or replaced
    this._set({ model: OTHER.name, voiceCount: OTHER.voices });
  }

  async open() {
    const auto = !Number(this.baudRate);
    for (const baudRate of auto ? BAUDS : [Number(this.baudRate)]) {
      // Kenwood's frame is 8 data bits, no parity, 1 stop bit, but 2 at 4800.
      await this._openPort({ baudRate, stopBits: baudRate === 4800 ? 2 : 1 });
      if (this.closing) return this._closePort();
      if (await this._identify()) {
        this._set({ connected: true, error: null, model: this.model.name, voiceCount: this.model.voices });
        this._startPolling();
        return;
      }
      await this._closePort();
      if (this.closing) return;
    }
    const error = `No Kenwood answered on ${this.path}. Check that the radio is on and the port is right${auto ? '' : ', or set Baud to Auto'}.`;
    this._set({ connected: false, error });
    throw new Error(error);
  }

  async _identify() {
    const normal = this.timeoutMs;
    this.timeoutMs = this.probeMs;
    try {
      // The first try can be spoiled by noise already in the radio's buffer.
      for (let i = 0; i < 3 && !this.closing; i++) {
        const id = await this._read('ID', /^ID(\d{3})$/);
        if (id && id.match) { this.model = MODELS[id.match[1]] || OTHER; return true; }
      }
      return false;
    } finally { this.timeoutMs = normal; }
  }

  async _closePort() {
    const port = this.port;
    this.port = null; // its close event is ours, not the radio going away
    this.text = '';
    if (port) await new Promise((r) => port.close(() => r()));
  }

  async close() {
    this.cwRun++;
    this.voiceRun++;
    this.cwPieces = [];
    await super.close();
  }

  // ---- commands ----
  // Answers: { ok: true, match } , { ok: false } refused, null no answer.
  _read(cmd, expect) {
    return this._request({ bytes: Buffer.from(`${cmd};`, 'latin1'), expect });
  }

  _write(cmd, tag = null) {
    return this._request({ bytes: Buffer.from(`${cmd};ID;`, 'latin1'), expect: /^ID\d{3}$/, setting: true, tag });
  }

  _onData(chunk) {
    this.text += chunk.toString('latin1');
    const parts = this.text.split(';');
    this.text = parts.pop().slice(-200);
    for (const part of parts) {
      const w = this.waiting;
      if (!w) continue;
      // Anything else is the radio reporting a change by itself (Auto Information).
      const match = part.match(w.expect);
      if (match) this._finish({ ok: !w.refused, match });
      else if (/[?EO]$/.test(part) && part.length <= 2) {
        if (w.setting) w.refused = true; else this._finish({ ok: false });
      }
    }
  }

  // ---- what the logger uses ----
  async poll() {
    if (!this.port || !this.state.connected || this.polling || this.queue.length > 2) return;
    this.polling = true;
    try {
      const got = await this._readFreqMode();
      if (this.closing) return;
      if (got.answered) {
        this.misses = 0;
        const patch = { error: null };
        if (got.freqHz !== undefined) patch.freqHz = got.freqHz;
        if (got.mode !== undefined) patch.mode = got.mode;
        this._set(patch);
      } else if (++this.misses >= 3 && !this.transmitting && this.state.sendingUntil < Date.now()) {
        // An RS-232 port stays open when the radio is switched off. Say it is
        // gone, so the logger starts looking for it again.
        clearInterval(this.pollTimer);
        this._set({ connected: false, error: 'Radio not answering. Check that it is on.' });
      }
    } finally { this.polling = false; }
  }

  async _readFreqMode() {
    if (!this.model.om) {
      // One answer with the frequency on the display and the mode, whichever VFO or memory is in use.
      const r = await this._read('IF', /^IF(\d{11}).{16}(\d).{7}$/);
      if (!r) return { answered: false };
      if (r.ok) return { answered: true, freqHz: Number(r.match[1]), mode: MODES[r.match[2]] || null };
    }
    const vfo = await this._read('FR', /^FR(\d)$/);
    const cmd = vfo && vfo.ok && vfo.match[1] === '1' ? 'FB' : 'FA';
    const fr = await this._read(cmd, /^F[AB](\d{11})$/);
    const mode = await this._readMode();
    return { answered: Boolean(vfo || fr || mode !== undefined), freqHz: fr && fr.ok ? Number(fr.match[1]) : undefined, mode };
  }

  // The mode now, null if it's one the logger doesn't know, undefined if the radio didn't say.
  async _readMode() {
    const r = this.model.om ? await this._read('OM0', /^OM0(\w)$/) : await this._read('MD', /^MD(\d)$/);
    return r && r.ok ? MODES[r.match[1]] || null : undefined;
  }

  async setWpm(wpm) {
    this.wpm = Math.max(this.model.minWpm, Math.min(60, Math.round(Number(wpm) || 25)));
    return this._write(`KS${String(this.wpm).padStart(3, '0')}`);
  }

  // Turn on break-in if the radio has it off, and otherwise leave it as the
  // operator set it. Only call this in CW: in phone, VX is the VOX.
  async ensureBreakIn() {
    if (this.breakIn !== 'semi' && this.breakIn !== 'full') return;
    const { breakIn: cmd, fullIs } = this.model;
    const r = await this._read(cmd, new RegExp(`^${cmd}(\\d)$`));
    if (!r || !r.ok || r.match[1] !== '0') return;
    const full = this.breakIn === 'full';
    const set = await this._write(full && fullIs ? fullIs : `${cmd}1`);
    if (!set || !set.ok) return;
    if (!fullIs) {
      // Full or semi is the delay before going back to receive: 0 is full.
      const d = await this._read('SD', /^SD(\d{4})$/);
      const isFull = d && d.ok && d.match[1] === '0000';
      if (full && !isFull) await this._write('SD0000');
      else if (!full && isFull) await this._write(`SD${SEMI_DELAY}`);
    }
    this.emit('breakin', this.breakIn);
  }

  // Key CW text with the radio's keyer. Returns false if the radio refused
  // (usually: not in CW mode).
  async sendCw(text) {
    const pieces = kyChunks(text);
    if (!pieces.length) return true;
    const run = this.cwRun;
    const mode = await this._readMode();
    if (mode !== 'CW' && mode !== 'CW-R') return false;
    await this.ensureBreakIn();
    if (run !== this.cwRun) return true; // stopped meanwhile
    // Long text waits for room in the radio's buffer without holding up the
    // operator, so only the first piece's answer is waited for.
    const first = new Promise((resolve) => { this.cwPieces.push(...pieces.map((piece, i) => ({ piece, sent: i ? null : resolve }))); });
    const busy = this.feeding;
    this._feedCw();
    if (!busy && !(await first)) return false;
    if (run === this.cwRun) this._addSentCw(cleanCw(text));
    return true;
  }

  async _feedCw() {
    if (this.feeding) return;
    this.feeding = true;
    try {
      while (this.cwPieces.length) {
        const run = this.cwRun;
        const next = this.cwPieces.shift();
        const ok = await this._sendPiece(next.piece, run);
        if (next.sent) next.sent(ok);
        if (!ok && run === this.cwRun) {
          // Don't send the end of a message without its middle.
          for (const p of this.cwPieces) if (p.sent) p.sent(false);
          this.cwPieces = [];
          this._set({ sendingUntil: 0, sendQueue: [] });
        }
      }
    } finally { this.feeding = false; }
  }

  async _sendPiece(piece, run) {
    const giveUp = Date.now() + Math.max(0, this.state.sendingUntil - Date.now()) + 10000;
    while (run === this.cwRun && Date.now() < giveUp) {
      const room = await this._read('KY', /^KY([01])$/);
      if (run !== this.cwRun) break;
      if (!room || !room.ok || room.match[1] === '0') {
        const r = await this._write(`KY ${piece.padEnd(KY_SIZE)}`, 'cw');
        return Boolean(r && r.ok) || run !== this.cwRun;
      }
      await sleep(100);
    }
    return run !== this.cwRun; // stopped on purpose is not a refusal
  }

  async stopCw() {
    this.cwRun++;
    for (const p of this.cwPieces) if (p.sent) p.sent(true);
    this.cwPieces = [];
    this._set({ sendingUntil: 0, sendQueue: [] });
    this._dropQueued((q) => q.tag === 'cw');
    return this._write(this.model.stop === 'blank' ? `KY ${' '.repeat(KY_SIZE)}` : 'KY0');
  }

  // Play a voice memory (0 stops). The older radios only play it to the
  // operator unless they are transmitting, so the logger keys them and
  // unkeys when the radio says the message has ended.
  async playVoice(n) {
    const m = Math.max(0, Math.min(8, Number(n) || 0));
    const wasPlaying = this.voicePlaying;
    const run = ++this.voiceRun;
    this.voicePlaying = 0;
    if (wasPlaying) {
      await this._write(this.model.list ? `PB1${wasPlaying}0` : 'PB0');
      if (!this.model.list) await this.ptt(false);
    }
    if (!m) { this._set({ sendingUntil: 0, sendQueue: [] }); return true; }
    if (m > this.model.voices) return false;
    if (this.model.list) await this._write('PB01'); // voice memories only work with their list showing
    // Without the voice unit (an option on some models) this is refused, so ask before transmitting.
    const ready = await this._read(this.model.list ? 'PB1' : 'PB', this._voiceAnswer());
    if (!ready || !ready.ok || run !== this.voiceRun) return false;
    this.voicePlaying = m;
    let ok = this.model.list || await this.ptt(true);
    if (ok && run === this.voiceRun) {
      const r = await this._write(this.model.list ? `PB1${m}5` : `PB${m}`);
      ok = Boolean(r && r.ok);
    }
    if (run !== this.voiceRun) return true; // stopped or replaced meanwhile, which also unkeyed
    if (!ok) {
      this.voicePlaying = 0;
      if (!this.model.list) await this.ptt(false);
      return false;
    }
    const start = Date.now();
    this._set({ sendingUntil: start + 1500, sendQueue: [{ kind: 'voice', n: m, start, end: start + 1500 }] });
    this._followVoice(run, m, start);
    return true;
  }

  _voiceAnswer() { return this.model.list ? /^PB1\d(\d)\d{3}$/ : /^PB(\d{3,4})$/; }

  async _followVoice(run, m, start) {
    let misses = 0;
    while (Date.now() - start < VOICE_LIMIT_MS) {
      await sleep(this.voicePollMs);
      if (run !== this.voiceRun) return;
      const r = await this._read(this.model.list ? 'PB1' : 'PB', this._voiceAnswer());
      if (run !== this.voiceRun) return;
      if (!r || !r.ok) { if (++misses >= 3) break; continue; }
      misses = 0;
      if (/^0+$/.test(r.match[1])) break; // nothing playing any more
      const end = Date.now() + 1500;
      this._set({ sendingUntil: end, sendQueue: [{ kind: 'voice', n: m, start, end }] });
    }
    await this.playVoice(0);
  }

  // Transmit on or off, with the sound from the computer where the radio can choose it.
  async ptt(on) {
    // Counts as transmitting from the moment it's asked to, in case we close before it answers.
    if (on) this.transmitting = true;
    const cmd = !on ? 'RX' : this.model.dataTx && !this.voicePlaying ? 'TX1' : 'TX';
    let r = await this._write(cmd);
    // Going back to receive matters most: ask again if it didn't answer.
    if (!on && !(r && r.ok)) r = await this._write(cmd);
    const ok = Boolean(r && r.ok);
    // No clear yes to transmitting: it may still have heard us.
    if (on && !ok) { await this.ptt(false); return false; }
    // Not confirmed back to receive: still counts as transmitting, so Stop and closing try again.
    this.transmitting = on ? true : !ok;
    return ok;
  }
}

module.exports = { KenwoodRig, MODELS, kyChunks };
