'use strict';

// Talks to an Icom radio (IC-7300 and family) over its USB CI-V serial port:
// reads frequency and mode, keys CW text from the radio's own keyer, sets the
// keyer speed, plays the radio's voice memories T1-T8, and keys the
// transmitter (PTT) while the logger plays synthesized voice into the radio's
// USB audio input.
//
// Radio setup (IC-7300): Menu > Set > Connectors > CI-V: CI-V USB Port
// "Unlink from [REMOTE]", CI-V USB Baud Rate 19200 (or Auto), CI-V Address 94h.
// For CW, BK-IN must be semi or full or the radio won't transmit the text;
// ensureBreakIn() turns it on before keying.

const { EventEmitter } = require('node:events');
const civ = require('./civ');

const CONTROLLER = 0xe0;

function openSerial({ path, baudRate }) {
  // Loaded lazily: the native module is only needed when a radio is used.
  const { SerialPort } = require('serialport');
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate, autoOpen: false });
    port.open((err) => (err ? reject(err) : resolve(port)));
  });
}

async function listPorts() {
  try {
    const { SerialPort } = require('serialport');
    return (await SerialPort.list()).map((p) => ({ path: p.path, label: [p.path, p.manufacturer, p.friendlyName].filter(Boolean).join(' · ') }));
  } catch {
    return [];
  }
}

class IcomRig extends EventEmitter {
  constructor({ path, baudRate = 19200, address = 0x94, pollMs = 700, openPort = openSerial, timeoutMs = 400, breakIn = 'semi' }) {
    super();
    // With break-in off the IC-7300 only plays the CW as sidetone and doesn't
    // transmit, so before keying the logger turns it on: 'semi', 'full' or 'leave'.
    this.breakIn = breakIn;
    this.path = path;
    this.baudRate = baudRate;
    this.address = address;
    this.pollMs = pollMs;
    this.openPort = openPort;
    this.timeoutMs = timeoutMs;
    this.parser = new civ.FrameParser();
    this.queue = [];
    this.waiting = null;
    this.port = null;
    this.state = { connected: false, freqHz: null, mode: null, error: null, sendingUntil: 0, sendQueue: [] };
  }

  async open() {
    try {
      this.port = await this.openPort({ path: this.path, baudRate: this.baudRate });
    } catch (err) {
      this._set({ connected: false, error: `Can't open ${this.path}: ${err.message}` });
      throw err;
    }
    this.port.on('data', (d) => this._onData(d));
    this.port.on('error', (err) => this._set({ error: err.message }));
    this.port.on('close', () => this._set({ connected: false, error: this.closing ? null : 'Radio disconnected' }));
    this._set({ connected: true, error: null });
    this.pollTimer = setInterval(() => this.poll(), this.pollMs);
    this.poll();
  }

