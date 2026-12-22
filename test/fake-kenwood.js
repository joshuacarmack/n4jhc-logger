'use strict';
// A pretend Kenwood on the other end of a serial port, for tests and demos.
const { EventEmitter } = require('node:events');

class FakeKenwood extends EventEmitter {
  constructor({ id = '023', baud = 115200, freqHz = 14025000, mode = '3', voiceUnit = true, voiceMs = 60 } = {}) {
    super();
    Object.assign(this, { id, baud, freqHz, mode, voiceUnit, voiceMs });
    this.on_ = true;
    this.vfoB = 7000000;
    this.vfo = '0';
    this.text = '';
    this.opened = []; // speeds tried
    this.log = []; // every setting received
    this.sent = []; // CW text keyed, without the padding
    this.wpm = null;
    this.breakIn = '0'; // off, as a radio fresh out of the box
    this.vox = '0';
    this.delay = '0300';
    this.full = false; // keyer buffer full
    this.ptt = [];
    this.transmitting = false;
    this.playing = 0;
    this.list = '0';
  }

  port({ baudRate = this.baud } = {}) {
    this.opened.push(baudRate);
    const p = new EventEmitter();
    p.write = (buf) => { if (this.on_ && baudRate === this.baud) setImmediate(() => this._handle(buf.toString('latin1'), p)); return true; };
    p.close = (cb) => { setImmediate(() => { p.emit('close'); cb && cb(); }); };
    return p;
  }

  _handle(text, p) {
    this.text += text;
    const parts = this.text.split(';');
    this.text = parts.pop();
    const answer = parts.map((c) => { const a = this._command(c); return a ? `${a};` : ''; }).join('');
    // In two halves, as a serial port may deliver it.
    if (!answer) return;
    const half = Math.ceil(answer.length / 2);
    setImmediate(() => { p.emit('data', Buffer.from(answer.slice(0, half))); p.emit('data', Buffer.from(answer.slice(half))); });
  }

  _command(c) {
    const om = this.id === '022' || this.id === '024';
    const cw = this.mode === '3' || this.mode === '7';
    const hz = (n) => String(n).padStart(11, '0');
    if (c === 'ID') return `ID${this.id}`;
    if (c === 'FR') return `FR${this.vfo}`;
    if (c === 'FA') return `FA${hz(this.freqHz)}`;
    if (c === 'FB') return `FB${hz(this.vfoB)}`;
    if (c === 'IF' && !om) return `IF${hz(this.vfo === '1' ? this.vfoB : this.freqHz)}     +000000000${this.transmitting ? 1 : 0}${this.mode}${this.vfo}000000`.padEnd(37, '0').slice(0, 37);
    if (c === 'MD' && !om) return `MD${this.mode}`;
    if (c === 'OM0' && om) return `OM0${this.mode}`;
    if (c === 'KY') return `KY${this.full ? 1 : 0}`;
    if (c === 'SD') return `SD${this.delay}`;
    if (c === 'VX') return `VX${cw && !om ? this.breakIn : this.vox}`;
    if (c === 'BI' && om) return `BI${cw ? this.breakIn : 0}`;
    if (c === 'PB' && !om) return this.voiceUnit ? `PB${this.playing}000` : '?';
    if (c === 'PB1' && om) return this.list === '1' ? `PB1${this.playing || 1}${this.playing ? 5 : 0}000` : '?';

    this.log.push(c);
    let m;
    if ((m = c.match(/^KS(\d{3})$/))) this.wpm = Number(m[1]);
    else if (c === 'KY0' && !['019', '020'].includes(this.id)) this.sent.push('<STOP>');
    else if ((m = c.match(/^KY (.{24})$/))) {
      if (!cw || this.full) return '?';
      this.sent.push(m[1].trim() ? m[1].trimEnd() : '<STOP>');
    } else if ((m = c.match(/^VX(\d)$/))) { if (cw && !om) this.breakIn = m[1]; else this.vox = m[1]; }
    else if ((m = c.match(/^BI(\d)$/)) && om && cw) this.breakIn = m[1];
    else if ((m = c.match(/^SD(\d{4})$/))) this.delay = m[1];
    else if (/^TX[012]?$/.test(c)) { this.transmitting = true; this.ptt.push(c); }
    else if (c === 'RX') { this.transmitting = false; this.ptt.push(c); }
    else if ((m = c.match(/^PB0([01])$/)) && om) this.list = m[1];
    else if ((m = c.match(/^PB1(\d)(\d)$/)) && om && this.list === '1') this._play(m[2] === '5' ? Number(m[1]) : 0);
    else if ((m = c.match(/^PB(\d)$/)) && !om && this.voiceUnit) this._play(Number(m[1]));
    else return '?';
    return null; // settings are not answered
  }

  _play(n) {
    clearTimeout(this.voiceTimer);
    this.playing = n;
    if (n) this.voiceTimer = setTimeout(() => { this.playing = 0; }, this.voiceMs);
  }
}

module.exports = { FakeKenwood };
