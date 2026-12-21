'use strict';

// Natural-sounding voices for the voice keyer: Piper neural voices run by
// sherpa-onnx on this computer's CPU, with no internet once downloaded.
// Each voice is downloaded once (about 65 MB, from the sherpa-onnx releases on
// GitHub) into the logger's data folder, so do it at home before Field Day.

const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';

// Voices that read call signs and exchanges clearly. id is the Piper voice name.
const CATALOG = [
  { id: 'en_US-ryan-medium', name: 'Ryan', desc: 'US man, clear and steady' },
  { id: 'en_US-lessac-medium', name: 'Lessac', desc: 'US woman, clear' },
  { id: 'en_US-joe-medium', name: 'Joe', desc: 'US man' },
  { id: 'en_US-john-medium', name: 'John', desc: 'US man, deeper' },
  { id: 'en_US-bryce-medium', name: 'Bryce', desc: 'US man, younger' },
  { id: 'en_US-norman-medium', name: 'Norman', desc: 'US man, older' },
  { id: 'en_US-amy-medium', name: 'Amy', desc: 'US woman' },
  { id: 'en_US-kristin-medium', name: 'Kristin', desc: 'US woman' },
  { id: 'en_US-hfc_female-medium', name: 'HFC Female', desc: 'US woman' },
  { id: 'en_US-hfc_male-medium', name: 'HFC Male', desc: 'US man' },
  { id: 'en_GB-alan-medium', name: 'Alan', desc: 'British man' },
];
const SIZE_MB = 67;
const PREFIX = 'neural:';

// In the app the download runs in an Electron utility process (it can load
// code from inside the app's archive); elsewhere in a worker thread.
function startWorker(job) {
  const script = path.join(__dirname, 'voice-download-worker.js');
  if (process.versions.electron && process.type === 'browser') {
    const { utilityProcess } = require('electron');
    const child = utilityProcess.fork(script, [JSON.stringify(job)], { serviceName: 'Voice download' });
    let finished = false;
    const relay = { on: (ev, fn) => {
      if (ev === 'message') child.on('message', (m) => { if (m && (m.type === 'done' || m.type === 'error')) finished = true; fn(m); });
      if (ev === 'error') child.on('exit', (code) => { if (!finished) fn(new Error(`Voice download stopped (code ${code})`)); });
      return relay;
    } };
    return relay;
  }
  return new Worker(script, { workerData: job });
}

function catalogEntry(id) { return CATALOG.find((v) => v.id === id) || null; }

// sherpa-onnx is a native module; if it can't load here, neural voices are off.
let sherpa;
function loadSherpa() {
  if (sherpa === undefined) {
    try { sherpa = require('sherpa-onnx-node'); } catch { sherpa = null; }
  }
  return sherpa;
}

// 16-bit mono WAV from float samples, peak-normalized so every voice drives
// the radio at the same level.
function floatToWav(samples, sampleRate, peak = 0.89) {
  let max = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > max) max = a; }
  const gain = max > 0 ? peak / max : 1;
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain * 32767))), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

class NeuralVoices {
  constructor({ dir, baseUrl = BASE, sherpaModule }) {
    this.dir = dir;
    this.baseUrl = baseUrl;
    this.sherpaModule = sherpaModule;
    this.loaded = null; // { id, tts }
    this.downloads = new Map(); // id -> { received, total, error }
    this.name = 'neural';
  }

  get available() { return Boolean(this.sherpaModule || loadSherpa()); }

  voiceDir(id) { return path.join(this.dir, id); }

  isInstalled(id) {
    const d = this.voiceDir(id);
    return fs.existsSync(path.join(d, `${id}.onnx`)) && fs.existsSync(path.join(d, 'tokens.txt')) && fs.existsSync(path.join(d, 'espeak-ng-data'));
  }

