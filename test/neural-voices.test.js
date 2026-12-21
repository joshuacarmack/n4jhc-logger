'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { NeuralVoices, CATALOG, floatToWav, isNeuralVoice } = require('../src/rig/neural-voices');
const { Synthesizer, wavDurationMs } = require('../src/rig/speech');

const FIXTURE = path.join(__dirname, 'fixtures', 'vits-piper-en_US-ryan-medium.tar.bz2');

// Serves the fixture voice archive; anything else is a 404.
function server() {
  const srv = http.createServer((req, res) => {
    if (!req.url.endsWith('/vits-piper-en_US-ryan-medium.tar.bz2')) { res.writeHead(404); res.end(); return; }
    const body = fs.readFileSync(FIXTURE);
    res.writeHead(200, { 'content-length': body.length });
    res.end(body);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// Stand-in for sherpa-onnx: half a second of a 440 Hz tone at any level.
const fakeSherpa = {
  OfflineTts: class {
    constructor(config) { this.config = config; }
    generate(req) {
      this.req = req;
      const rate = 22050;
      const samples = new Float32Array(rate / 2 / req.speed);
      for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / rate);
      return { samples, sampleRate: rate };
    }
  },
};

test('makes a normalized 16-bit WAV from float samples', () => {
  const wav = floatToWav(new Float32Array([0, 0.1, -0.25, 0.05]), 22050);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.length, 44 + 8);
  // The loudest sample is brought to the same peak whatever the voice's level.
  assert.equal(Math.abs(wav.readInt16LE(44 + 4)), Math.round(0.89 * 32767));
  assert.equal(wavDurationMs(floatToWav(new Float32Array(11025), 22050)), 500);
});

test('lists the catalog and tells natural voices apart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-nv-'));
  try {
    const nv = new NeuralVoices({ dir, sherpaModule: fakeSherpa });
    const list = nv.list();
    assert.equal(list.length, CATALOG.length);
    assert.ok(list.every((v) => !v.installed && v.key.startsWith('neural:')));
    assert.equal(isNeuralVoice('neural:en_US-ryan-medium'), true);
    assert.equal(isNeuralVoice('Microsoft David Desktop'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('downloads and unpacks a voice, then speaks with it', async () => {
  const srv = await server();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-nv-'));
  try {
    const nv = new NeuralVoices({ dir, baseUrl: `http://127.0.0.1:${srv.address().port}`, sherpaModule: fakeSherpa });
    const progress = [];
    await nv.download('en_US-ryan-medium', (p) => progress.push(p));
    assert.equal(nv.isInstalled('en_US-ryan-medium'), true);
    // Only what the voice needs is kept.
    assert.deepEqual(fs.readdirSync(path.join(dir, 'en_US-ryan-medium')).sort(), ['en_US-ryan-medium.onnx', 'espeak-ng-data', 'tokens.txt']);
    assert.ok(progress.at(-1).done);
    assert.deepEqual(await nv.voices(), ['neural:en_US-ryan-medium']);

    const synth = new Synthesizer({ cacheDir: path.join(dir, 'cache'), engine: null, neural: nv });
    assert.equal(synth.available, true);
    const clip = await synth.synthesize('Kilo Echo Four', { voice: 'neural:en_US-ryan-medium', rate: 0 });
    assert.equal(clip.durationMs, 500);
    assert.equal(nv.loaded.tts.req.enableExternalBuffer, false, 'Electron needs copied buffers');
    assert.ok(nv.loaded.tts.config.model.vits.model.endsWith('en_US-ryan-medium.onnx'));
    // Faster speed makes it shorter.
    assert.equal((await synth.synthesize('Kilo Echo Four', { voice: 'neural:en_US-ryan-medium', rate: 10 })).durationMs, 333);
    await assert.rejects(synth.synthesize('Hello', { voice: 'neural:en_US-amy-medium' }), /isn't downloaded/);
    await assert.rejects(synth.synthesize('Hello', { voice: 'Some OS voice' }), /No text to speech/);

    // A voice the server doesn't have reports the error and leaves nothing behind.
    await assert.rejects(nv.download('en_US-amy-medium'), /HTTP 404/);
    assert.equal(nv.list().find((v) => v.id === 'en_US-amy-medium').download.error, 'Download failed (HTTP 404)');
    assert.equal(fs.existsSync(path.join(dir, 'en_US-amy-medium.part')), false);

    nv.remove('en_US-ryan-medium');
    assert.equal(nv.isInstalled('en_US-ryan-medium'), false);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
