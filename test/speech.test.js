'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spellCall, spellClass, spellSection, spokenText, wavDurationMs, Synthesizer } = require('../src/rig/speech');
const { DEFAULT_MACROS } = require('../src/rig/macros');
const { IcomRig } = require('../src/rig/icom');
const { FakeIc7300 } = require('./fake-ic7300');

// A mono 16-bit PCM WAV of the given length.
function wav(ms, rate = 22050) {
  const data = Buffer.alloc(Math.round((rate * ms) / 1000) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const ctx = { myCall: 'W4TRC', myClass: '3A', mySection: 'TN', call: 'KE4ABC', operator: 'N4JHC' };

test('spells calls phonetically, or as letters', () => {
  assert.equal(spellCall('n4jhc'), 'November Four Juliett Hotel Charlie');
  assert.equal(spellCall('N4JHC', false), 'N Four J H C');
  assert.equal(spellCall('W4TRC/9'), 'Whiskey Four Tango Romeo Charlie stroke Nine');
  assert.equal(spellCall('K4?'), 'Kilo Four?');
  assert.equal(spellCall(''), '');
});

test('says the class and section the way operators do', () => {
  assert.equal(spellClass('3A'), '3 Alpha');
  assert.equal(spellClass('12F'), '12 Foxtrot');
  assert.equal(spellClass('1H'), '1 Hotel');
  assert.equal(spellSection('TN'), 'Tennessee');
  assert.equal(spellSection('EPA'), 'Eastern Pennsylvania');
  assert.equal(spellSection('MDC'), 'Maryland DC');
  assert.equal(spellSection('TN', { sayNames: false }), 'Tango November');
  assert.equal(spellSection('DX'), 'Delta X-ray');
});

test('fills the default phone messages', () => {
  const say = (n, c = ctx, o) => spokenText(DEFAULT_MACROS[n - 1].say, c, o);
  assert.equal(say(1), 'CQ Field Day, CQ Field Day, Whiskey Four Tango Romeo Charlie, Whiskey Four Tango Romeo Charlie, Field Day.');
  assert.equal(say(2), '3 Alpha, Tennessee.');
  assert.equal(say(6), 'Kilo Echo Four Alpha Bravo Charlie, you are 3 Alpha, Tennessee.');
  assert.equal(say(5, { ...ctx, call: 'K4?' }), 'Kilo Four?');
  assert.equal(say(6, ctx, { phonetic: false, sectionNames: false }), 'K E Four A B C, you are 3 A, T N.');
  // An empty call doesn't leave a stray comma at the front.
  assert.equal(say(6, { ...ctx, call: '' }), 'you are 3 Alpha, Tennessee.');
  for (const m of DEFAULT_MACROS) assert.ok(m.say, `${m.key} has spoken text`);
});

test('reads a WAV file length from its header', () => {
  assert.equal(wavDurationMs(wav(1500)), 1500);
  assert.equal(wavDurationMs(wav(250, 16000)), 250);
  assert.equal(wavDurationMs(Buffer.from('not a wav')), null);
  // Size left at 0 by a streaming writer: use the rest of the file.
  const b = wav(800); b.writeUInt32LE(0, 40);
  assert.equal(wavDurationMs(b), 800);
});

test('renders once per text, voice and speed, then plays from the cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-voice-'));
  const calls = [];
  const engine = {
    name: 'fake',
    voices: async () => ['Test Voice'],
    render: async (text, opts, file) => { calls.push([text, opts.voice, opts.rate]); fs.writeFileSync(file, wav(100 * text.split(' ').length)); },
    close() {},
  };
  try {
    const synth = new Synthesizer({ cacheDir: dir, engine, maxFiles: 3 });
    const a = await synth.synthesize('CQ Field Day', { voice: 'Test Voice', rate: 0 });
    assert.equal(a.durationMs, 300);
    assert.ok(a.audio.length > 44);
    // Same words at once, or later: rendered only once.
    await Promise.all([synth.synthesize('CQ Field Day', { voice: 'Test Voice' }), synth.synthesize('CQ Field Day', { voice: 'Test Voice' })]);
    assert.equal(calls.length, 1);
    await synth.synthesize('CQ Field Day', { voice: 'Test Voice', rate: 2 });
    assert.equal(calls.length, 2);
    for (const t of ['one', 'two', 'three', 'four']) await synth.synthesize(t);
    assert.ok(fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).length <= 3, 'old files are pruned');
    assert.deepEqual(await synth.voices(), ['Test Voice']);
    await assert.rejects(synth.synthesize('  '), /empty/);
    const silent = new Synthesizer({ cacheDir: dir, engine: { ...engine, render: async (t, o, f) => fs.writeFileSync(f, Buffer.alloc(10)) } });
    await assert.rejects(silent.synthesize('nothing here'), /no sound/);
    assert.equal(new Synthesizer({ cacheDir: dir, engine: null }).available, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('keys and unkeys the IC-7300 over CI-V', async () => {
  const radio = new FakeIc7300({ mode: 0x01 });
  const rig = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio.port() });
  await rig.open();
  assert.equal(await rig.ptt(true), true);
  assert.equal(radio.transmitting, true);
  assert.equal(rig.transmitting, true);
  // Stop unkeys too.
  await rig.stopAll();
  assert.equal(radio.transmitting, false);
  assert.deepEqual(radio.ptt, [true, false]);
  await rig.close();
});
