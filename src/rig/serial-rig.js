'use strict';

// What every radio on a serial port shares: opening and closing the port, one
// command at a time with a timeout, the state the window shows, and the list
// of CW being sent. Each make of radio adds its own commands on top.
//
// The logger uses: open, close, poll, setWpm, sendCw, stopCw, playVoice, ptt,
// stopAll, `state` with its 'state' event, `transmitting` and `breakIn`.

const { EventEmitter } = require('node:events');
const civ = require('./civ');

// Radios can be set to transmit or key CW from the port's DTR and RTS lines, so
// opening it must not raise them. `hupcl: false` makes Windows open with DTR
// off (RTS already is). A Mac raises both for a moment whatever we ask, so
// `linesOff` also lowers them once it's open.
function openSerial({ linesOff = false, ...options }) {
  // Loaded lazily: the native module is only needed when a radio is used.
  const { SerialPort } = require('serialport');
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ ...options, hupcl: false, autoOpen: false });
    port.open((err) => {
      if (err) reject(err);
      else if (linesOff) port.set({ dtr: false, rts: false }, () => resolve(port));
      else resolve(port);
    });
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

class SerialRig extends EventEmitter {
  constructor({ path, baudRate, pollMs = 700, openPort = openSerial, timeoutMs = 400, breakIn = 'semi' }) {
    super();
    // With break-in off a radio only plays the CW as sidetone and doesn't
    // transmit, so before keying the logger turns it on: 'semi', 'full' or 'leave'.
    this.breakIn = breakIn;
    this.path = path;
    this.baudRate = baudRate;
    this.pollMs = pollMs;
    this.openPort = openPort;
    this.timeoutMs = timeoutMs;
    this.queue = [];
    this.waiting = null;
    this.port = null;
    this.state = { connected: false, freqHz: null, mode: null, error: null, sendingUntil: 0, sendQueue: [] };
  }

  async _openPort(options) {
    let port;
    try {
      port = await this.openPort({ path: this.path, ...options });
    } catch (err) {
      this._set({ connected: false, error: `Can't open ${this.path}: ${err.message}` });
      throw err;
    }
    this.port = port;
    port.on('data', (d) => { if (this.port === port) this._onData(d); });
    port.on('error', (err) => { if (this.port === port) this._set({ error: err.message }); });
    port.on('close', () => { if (this.port === port) this._set({ connected: false, error: this.closing ? null : 'Radio disconnected' }); });
  }

  _startPolling() {
    this.pollTimer = setInterval(() => this.poll(), this.pollMs);
    this.poll();
  }

  async close() {
    this.closing = true;
    clearInterval(this.pollTimer);
    for (const q of this.queue) q.resolve(null);
    this.queue = [];
    // Never leave the radio keyed: wait (a second or so at most) for it to stop transmitting.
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
  // `request` has the bytes to write, plus whatever _onData needs to know the reply.
  _request(request) {
    return new Promise((resolve) => {
      this.queue.push({ ...request, resolve });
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

  // Drop commands that haven't been written yet.
  _dropQueued(match) {
    this.queue = this.queue.filter((q) => { if (match(q)) { q.resolve(null); return false; } return true; });
  }

  // The radio queues text sent while it is still keying, so this starts when the last ends.
  _addSentCw(text) {
    const now = Date.now();
    const wpm = this.wpm || 25;
    const start = Math.max(now, this.state.sendingUntil || 0);
    const end = start + civ.cwDurationMs(text, wpm);
    this._set({ sendingUntil: end, sendQueue: [...(this.state.sendQueue || []).filter((e) => e.end > now), { kind: 'cw', text, wpm, start, end }] });
  }

  async stopAll() {
    await this.stopCw();
    await this.playVoice(0);
    if (this.transmitting) await this.ptt(false);
  }
}

module.exports = { openSerial, SerialRig, listPorts };
