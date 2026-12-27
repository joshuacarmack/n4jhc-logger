'use strict';
// A pretend IC-7300 on the other end of a serial port, for tests and demos.
const { EventEmitter } = require('node:events');
const civ = require('../src/rig/civ');

class FakeIc7300 extends EventEmitter {
  constructor({ address = 0x94, freqHz = 14025000, mode = 0x03, echo = true } = {}) {
    super();
    this.address = address;
    this.freqHz = freqHz;
    this.mode = mode;
    this.echo = echo;
    this.parser = new civ.FrameParser();
    this.sent = []; // CW text keyed
    this.voice = []; // voice memories played
    this.wpmLevel = null;
    this.breakIn = 0x00; // off, as a radio fresh out of the box
    this.ptt = []; // transmit on (true) / off (false), in order
    this.transmitting = false;
    this.filter = 0x02;
    this.usbOutput = 0x00; // 00 AF, 01 IF
    this.notch = 0x00; // manual notch
    this.refuseFor = 0; // answer this many setting commands with "no"
  }

  // The object the rig code gets as its serial port.
  port() {
    const radio = this;
    const p = new EventEmitter();
    p.write = (buf) => { if (radio.echo) setImmediate(() => p.emit('data', Buffer.from(buf))); setImmediate(() => radio._handle(buf, p)); return true; };
    p.close = (cb) => { setImmediate(() => { p.emit('close'); cb && cb(); }); };
    return p;
  }

  _reply(p, cmd, sub, data) {
    setImmediate(() => p.emit('data', civ.frame(0xe0, this.address, cmd, sub, data)));
  }

  _handle(buf, p) {
    for (const f of this.parser.push(buf)) {
      if (f.to !== this.address) continue;
      switch (f.cmd) {
        case 0x03: this._reply(p, 0x03, null, civ.encodeFreq(this.freqHz)); break;
        case 0x04: this._reply(p, 0x04, null, [this.mode, this.filter]); break;
        case 0x05: this.freqHz = civ.decodeFreq(f.data); this._reply(p, civ.OK); break;
        case 0x06: [this.mode, this.filter] = f.data; this._reply(p, civ.OK); break;
        case 0x1a:
          if (f.data[0] !== 0x05 || f.data[1] !== 0x00 || f.data[2] !== 0x59) { this._reply(p, civ.NG); break; }
          if (f.data.length === 3) this._reply(p, 0x1a, 0x05, [0x00, 0x59, this.usbOutput]);
          else if (this.refuseFor > 0) { this.refuseFor--; this._reply(p, civ.NG); }
          else { this.usbOutput = f.data[3]; this._reply(p, civ.OK); }
          break;
        case 0x14: this.wpmLevel = [...f.data.subarray(1)]; this._reply(p, civ.OK); break;
        case 0x17:
          if (f.data[0] === 0xff) { this.sent.push('<STOP>'); this._reply(p, civ.OK); }
          else if (this.mode !== 0x03 && this.mode !== 0x07) this._reply(p, civ.NG);
          else { this.sent.push(f.data.toString('ascii')); this._reply(p, civ.OK); }
          break;
        case 0x28: this.voice.push(f.data[1]); this._reply(p, civ.OK); break;
        case 0x1c:
          if (f.data[0] !== 0x00) { this._reply(p, civ.NG); break; }
          if (f.data.length > 1) { this.transmitting = f.data[1] === 0x01; this.ptt.push(this.transmitting); this._reply(p, civ.OK); } else this._reply(p, 0x1c, 0x00, [this.transmitting ? 1 : 0]);
          break;
        case 0x16:
          if (f.data[0] === 0x48 && f.data.length === 1) { this._reply(p, 0x16, 0x48, [this.notch]); break; }
          if (f.data[0] !== 0x47) { this._reply(p, civ.NG); break; }
          if (f.data.length > 1) { this.breakIn = f.data[1]; this._reply(p, civ.OK); } else this._reply(p, 0x16, 0x47, [this.breakIn]);
          break;
        default: this._reply(p, civ.NG);
      }
    }
  }
}

module.exports = { FakeIc7300 };
