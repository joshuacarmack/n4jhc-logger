'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { CwDecoder, findCalls, findCaller, findExchange, isCall, ifDirection, WIDE_RATE } = require('../src/core/cw-decoder');
const { makeAudio } = require('./cw-audio');

const TEXT = 'CQ FD CQ FD DE K4ABC K4ABC FD W1XYZ 3A TN R 2F EMA TU K4ABC';

function decode(options) {
  const d = new CwDecoder();
  const audio = makeAudio(options);
  for (let i = 0; i < audio.length; i += 800) d.push(audio.subarray(i, i + 800));
  return d.signals();
}
const read = (s) => (s.text + s.tail).trim();

// Share of characters wrong, by edit distance.
function errors(want, got) {
  let prev = [...Array(got.length + 1).keys()];
  for (let i = 1; i <= want.length; i++) {
    const row = [i];
    for (let j = 1; j <= got.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (want[i - 1] === got[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[got.length] / want.length;
}

test('reads clear CW from 10 to 35 WPM without being told the speed', () => {
  for (const wpm of [10, 18, 25, 35]) {
    const [s, ...rest] = decode({ signals: [{ text: TEXT, wpm, hz: 612, amp: 0.3, at: 1 }], seconds: 730 / wpm + 4, noise: 0.1 });
    assert.equal(rest.length, 0);
    assert.equal(read(s), TEXT, `${wpm} WPM`);
    assert.ok(Math.abs(s.pitch - 612) < 12);
    assert.ok(Math.abs(s.wpm / wpm - 1) < 0.15, `${s.wpm} for ${wpm} WPM`);
  }
});

test('copes with a rough fist and a weak signal', () => {
  const [rough] = decode({ signals: [{ text: TEXT, wpm: 20, hz: 700, amp: 0.2, at: 1, sloppy: 0.15 }], seconds: 40, noise: 0.1, seed: 5 });
  assert.ok(errors(TEXT, read(rough)) < 0.06, read(rough));
  const [weak] = decode({ signals: [{ text: TEXT, wpm: 22, hz: 700, amp: 0.07, at: 1 }], seconds: 38, noise: 0.1, seed: 6 });
  assert.ok(errors(TEXT, read(weak)) < 0.08, read(weak));
});

test('reads several signals at once and keeps them apart', () => {
  const mix = [[500, 18, 0.08], [650, 25, 0.3], [820, 30, 0.1], [1100, 22, 0.15], [1500, 28, 0.4], [2100, 19, 0.1]];
  const text = (i) => TEXT.replace(/K4ABC/g, `K${i}AB${'CDEFGH'[i]}`);
  const signals = mix.map(([hz, wpm, amp], i) => ({ hz, wpm, amp, at: 1 + i * 0.4, text: text(i) }));
  const heard = decode({ signals, seconds: 46, noise: 0.1 });
  assert.equal(heard.length, mix.length);
  heard.forEach((s, i) => {
    assert.ok(errors(text(i), read(s)) < 0.08, read(s));
    assert.ok(findCalls(read(s)).some((c) => c.call === `K${i}AB${'CDEFGH'[i]}` && c.sure));
  });
});

test('prints next to nothing from noise', () => {
  assert.ok(decode({ signals: [], seconds: 60, noise: 0.1, seed: 3 }).length <= 1);
  assert.equal(decode({ signals: [], seconds: 10, noise: 0 }).length, 0);
});

test('a pause while we transmit splits the words around it', () => {
  const d = new CwDecoder();
  const one = (text) => makeAudio({ signals: [{ text, wpm: 25, hz: 600, amp: 0.3, at: 1 }], seconds: 5, noise: 0.05 });
  d.push(one('W1XYZ'));
  d.pause();
  d.push(one('3A TN'));
  assert.equal(read(d.signals()[0]), 'W1XYZ 3A TN');
  d.reset();
  assert.equal(d.signals().length, 0);
});

test('finds calls, and says which are sure', () => {
  for (const c of ['W4TRC', 'N4JHC', 'K1A', 'VE3ABC', '2E0XYZ', 'W1XYZ/4', 'VP2E/K4ABC', 'AA4TE/QRP']) assert.ok(isCall(c), c);
  for (const c of ['3A', 'TN', '5NN', 'FD', '2F', 'CQ', '1234', 'EE5E5E5']) assert.ok(!isCall(c), c);
  assert.deepEqual(findCalls('CQ FD K4ABC W1XYZ N4JHC N4JHC'), [{ call: 'K4ABC', sure: true }, { call: 'W1XYZ', sure: false }, { call: 'N4JHC', sure: true }]);
});

test('finds the last class and section', () => {
  assert.deepEqual(findExchange('K4ABC 3A TN R 2F EMA TU', ['TN', 'EMA']), { class: '2F', section: 'EMA' });
  assert.equal(findExchange('R 3A XX 5Z TN', ['TN']), null);
});

test('knows who is calling CQ, and who is only being worked', () => {
  assert.equal(findCaller('CQ FD K4ABC K4ABC FD'), 'K4ABC');
  assert.equal(findCaller('CQ CQ DE W1XYZ W1XYZ K'), 'W1XYZ');
  assert.equal(findCaller('CQ FD K4ABC FD N4JHC 2F EMA'), 'K4ABC');
  assert.equal(findCaller('N4JHC 3A TN R 2F EMA'), null);
  assert.equal(findCaller('CQ FD'), null);
});

// A made-up band in the radio's 12 kHz IF signal, with the radio on `dial`.
const BAND = [[-4200, 20, 'K1AAA'], [-1500, 26, 'W2BBB'], [300, 18, 'VE3CCC'], [2100, 30, 'N4DDD'], [4400, 23, 'K5EEE']];
function wide(dial, flipped, seconds) {
  const signals = BAND.map(([at, wpm, c], i) => ({ hz: 12000 + (flipped ? -1 : 1) * (at - dial), wpm, amp: 0.1 + 0.05 * i, at: 0.2 * i, text: Array(4).fill(`CQ FD ${c} ${c} FD`).join('  ') }));
  const d = new CwDecoder({ rate: WIDE_RATE, lowHz: 3500, highHz: 20500, maxSignals: 30 });
  d.push(makeAudio({ signals, seconds, noise: 0.05, rate: WIDE_RATE, seed: dial + 9 }));
  return d;
}

test('wide scan: finds the callers across the radio\'s IF signal', () => {
  const heard = wide(0, false, 14).signals();
  assert.deepEqual(heard.map((s) => findCaller(s.text.slice(0, s.text.lastIndexOf(' ')))), BAND.map((b) => b[2]));
  heard.forEach((s, i) => assert.ok(Math.abs(s.pitch - 12000 - BAND[i][0]) < 12, `${s.pitch}`));
});

test('wide scan: tells which way the IF signal runs from tuning a little', () => {
  for (const flipped of [false, true]) assert.equal(ifDirection(wide(0, flipped, 3).profile(), wide(250, flipped, 3).profile(), 250), flipped ? -1 : 1);
  // The radio didn't move, or there is nothing to go by.
  assert.equal(ifDirection(wide(0, false, 3).profile(), wide(0, false, 3).profile(), 250), 0);
  const empty = new Float64Array(1000);
  assert.equal(ifDirection(empty, empty, 250), 0);
  assert.equal(new CwDecoder().profile(), null);
});