  // Everything the setup screen shows: each voice, installed or not, and any download running.
  list() {
    return CATALOG.map((v) => {
      const dl = this.downloads.get(v.id);
      return { ...v, key: PREFIX + v.id, sizeMb: SIZE_MB, installed: this.isInstalled(v.id), download: dl ? { received: dl.received, total: dl.total, error: dl.error } : null };
    });
  }

  installedKeys() { return CATALOG.filter((v) => this.isInstalled(v.id)).map((v) => PREFIX + v.id); }

  // Download and unpack one voice in a worker thread, so the window stays responsive.
  download(id, onProgress = () => {}) {
    const v = catalogEntry(id);
    if (!v) return Promise.reject(new Error('Unknown voice'));
    if (this.isInstalled(id)) return Promise.resolve(true);
    const running = this.downloads.get(id);
    if (running && running.promise) return running.promise;
    const state = { received: 0, total: SIZE_MB * 1e6, error: null };
    this.downloads.set(id, state);
    fs.mkdirSync(this.dir, { recursive: true });
    const promise = new Promise((resolve, reject) => {
      const job = { url: `${this.baseUrl}/vits-piper-${id}.tar.bz2`, id, dir: this.dir };
      const worker = startWorker(job);
      worker.on('message', (m) => {
        if (m.type === 'progress') { state.received = m.received; if (m.total) state.total = m.total; onProgress({ ...state }); }
        if (m.type === 'done') { this.downloads.delete(id); onProgress({ done: true }); resolve(true); }
        if (m.type === 'error') { state.error = m.error; state.promise = null; onProgress({ ...state }); reject(new Error(m.error)); }
      });
      worker.on('error', (err) => { state.error = err.message; state.promise = null; onProgress({ ...state }); reject(err); });
    });
    state.promise = promise;
    promise.catch(() => {});
    return promise;
  }

  remove(id) {
    if (!catalogEntry(id)) throw new Error('Unknown voice');
    if (this.loaded && this.loaded.id === id) this.loaded = null;
    fs.rmSync(this.voiceDir(id), { recursive: true, force: true });
    this.downloads.delete(id);
    return true;
  }

  async _tts(id) {
    if (this.loaded && this.loaded.id === id) return this.loaded.tts;
    const lib = this.sherpaModule || loadSherpa();
    if (!lib) throw new Error('Natural voices are not available on this computer');
    if (!this.isInstalled(id)) throw new Error(`The ${catalogEntry(id)?.name || id} voice isn't downloaded on this station`);
    const d = this.voiceDir(id);
    const config = {
      model: { vits: { model: path.join(d, `${id}.onnx`), tokens: path.join(d, 'tokens.txt'), dataDir: path.join(d, 'espeak-ng-data') }, numThreads: 2, provider: 'cpu', debug: false },
      maxNumSentences: 1,
    };
    const tts = lib.OfflineTts.createAsync ? await lib.OfflineTts.createAsync(config) : new lib.OfflineTts(config);
    this.loaded = { id, tts };
    return tts;
  }

  // Engine interface used by the Synthesizer: voice is "neural:<id>", rate -10..10.
  async render(text, { voice, rate }, file) {
    const id = String(voice || '').replace(PREFIX, '');
    const tts = await this._tts(id);
    const speed = Math.max(0.6, Math.min(1.6, 1 + (Number(rate) || 0) * 0.05));
    const req = { text, sid: 0, speed, enableExternalBuffer: false };
    const audio = tts.generateAsync ? await tts.generateAsync(req) : tts.generate(req);
    if (!audio || !audio.samples || !audio.samples.length) throw new Error('The voice made no sound');
    fs.writeFileSync(file, floatToWav(audio.samples, audio.sampleRate));
  }

  async voices() { return this.installedKeys(); }

  close() { this.loaded = null; }
}

function isNeuralVoice(voice) { return String(voice || '').startsWith(PREFIX); }

module.exports = { NeuralVoices, CATALOG, PREFIX, isNeuralVoice, floatToWav, catalogEntry };
