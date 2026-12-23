// Decodes CW away from the window's own thread, so typing never waits for it.
/* global importScripts, CwDecoding */
importScripts('../core/morse.js', '../core/cw-decoder.js');

const BLOCK_MS = 100;
const WIDE = { rate: CwDecoding.WIDE_RATE, lowHz: 3500, highHz: 20500, maxSignals: 30 };
const wide = self.name === 'wide'; // the radio's 12 kHz IF signal instead of its sound
const decoder = new CwDecoding.CwDecoder(wide ? WIDE : {});
let sections = [];
let muted = false;
let before = null;
let busy = 0;

function onAudio(e) {
  const samples = e.data;
  const started = performance.now();
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (!muted) decoder.push(samples);
  const signals = decoder.signals().map((s) => {
    const text = s.text.slice(0, s.text.lastIndexOf(' ') + 1); // whole words only, or W1XY comes before W1XYZ
    return { ...s, calls: CwDecoding.findCalls(text), caller: CwDecoding.findCaller(text.slice(-80)), exchange: CwDecoding.findExchange(text.slice(-60), sections) };
  });
  self.postMessage({ peak, signals });
  // A slow computer on a busy band: follow fewer signals rather than fall behind.
  busy += ((performance.now() - started) / BLOCK_MS - busy) * 0.02;
  if (busy > 0.7 && decoder.maxSignals > 6) { decoder.maxSignals = Math.max(6, Math.min(decoder.maxSignals, decoder.channels.length) - 3); decoder.channels.length = Math.min(decoder.channels.length, decoder.maxSignals); busy = 0.4; }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.audio) m.audio.onmessage = onAudio;
  if (m.sections) sections = m.sections;
  if (m.profile === 'before') before = decoder.profile();
  if (m.profile === 'after') {
    const after = decoder.profile();
    self.postMessage({ direction: before && after ? CwDecoding.ifDirection(before, after, m.hz) : 0 });
  }
  if (m.reset) decoder.reset();
  if (m.muted !== undefined && m.muted !== muted) {
    muted = m.muted;
    if (muted) decoder.pause();
  }
};
