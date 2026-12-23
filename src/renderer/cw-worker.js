// Decodes CW away from the window's own thread, so typing never waits for it.
/* global importScripts, CwDecoding */
importScripts('../core/morse.js', '../core/cw-decoder.js');

const decoder = new CwDecoding.CwDecoder();
let sections = [];
let muted = false;

function onAudio(e) {
  const samples = e.data;
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (!muted) decoder.push(samples);
  const signals = decoder.signals().map((s) => {
    const text = s.text.slice(0, s.text.lastIndexOf(' ') + 1); // whole words only, or W1XY comes before W1XYZ
    return { ...s, calls: CwDecoding.findCalls(text), exchange: CwDecoding.findExchange(text.slice(-60), sections) };
  });
  self.postMessage({ peak, signals });
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.audio) m.audio.onmessage = onAudio;
  if (m.sections) sections = m.sections;
  if (m.reset) decoder.reset();
  if (m.muted !== undefined && m.muted !== muted) {
    muted = m.muted;
    if (muted) decoder.pause();
  }
};