  async close() {
    this.closing = true;
    clearInterval(this.pollTimer);
    for (const q of this.queue) q.resolve(null);
    this.queue = [];
    // Never leave the radio keyed: wait (a second at most) for it to stop transmitting.
    if (this.port && this.state.connected && this.transmitting) await this.ptt(false);
    if (this.port) await new Promise((r) => this.port.close(() => r()));
    this.port = null;
    this._set({ connected: false });
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  // ---- command queue: one command at a time, each waits for its reply ----
  _command(cmd, sub = null, data = []) {
    return new Promise((resolve) => {
      this.queue.push({ bytes: civ.frame(this.address, CONTROLLER, cmd, sub, data), cmd, resolve });
      this._next();
    });
  }

  _next() {
    if (this.waiting || !this.queue.length || !this.port) return;
    this.waiting = this.queue.shift();
    this.waiting.timer = setTimeout(() => this._finish(null), this.timeoutMs);
    this.port.write(this.waiting.bytes);
  }

  _finish(result) {
    const w = this.waiting;
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting = null;
    w.resolve(result);
    this._next();
  }

  _onData(chunk) {
    for (const f of this.parser.push(chunk)) {
      if (f.from === CONTROLLER) continue; // our own command echoed back on the bus
      if (f.from !== this.address) continue;
      // Unsolicited updates when the radio's CI-V Transceive is on.
      if (f.to === 0x00 && f.cmd === 0x00) { this._set({ freqHz: civ.decodeFreq(f.data) }); continue; }
      if (f.to === 0x00 && f.cmd === 0x01) { this._set({ mode: civ.RIG_MODES[f.data[0]] || null }); continue; }
      if (f.to !== CONTROLLER) continue;
      if (f.cmd === civ.OK) this._finish({ ok: true });
      else if (f.cmd === civ.NG) this._finish({ ok: false });
      else if (this.waiting && f.cmd === this.waiting.cmd) this._finish({ ok: true, data: f.data });
    }
  }

  // ---- what the logger uses ----
  async poll() {
    if (!this.port || this.queue.length > 2) return;
    const fr = await this._command(civ.CMD.READ_FREQ);
    if (fr && fr.data) this._set({ freqHz: civ.decodeFreq(fr.data), error: null });
    const md = await this._command(civ.CMD.READ_MODE);
    if (md && md.data) this._set({ mode: civ.RIG_MODES[md.data[0]] || null });
    if (!fr && !md && this.state.connected) this._set({ error: 'Radio not answering. Check CI-V address and baud rate.' });
  }

  async setWpm(wpm) {
    this.wpm = Number(wpm) || 25;
    return this._command(civ.CMD.LEVEL, 0x0c, civ.wpmToLevel(this.wpm));
  }

  // Key CW text with the radio's keyer. Returns false if the radio refused
  // (usually: not in CW mode, or break-in off).
  // Turn on break-in if the radio has it off. Read first so a radio already in
  // semi or full is left as the operator set it.
  async ensureBreakIn() {
    if (this.breakIn !== 'semi' && this.breakIn !== 'full') return;
    const r = await this._command(civ.CMD.FUNC, 0x47);
    const cur = r && r.data && r.data.length >= 2 ? r.data[1] : null;
    if (cur === 0x01 || cur === 0x02) return;
    const set = await this._command(civ.CMD.FUNC, 0x47, [this.breakIn === 'full' ? 0x02 : 0x01]);
    if (set && set.ok) this.emit('breakin', this.breakIn);
  }

  async sendCw(text) {
    const chunks = civ.cwChunks(text);
    if (!chunks.length) return true;
    await this.ensureBreakIn();
    let ok = true;
    for (const c of chunks) {
      const r = await this._command(civ.CMD.SEND_CW, null, [...Buffer.from(c, 'ascii')]);
      if (!r || !r.ok) ok = false;
    }
    // The radio queues text sent while it is still keying, so this starts when the last ends.
    const now = Date.now();
    const sentText = chunks.join(' ');
    const wpm = this.wpm || 25;
    const start = Math.max(now, this.state.sendingUntil || 0);
    const end = start + civ.cwDurationMs(sentText, wpm);
    const sendQueue = [...(this.state.sendQueue || []).filter((e) => e.end > now), { kind: 'cw', text: sentText, wpm, start, end }];
    this._set({ sendingUntil: ok ? end : this.state.sendingUntil, sendQueue: ok ? sendQueue : this.state.sendQueue });
    return ok;
  }

  async stopCw() {
    this._set({ sendingUntil: 0, sendQueue: [] });
    // Drop anything still queued to send.
    this.queue = this.queue.filter((q) => { if (q.cmd === civ.CMD.SEND_CW) { q.resolve(null); return false; } return true; });
    return this._command(civ.CMD.SEND_CW, null, [0xff]);
  }

  // Play voice memory T1-T8 (0 stops).
  async playVoice(n) {
    const m = Math.max(0, Math.min(8, Number(n) || 0));
    const r = await this._command(civ.CMD.VOICE, 0x00, [m]);
    const now = Date.now();
    this._set({ sendingUntil: m ? now + 4000 : 0, sendQueue: m ? [{ kind: 'voice', n: m, start: now, end: now + 4000 }] : [] });
    return Boolean(r && r.ok);
  }

  // Transmit on or off. For phone audio from the computer the IC-7300 needs
  // Menu › Set › Connectors › MOD Input › DATA OFF MOD set to USB (or MIC,USB).
  async ptt(on) {
    // Counts as transmitting from the moment it's asked to, in case we close before it answers.
    if (on) this.transmitting = true;
    const r = await this._command(civ.CMD.PTT, 0x00, [on ? 0x01 : 0x00]);
    this.transmitting = Boolean(on && r && r.ok);
    return Boolean(r && r.ok);
  }

  async stopAll() {
    await this.stopCw();
    await this.playVoice(0);
    if (this.transmitting) await this.ptt(false);
  }
}

module.exports = { IcomRig, listPorts, CONTROLLER };
