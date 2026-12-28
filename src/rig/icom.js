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
const USB_OUTPUT = [0x00, 0x59]; // the ACC/USB Output Select setting
const UNKEY_TRIES = 3;

class IcomRig extends SerialRig {
  constructor({ baudRate = 19200, address = 0x94, ...options }) {
    super({ baudRate, ...options });
    this.address = address;
    this.parser = new civ.FrameParser();
    this._set({ model: 'IC-7300', voiceCount: 8 });
  }

  async open() {
    await this._openPort({ baudRate: this.baudRate, linesOff: true });
    // Any port opens, so it only counts as connected once the radio has answered.
    let fr = null;
    for (let i = 0; i < 3 && !this.closing && !(fr && fr.data); i++) fr = await this._command(civ.CMD.READ_FREQ);
    if (this.closing) return;
    if (!fr || !fr.data) {
      const { port } = this;
      this.port = null;
      await new Promise((r) => port.close(() => r()));
      const error = `No Icom answered on ${this.path}. Check that the radio is on, and the port, baud rate and CI-V address.`;
      this._set({ connected: false, error });
      throw new Error(error);
    }
    this._set({ connected: true, error: null, freqHz: civ.decodeFreq(fr.data) });
    this._startPolling();
  }

  // Put the radio's settings back before letting go of it.
  async close() {
    if (this.scan && this.port && this.state.connected) await this.endScan().catch(() => {});
    return super.close();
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
    // Someone picked another mode on the radio itself: leave it there, but give the audio back.
    if (this.scan && this.scan.ready && md && md.data && md.data[0] !== this.scan.mode) await this.endScan({ keepMode: true }).catch(() => {});
    if (this.scan && this.scan.ready) await this._checkNotch();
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
    if (this.scan) return false;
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
    if (m && this.scan) return false;
    const r = await this._command(civ.CMD.VOICE, 0x00, [m]);
    const now = Date.now();
    this._set({ sendingUntil: m ? now + 4000 : 0, sendQueue: m ? [{ kind: 'voice', n: m, start: now, end: now + 4000 }] : [] });
    return Boolean(r && r.ok);
  }

  // Ask until the radio says yes: a lost command here would leave it set up wrong.
  async _insist(cmd, sub, data, what) {
    for (let i = 0; i < 4; i++) {
      const r = await this._command(cmd, sub, data);
      if (r && r.ok) return;
    }
    throw new Error(`The radio didn't accept ${what}`);
  }

  async setFreq(hz) {
    await this._insist(civ.CMD.SET_FREQ, null, civ.encodeFreq(hz), 'the frequency');
    this._set({ freqHz: Math.round(hz) });
  }

  // 0 when the USB cable carries normal sound, 1 for the 12 kHz IF signal, null if the radio won't say.
  async _usbOutput() {
    const r = await this._command(civ.CMD.SETTING, 0x05, USB_OUTPUT);
    return r && r.data && r.data.length >= 4 ? r.data[r.data.length - 1] : null;
  }

  // ---- wide scan: the radio sends its 12 kHz IF over USB, as wide as the
  // receive mode lets through (AM 9 kHz, FM 15 kHz), instead of filtered CW.
  // `remember` gets what to put back, before anything is changed.
  async startScan(kind, remember = () => {}) {
    if (this.scan) return;
    if (this.transmitting || this.state.sendingUntil > Date.now()) throw new Error('Wait until the radio has stopped sending');
    const mode = kind === 'FM' ? 0x05 : 0x02;
    const scan = this.scan = { kind, mode, ready: false, before: null };
    try {
      const md = await this._command(civ.CMD.READ_MODE);
      if (!md || !md.data) throw new Error("The radio didn't answer");
      if (md.data[0] !== 0x03 && md.data[0] !== 0x07) throw new Error('Put the radio in CW first');
      const output = await this._usbOutput();
      if (output === null) throw new Error('This radio has no wide signal on its USB cable');
      const before = { mode: md.data[0], filter: md.data[1] || 1, output, scanMode: mode };
      remember(before);
      scan.before = before;
      this._set({ scan: { kind, ready: false } });
      await this._insist(civ.CMD.SETTING, 0x05, [...USB_OUTPUT, 0x01], 'the IF output setting');
      await this._insist(civ.CMD.SET_MODE, null, [mode, 0x01], `${kind} mode`);
      scan.ready = true;
      this._set({ scan: { kind, ready: true } });
      await this._checkNotch();
    } catch (err) {
      if (scan.before) await this.endScan().catch(() => {});
      else this.scan = null;
      throw err;
    }
  }

  // The manual notch cuts a hole in the AM scan, and in CW it removes the very
  // tone a clicked station lands on. It's the operator's to turn off, so only tell.
  async _checkNotch() {
    const { scan } = this;
    const r = await this._command(civ.CMD.FUNC, 0x48);
    if (!r || !r.data || this.scan !== scan || !this.state.scan) return;
    const notch = r.data[r.data.length - 1] === 0x01;
    if (notch !== Boolean(this.state.scan.notch)) this._set({ scan: { ...this.state.scan, notch } });
  }

  // Back to how the radio was, on `freqHz` if given. If the radio doesn't take
  // it, the scan stays on so that Stop can be tried again.
  async endScan({ freqHz = null, keepMode = false } = {}) {
    const { scan } = this;
    if (!scan || !scan.before) return;
    if (scan.ending) return scan.ending;
    scan.ending = (async () => {
      const { mode, filter, output } = scan.before;
      const hz = freqHz || this.state.freqHz;
      await this._insist(civ.CMD.SETTING, 0x05, [...USB_OUTPUT, output], 'its normal USB sound');
      if (!keepMode) {
        await this._insist(civ.CMD.SET_MODE, null, [mode, filter], 'CW mode');
        if (hz) await this._insist(civ.CMD.SET_FREQ, null, civ.encodeFreq(hz), 'the frequency');
      }
      this.scan = null;
      this._set({ scan: null, ...(keepMode ? {} : { mode: civ.RIG_MODES[mode], freqHz: hz }) });
    })();
    try { await scan.ending; } finally { scan.ending = null; }
  }

  // After a crash or a pulled cable during a scan: put back only what is still
  // as the scan left it, in case someone has set the radio since.
  async recoverScan(before) {
    if ((await this._usbOutput()) !== 0x01) return;
    await this._insist(civ.CMD.SETTING, 0x05, [...USB_OUTPUT, before.output], 'its normal USB sound');
    const md = await this._command(civ.CMD.READ_MODE);
    if (md && md.data && md.data[0] === before.scanMode) await this._insist(civ.CMD.SET_MODE, null, [before.mode, before.filter], 'CW mode');
  }

  // Transmit on or off. For phone audio from the computer the IC-7300 needs
  // Menu › Set › Connectors › MOD Input › DATA OFF MOD set to USB (or MIC,USB).
  async ptt(on) {
    if (on && this.scan) return false;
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
