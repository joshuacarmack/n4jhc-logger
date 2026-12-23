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

const civ = require('./civ');
const { SerialRig, listPorts } = require('./serial-rig');

const CONTROLLER = 0xe0;
const UNKEY_TRIES = 3;

class IcomRig extends SerialRig {
  constructor({ baudRate = 19200, address = 0x94, ...options }) {
    super({ baudRate, ...options });
    this.address = address;
    this.parser = new civ.FrameParser();
    this._set({ model: 'IC-7300', voiceCount: 8 });
  }

  async open() {
    await this._openPort({ baudRate: this.baudRate });
    this._set({ connected: true, error: null });
    this._startPolling();
  }

  _command(cmd, sub = null, data = []) {
    return this._request({ bytes: civ.frame(this.address, CONTROLLER, cmd, sub, data), cmd });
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
    if (this.unkeyDue) { this.unkeyDue = false; if (!(await this.ptt(false))) return; }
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
    if (ok) this._addSentCw(chunks.join(' '));
    return ok;
  }

  async stopCw() {
    this._set({ sendingUntil: 0, sendQueue: [] });
    // Drop anything still queued to send.
    this._dropQueued((q) => q.cmd === civ.CMD.SEND_CW);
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
    const run = this.pttRun = (this.pttRun || 0) + 1;
    if (!on) return this._unkey(run);
    // Counts as transmitting from the moment it's asked to, in case we close before it answers.
    this.transmitting = true;
    const r = await this._command(civ.CMD.PTT, 0x00, [0x01]);
    if (r && r.ok) return true;
    // No clear yes: it may still have heard us, so make sure it isn't transmitting.
    if (run === this.pttRun) await this._unkey(run);
    return false;
  }

  // Back to receive. A command or its answer can get lost (RF gets into USB
  // cables), so ask until the radio itself says it has stopped. Until then
  // `transmitting` stays true, so Stop, closing and every poll try again.
  // Gives up early if transmit or receive was asked for again meanwhile.
  async _unkey(run) {
    for (let i = 0; i < UNKEY_TRIES && run === this.pttRun; i++) {
      const r = await this._command(civ.CMD.PTT, 0x00, [0x00]);
      if (!r || !r.ok) continue;
      const st = await this._command(civ.CMD.PTT, 0x00);
      if (run !== this.pttRun) return false;
      // A radio that can't tell its state (refuses the question) is taken at its word.
      if (st && (st.data ? st.data[st.data.length - 1] === 0x00 : !st.ok)) {
        this.transmitting = false;
        this.unkeyDue = false;
        return true;
      }
    }
    if (run === this.pttRun) {
      this.unkeyDue = this.transmitting;
      if (this.unkeyDue) this._set({ error: 'The radio may still be transmitting. Still trying to stop it; if it stays keyed, turn it off.' });
    }
    return false;
  }
}

module.exports = { IcomRig, listPorts, CONTROLLER };
