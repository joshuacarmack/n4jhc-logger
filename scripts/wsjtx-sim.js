'use strict';

// Pretend to be WSJT-X: sends a heartbeat, a status and some logged Field Day
// contacts to the logger over UDP. For rehearsals without a radio.
//   node scripts/wsjtx-sim.js [port] [count] [host]
// Defaults: port 2237, 3 contacts, 127.0.0.1.

const dgram = require('node:dgram');
const W = require('../src/rig/wsjtx');

const port = Number(process.argv[2]) || 2237;
const count = Number(process.argv[3]) || 3;
const host = process.argv[4] || '127.0.0.1';

const CALLS = ['K4ABC', 'W1XYZ', 'N0AA', 'KD9QRS', 'W7FT', 'AA5BB', 'VE3ZZ', 'K6DIG'];
const EXCH = ['3A TN', '1D CT', '2B KS', '1E IL', '5A WWA', '1D STX', '2A ONE', '1B SCV'];

const sock = dgram.createSocket('udp4');
const send = (buf) => new Promise((r) => sock.send(buf, port, host, r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dialHz = 14074000;
  await send(W.encodeHeartbeat({ version: '2.7.0' }));
  await send(W.encodeStatus({ dialHz, mode: 'FT8', specialOp: W.FIELD_DAY_OP }));
  for (let i = 0; i < count; i++) {
    const call = CALLS[i % CALLS.length];
    const exch = EXCH[i % EXCH.length];
    const timeOn = Date.now() - 45000;
    const freqHz = dialHz + 1200 + i * 150;
    await send(W.encodeQsoLogged({ call, freqHz, mode: 'FT8', timeOn, timeOff: Date.now(), exchRcvd: exch, exchSent: '3A TN' }));
    const [cls, sec] = exch.split(' ');
    const d = new Date(timeOn).toISOString();
    const adif = `<call:${call.length}>${call} <mode:3>FT8 <qso_date:8>${d.slice(0, 10).replace(/-/g, '')} <time_on:6>${d.slice(11, 19).replace(/:/g, '')} <freq:9>${(freqHz / 1e6).toFixed(6)} <class:${cls.length}>${cls} <arrl_sect:${sec.length}>${sec} <eor>`;
    await send(W.encodeLoggedAdif({ adif }));
    console.log(`sent ${call} ${exch}`);
    await sleep(400);
  }
  sock.close();
})();
