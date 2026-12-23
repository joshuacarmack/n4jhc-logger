'use strict';

// CW decoder and skimmer: turns the radio's receive audio into text, for every
// CW signal inside the receive passband at once. Pure signal processing with no
// I/O, so it can be tested with made-up audio. It only listens: nothing here
// can send or log.
//
// How it works:
//   1. A spectrum every 5 ms (40 ms window), so each signal has its own bins.
//   2. Each signal found gets a channel. For every 5 ms the channel works out
//      how much more likely "key down" is than "key up", given its strength
//      and the noise around it.
//   3. A Viterbi search finds the most likely run of Morse characters for that
//      evidence, allowing for sloppy timing. Noise that isn't more likely to be
//      Morse than silence prints nothing.
//   4. The sending speed is the one whose best reading explains the last few
//      seconds best, checked again every second.
(function () {
  const { MORSE } = typeof module !== 'undefined' ? require('./morse') : globalThis.CwMorse;

  const RATE = 8000; // audio samples per second; WIDE_RATE for the radio's 12 kHz IF signal
  const WIDE_RATE = 64000;
  const FFT = 512; // 15.6 Hz per bin
  const WINDOW = 320; // 40 ms
  const HOP = 40; // 5 ms
  const FPS = RATE / HOP;
  const BIN_HZ = RATE / FFT;
  const KEEP = 2048; // spectra kept, about 10 s
  const LOOKAHEAD = 30; // frames a channel runs behind, to see how strong the next marks are
  const STEP = 50; // frames between housekeeping: new signals, noise, speeds
  const SEARCH = Math.round(4 * FPS); // how far back the speed is judged on
  const EVIDENCE = 0.25; // neighbouring frames overlap, so each counts for less
  const STRONG = 16; // power over noise beyond this adds no more certainty
  const PEAK = 0.65; // the strongest moment of a mark reads high by about this much
  const MIN_WPM = 9;
  const MAX_WPM = 48;

  const UNITS = []; // dot lengths to try, in frames
  for (let wpm = MIN_WPM; wpm <= MAX_WPM * 1.01; wpm *= 1.12) UNITS.push((1.2 / wpm) * FPS);

  // Every character as a path of dots and dashes in one tree, parents first.
  const TREE = (() => {
    const nodes = [{ parent: -1, dash: 0, ch: '' }];
    const byCode = new Map([['', 0]]);
    const add = (code) => {
      if (byCode.has(code)) return byCode.get(code);
      const parent = add(code.slice(0, -1));
      nodes.push({ parent, dash: code.endsWith('-') ? 1 : 0, ch: '' });
      byCode.set(code, nodes.length - 1);
      return nodes.length - 1;
    };
    for (const [ch, code] of Object.entries(MORSE)) if (/[A-Z0-9/?.,=+-]/.test(ch)) nodes[add(code)].ch = ch;
    return nodes;
  })();
  const N = TREE.length;
  const PARENT = Int16Array.from(TREE, (n) => n.parent);
  const DASH = Uint8Array.from(TREE, (n) => n.dash);
  // Letters, digits, / and ? are what gets sent; other punctuation is rare.
  const CHAR_COST = Float64Array.from(TREE, (n) => (!n.ch ? -Infinity : /[ET]/.test(n.ch) ? -Math.log(20) : /[A-Z0-9]/.test(n.ch) ? -Math.log(40) : /[/?]/.test(n.ch) ? -Math.log(80) : -Math.log(600)));
  const PARTIAL_COST = -Math.log(20);
  const HAS_KIDS = Uint8Array.from(TREE, (_n, i) => (TREE.some((m) => m.parent === i) ? 1 : 0));

  // How likely each length is, for something that should last `units` dots.
  function lengths(unit, units, spread, share = 1) {
    const mean = unit * units;
    const lo = Math.max(1, Math.floor(mean * Math.exp(-2.4 * spread)));
    const hi = Math.ceil(mean * Math.exp(2.4 * spread));
    const w = [];
    for (let d = lo; d <= hi; d++) w.push(Math.exp(-0.5 * (Math.log(d / mean) / spread) ** 2) / d);
    const sum = w.reduce((a, b) => a + b, 0);
    return { lo, hi, cost: Float64Array.from(w, (x) => Math.log((share * x) / sum)) };
  }

  const TIMING = UNITS.map((unit) => ({
    unit,
    dot: lengths(unit, 1, 0.26),
    dash: lengths(unit, 3, 0.22),
    gap: lengths(unit, 1, 0.32),
    charGap: lengths(unit, 3, 0.3, 0.8),
    wordFrom: Math.round(unit * 5),
    wordCost: Math.log(0.2 / unit),
  }));

  const RING = 256; // frames of search state; longer than the longest dash
  const MASK = RING - 1;
  const HIST = 4096;
  const BEAM = 25; // readings this far behind the best are not worth following

  // The Viterbi search at one sending speed.
  class Search {
    constructor(speed, t0) {
      this.speed = speed;
      this.tm = TIMING[speed];
      this.t = t0;
      this.t0 = t0;
      this.cum = new Float64Array(RING);
      this.mark = new Float64Array(N * RING).fill(-Infinity); // best score with node n's mark ending at t
      this.gap = new Float64Array(N * RING).fill(-Infinity); // ... and the gap after it ending at t
      this.markHist = new Int32Array(N * RING);
      this.gapHist = new Int32Array(N * RING);
      this.end = new Float64Array(RING).fill(-Infinity); // best score with a whole character ending at t
      this.endNode = new Int16Array(RING);
      this.start = new Float64Array(RING).fill(-Infinity); // best score ready to start a character at t
      this.startHist = new Int32Array(RING).fill(-1);
      // Characters so far, each pointing at the one before it.
      this.hCh = new Int16Array(HIST);
      this.hEnd = new Int32Array(HIST);
      this.hWord = new Uint8Array(HIST);
      this.hPrev = new Int32Array(HIST);
      this.hCount = 0;
      this.idle = 0; // score of being in a long pause
      this.idleHist = -1;
      this.start[t0 & MASK] = 0;
      this.top = 0; // best score so far
      // When each node last had a mark, or a gap, that was still in the running.
      this.markAlive = new Int32Array(N).fill(-RING);
      this.gapAlive = new Int32Array(N).fill(-RING);
    }

    _remember(node, endT, word, prev) {
      const i = this.hCount & (HIST - 1);
      this.hCh[i] = node; this.hEnd[i] = endT; this.hWord[i] = word; this.hPrev[i] = prev;
      return this.hCount++;
    }

    // Best score with node n's mark followed by a gap that ends now.
    _gapAfter(n, ti, oldest) {
      const g = this.tm.gap;
      const row = n * RING;
      const hi = Math.min(g.hi, oldest);
      let best = -Infinity;
      let from = 0;
      for (let d = g.lo; d <= hi; d++) {
        const s = row + ((ti - d) & MASK);
        const v = this.mark[s] + g.cost[d - g.lo];
        if (v > best) { best = v; from = s; }
      }
      this.gapHist[row + ti] = this.markHist[from];
      if (best > this.top - BEAM) this.gapAlive[n] = this.t;
      return best;
    }

    // One more frame of evidence: positive favours key down.
    push(llr) {
      const { tm, cum, mark, gap, markHist, gapHist, start, startHist, end, endNode } = this;
      const before = cum[this.t & MASK];
      const t = ++this.t;
      const ti = t & MASK;
      const c = before + llr;
      cum[ti] = c;
      const oldest = Math.min(t - this.t0, RING - 1);
      let bestEnd = -Infinity;
      let bestNode = 0;
      for (let n = 1; n < N; n++) {
        const len = DASH[n] ? tm.dash : tm.dot;
        const p = PARENT[n];
        const row = n * RING;
        if (p && t - this.gapAlive[p] > len.hi) {
          mark[row + ti] = -Infinity;
          if (HAS_KIDS[n]) gap[row + ti] = t - this.markAlive[n] > tm.gap.hi ? -Infinity : this._gapAfter(n, ti, oldest);
          continue;
        }
        const hi = Math.min(len.hi, oldest);
        let best = -Infinity;
        let from = 0;
        if (p === 0) {
          for (let d = len.lo; d <= hi; d++) {
            const s = (t - d) & MASK;
            const v = start[s] - cum[s] + len.cost[d - len.lo];
            if (v > best) { best = v; from = s; }
          }
          markHist[n * RING + ti] = startHist[from];
        } else {
          const from0 = p * RING;
          for (let d = len.lo; d <= hi; d++) {
            const s = (t - d) & MASK;
            const v = gap[from0 + s] - cum[s] + len.cost[d - len.lo];
            if (v > best) { best = v; from = s; }
          }
          markHist[n * RING + ti] = gapHist[from0 + from];
        }
        best += c;
        mark[row + ti] = best;
        if (best > this.top) this.top = best;
        if (best > this.top - BEAM) this.markAlive[n] = t;
        if (best + CHAR_COST[n] > bestEnd) { bestEnd = best + CHAR_COST[n]; bestNode = n; }
        if (HAS_KIDS[n]) gap[row + ti] = t - this.markAlive[n] > tm.gap.hi ? -Infinity : this._gapAfter(n, ti, oldest);
      }
      end[ti] = bestEnd;
      endNode[ti] = bestNode;

      if (tm.wordFrom <= oldest) {
        const s = (t - tm.wordFrom) & MASK;
        const v = end[s] + tm.wordCost;
        if (v > this.idle) {
          this.idle = v;
          this.idleHist = this._remember(endNode[s], t - tm.wordFrom, 1, markHist[endNode[s] * RING + s]);
        }
      }
      const g = tm.charGap;
      const hi = Math.min(g.hi, oldest);
      let best = this.idle;
      let from = -1;
      for (let d = g.lo; d <= hi; d++) {
        const s = (t - d) & MASK;
        const v = end[s] + g.cost[d - g.lo];
        if (v > best) { best = v; from = s; this._d = d; }
      }
      start[ti] = best;
      startHist[ti] = from < 0 ? this.idleHist : this._remember(endNode[from], t - this._d, 0, markHist[endNode[from] * RING + from]);
    }

    // The best reading right now: { score, hist, node, end } with node > 0
    // when the latest character isn't settled yet.
    best() {
      const out = { score: this.idle, hist: this.idleHist, node: 0, end: 0 };
      const back = Math.min(this.tm.wordFrom, this.t - this.t0, RING - 1);
      for (let d = 0; d < back; d++) {
        const i = (this.t - d) & MASK;
        if (this.end[i] > out.score) { out.score = this.end[i]; out.node = this.endNode[i]; out.hist = this.markHist[out.node * RING + i]; out.end = this.t - d; }
      }
      // Or in the middle of a character, after a mark or part way into a dash.
      // Without this, the first dot of a 2 could settle as an E.
      const recent = Math.min(back, Math.ceil(2 * this.tm.unit));
      const c = this.cum[this.t & MASK];
      const part = Math.min(this.tm.dash.lo, this.t - this.t0);
      for (let n = 1; n < N; n++) {
        const row = n * RING;
        if (HAS_KIDS[n]) {
          for (let d = 0; d < recent; d++) {
            const i = (this.t - d) & MASK;
            const v = this.mark[row + i] + PARTIAL_COST;
            if (v > out.score) { out.score = v; out.node = n; out.hist = this.markHist[row + i]; out.end = this.t - d; }
          }
        }
        if (!DASH[n]) continue;
        const from = PARENT[n] * RING;
        for (let d = 1; d <= part; d++) {
          const i = (this.t - d) & MASK;
          const v = (from ? this.gap[from + i] : this.start[i]) + c - this.cum[i] + PARTIAL_COST;
          if (v > out.score) { out.score = v; out.node = n; out.hist = from ? this.gapHist[from + i] : this.startHist[i]; out.end = this.t; }
        }
      }
      return out;
    }

    // Characters after time `since`, oldest first, from the best reading.
    read(since) {
      const b = this.best();
      const out = [];
      if (b.node) out.push({ ch: TREE[b.node].ch, end: b.end, word: false, open: true });
      for (let h = b.hist; h >= 0 && h > this.hCount - HIST; ) {
        const i = h & (HIST - 1);
        if (this.hEnd[i] <= since) break;
        out.push({ ch: TREE[this.hCh[i]].ch, end: this.hEnd[i], word: Boolean(this.hWord[i]), open: false });
        h = this.hPrev[i];
      }
      return out.reverse();
    }
  }

  // log(I0(x)), from the series used in Numerical Recipes.
  function logI0(x) {
    if (x < 3.75) {
      const y = (x / 3.75) ** 2;
      return Math.log(1 + y * (3.5156229 + y * (3.0899424 + y * (1.2067492 + y * (0.2659732 + y * (0.0360768 + y * 0.0045813))))));
    }
    const y = 3.75 / x;
    return x - 0.5 * Math.log(x) + Math.log(0.39894228 + y * (0.01328592 + y * (0.00225319 - y * 0.00157565)));
  }

  function makeFft(n) {
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
    const rev = new Uint16Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        const step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let k = 0; k < half; k++) {
            const wr = cos[k * step]; const wi = -sin[k * step];
            const a = i + k; const b = a + half;
            const xr = re[b] * wr - im[b] * wi; const xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
    };
  }

  function quantile(values, q) {
    const s = Float64Array.from(values).sort();
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
  }

  // Clicks and static that get past the search read as strings of dots. Real
  // sending soon has letters that mix dots and dashes.
  function readable(text) {
    const last = text.replace(/ /g, '').slice(-24);
    return last.length > 1 && last.replace(/[EISH5TMO0]/g, '').length >= last.length / 5;
  }

  let nextId = 1;

  class CwDecoder {
    // lowHz to highHz: where to look for signals in the audio. `rate` is RATE
    // times a power of two; bins and frames stay the same size at any rate.
    constructor({ lowHz = 250, highHz = 3000, maxSignals = 12, rate = RATE } = {}) {
      const times = rate / RATE;
      this.window = WINDOW * times;
      this.hop = HOP * times;
      this.size = FFT * times;
      this.lo = Math.max(2, Math.round(lowHz / BIN_HZ));
      this.hi = Math.min(this.size / 2 - 2, Math.round(highHz / BIN_HZ));
      this.bins = this.hi - this.lo + 1;
      this.maxSignals = maxSignals;
      this.fft = makeFft(this.size);
      this.win = Float64Array.from({ length: this.window }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / this.window)) / times);
      this.audio = new Float64Array(this.window);
      this.fill = 0;
      this.re = new Float64Array(this.size);
      this.im = new Float64Array(this.size);
      this.spec = new Float32Array(KEEP * this.bins);
      this.noise = new Float64Array(this.bins).fill(1e-12);
      this.frames = 0;
      this.channels = [];
      this.retryAt = new Float64Array(this.bins); // don't test the same noise again at once
    }

    // Audio samples (-1 to 1) at 8000 per second.
    push(samples) {
      const { audio, window, hop } = this;
      for (let i = 0; i < samples.length; i++) {
        audio[this.fill++] = samples[i];
        if (this.fill === window) {
          this._frame();
          audio.copyWithin(0, hop);
          this.fill = window - hop;
        }
      }
    }

    _frame() {
      const { re, im, bins, lo, noise } = this;
      re.fill(0); im.fill(0);
      for (let i = 0; i < this.window; i++) re[i] = this.audio[i] * this.win[i];
      this.fft(re, im);
      const row = (this.frames % KEEP) * bins;
      for (let b = 0; b < bins; b++) this.spec[row + b] = re[lo + b] ** 2 + im[lo + b] ** 2;
      // A static crash lifts every bin at once. Take that much off, so it doesn't read as dots.
      if (this.frames > FPS) {
        const rel = [];
        const step = Math.max(3, Math.floor(bins / 80));
        for (let b = 0; b < bins; b += step) rel.push(this.spec[row + b] / noise[b]);
        const lift = quantile(rel, 0.5) / 2;
        if (lift > 1) for (let b = 0; b < bins; b++) this.spec[row + b] /= lift;
      }
      this.frames++;
      if (this.frames % STEP === 0 && this.frames >= FPS) this._housekeeping();
      for (const ch of this.channels) this._advance(ch);
    }

    _power(t, b) { return this.spec[(t % KEEP) * this.bins + b]; }

    // The noise level in each bin. Even while a signal is there its key is up a
    // good part of the time, so start from the lower quarter of the last 4 s
    // and average what looks like noise, leaving the marks out.
    _measureNoise() {
      const { bins } = this;
      const from = Math.max(0, this.frames - Math.round(4 * FPS));
      const raw = new Float64Array(bins);
      const col = [];
      for (let b = 0; b < bins; b++) {
        col.length = 0;
        for (let t = from; t < this.frames; t += 5) col.push(this._power(t, b));
        const sorted = Float64Array.from(col).sort();
        let n = sorted[Math.floor(sorted.length / 4)] / 0.288;
        for (let i = 0; i < 8; i++) {
          let sum = 0;
          let k = 0;
          while (k < sorted.length && sorted[k] < 2.5 * n) sum += sorted[k++];
          if (k) n = sum / k / 0.776; // the mean of noise below 2.5 times its own mean
        }
        raw[b] = n;
      }
      // Nothing 40 dB under a louder signal within 3 kHz is worth reading: it
      // is that signal's own clicks and skirts. Further away, 60 dB.
      const loud = this.loud = this._loudness();
      const block = 64; // 1 kHz
      const tops = [];
      for (let b = 0; b < bins; b += block) tops.push(loud.subarray(b, b + block).reduce((a, x) => Math.max(a, x), 0));
      const top = tops.reduce((a, x) => Math.max(a, x), 0);
      for (let b = 0; b < bins; b++) {
        // A strong or steady signal lifts its own bins; its neighbours say what noise really is.
        const around = quantile(raw.subarray(Math.max(0, b - 16), Math.min(bins, b + 17)), 0.4);
        const k = Math.floor(b / block);
        const near = Math.max(...tops.slice(Math.max(0, k - 3), k + 4));
        const floor = Math.max(1e-12, 1e-4 * near, 1e-6 * top);
        this.noise[b] = Math.max(floor, Math.min(raw[b], around * 4));
      }
    }

    _housekeeping() {
      this._measureNoise();
      const now = this.frames;
      for (const ch of this.channels) this._followPitch(ch);
      for (const ch of this.channels) if (now >= ch.nextSearch) this._chooseSpeed(ch);
      this.channels = this.channels.filter((ch) => now - ch.lastHeard < 25 * FPS
        && !this.channels.some((o) => o !== ch && Math.abs(o.bin - ch.bin) < 3 && (o.level > ch.level || (o.level === ch.level && o.id < ch.id))));
      this._findSignals();
    }

    // Average strength of the louder part of the last 2 s, per bin, over the noise.
    _loudness() {
      const { bins } = this;
      const from = Math.max(2, this.frames - Math.round(2 * FPS));
      const out = new Float64Array(bins);
      const col = [];
      for (let b = 0; b < bins; b++) {
        col.length = 0;
        for (let t = from; t < this.frames - 4; t += 4) col.push((this._power(t, b) + this._power(t + 2, b) + this._power(t + 4, b)) / 3);
        out[b] = quantile(col, 0.85);
      }
      return out;
    }

    _findSignals() {
      const { bins, noise, loud } = this;
      const found = [];
      for (let b = 1; b < bins - 1; b++) {
        if (loud[b] < 4 * noise[b] || loud[b] < loud[b - 1] || loud[b] <= loud[b + 1]) continue;
        if (this.retryAt[b] > this.frames) continue;
        // Skirts and key clicks of a signal we already have, or of a stronger one beside it.
        const near = this.channels.some((c) => Math.abs(c.bin - b) < 5 || (Math.abs(c.bin - b) < 20 && loud[b] < loud[c.bin] / 200));
        if (near) continue;
        let skirt = false;
        for (let o = Math.max(0, b - 20); o < Math.min(bins, b + 21); o++) if (loud[o] > loud[b] * 200) skirt = true;
        if (!skirt) found.push(b);
      }
      found.sort((a, b) => loud[b] / noise[b] - loud[a] / noise[a]);
      for (const b of found.slice(0, 2)) {
        if (this.channels.length >= this.maxSignals) return;
        const ch = this._makeChannel(b, loud[b]);
        this._chooseSpeed(ch);
        if (ch.search && ch.quality > 18) this.channels.push(ch);
        else for (let o = Math.max(0, b - 2); o <= Math.min(bins - 1, b + 2); o++) this.retryAt[o] = this.frames + 1 * FPS;
      }
    }

    _makeChannel(bin, level) {
      const from = Math.max(2, this.frames - LOOKAHEAD - SEARCH);
      const ch = { id: nextId++, bin, pitch: (bin + this.lo) * BIN_HZ, level, t: from, llr: new Float32Array(KEEP), search: null, committed: from, text: '', snr: 0, steady: 0, quality: 0, nextSearch: 0, lastHeard: this.frames, started: from, over: from };
      while (ch.t < this.frames - LOOKAHEAD) this._evidence(ch);
      return ch;
    }

    // How much frame ch.t favours key down, from its power over the noise.
    _evidence(ch) {
      const { t, bin } = ch;
      const n = this.noise[bin];
      let ahead = 0;
      for (let k = t; k < t + LOOKAHEAD - 4; k += 3) ahead = Math.max(ahead, (this._power(k, bin) + this._power(k + 2, bin) + this._power(k + 4, bin)) / 3);
      // Follows fading: jumps up with a stronger mark, sinks over a couple of seconds.
      ch.level = Math.max(ahead * PEAK, ch.level * 0.9975, 5 * n);
      const rho = Math.min(ch.level / n, STRONG);
      const x = this._power(t, bin) * (rho / ch.level);
      const v = logI0(2 * Math.sqrt(rho * Math.min(x, 4 * rho))) - rho;
      ch.llr[t % KEEP] = EVIDENCE * v;
      ch.t++;
    }

    _advance(ch) {
      while (ch.t < this.frames - LOOKAHEAD) {
        this._evidence(ch);
        if (ch.search) ch.search.push(ch.llr[(ch.t - 1) % KEEP]);
      }
      if (ch.search && this.frames % 10 === 0) this._commit(ch);
    }

    _followPitch(ch) {
      const from = this.frames - Math.round(FPS);
      const sum = new Float64Array(5);
      for (let k = -2; k <= 2; k++) {
        const b = ch.bin + k;
        if (b < 0 || b >= this.bins) continue;
        for (let t = from; t < this.frames; t += 4) sum[k + 2] += this._power(t, b);
      }
      const [, l, m, r] = sum;
      const n = this.noise[ch.bin] * (FPS / 4);
      if (m < 3 * n) return; // nothing being sent just now
      if (r > m * 1.15 && ch.bin < this.bins - 2) ch.bin++;
      else if (l > m * 1.15 && ch.bin > 1) ch.bin--;
      const off = l && r && m ? (0.5 * (Math.log(l) - Math.log(r))) / (Math.log(l) - 2 * Math.log(m) + Math.log(r) || -1) : 0;
      const pitch = (ch.bin + this.lo + (Math.abs(off) <= 1 ? off : 0)) * BIN_HZ;
      ch.pitch += (pitch - ch.pitch) * 0.4;
    }

    _replay(ch, speed, from) {
      const s = new Search(speed, from);
      for (let t = from; t < ch.t; t++) s.push(ch.llr[t % KEEP]);
      return s;
    }

    // Judge each speed by how well its best reading explains the last 4 s, or
    // since the last pause: after one it may be another operator's turn.
    _chooseSpeed(ch) {
      ch.nextSearch = this.frames + FPS;
      const from = Math.max(ch.over, ch.t - SEARCH);
      if (ch.t - from < FPS / 2) return; // quiet
      const cur = ch.search ? ch.search.speed : -1;
      ch.rounds = (ch.rounds || 0) + 1;
      const all = ch.steady < 2 || ch.rounds % 3 === 0;
      let best = -1;
      let bestScore = 0;
      let curScore = 0;
      const tried = new Set();
      const judge = (i) => {
        if (i < 0 || i >= UNITS.length || tried.has(i)) return;
        tried.add(i);
        const { score } = this._replay(ch, i, from).best();
        if (i === cur) curScore = score;
        if (score > bestScore) { bestScore = score; best = i; }
      };
      if (all) for (let i = 0; i < UNITS.length; i += 2) judge(i);
      const about = all && best >= 0 ? best : cur;
      for (const i of [cur, about - 1, about, about + 1]) judge(i);
      ch.quality = bestScore;
      if (best < 0 || best === cur || (cur >= 0 && (bestScore < curScore + 2 || bestScore < 14))) {
        ch.steady++;
        if (ch.steady > 2) ch.nextSearch += (this.channels.length > 12 ? 3 : 1) * FPS; // easier on the computer when the band is busy
        return;
      }
      // Start clear of the last settled character, or its tail reads as another dot.
      const clear = ch.search ? Math.round(ch.search.tm.unit) : 0;
      const start = Math.min(ch.t, Math.max(ch.committed + clear, ch.t - KEEP + LOOKAHEAD + 60));
      if (Math.abs(best - cur) > 1) ch.steady = 0;
      ch.search = this._replay(ch, best, start);
    }

    // Move settled characters from the search to the channel's text.
    _commit(ch) {
      const { unit } = ch.search.tm;
      const chars = ch.search.read(ch.committed);
      const settled = ch.t - Math.max(0.5 * FPS, 12 * unit);
      let i = 0;
      // Until the speed is sure, everything stays open to a better reading.
      for (; i < chars.length; i++) {
        const c = chars[i];
        if (c.open || c.end > settled || (ch.steady < 2 && c.end > ch.t - 6 * FPS)) break;
        ch.text += c.ch + (c.word ? ' ' : '');
        ch.committed = c.end;
        ch.lastHeard = this.frames;
        ch.snr = Math.round(10 * Math.log10(ch.level / this.noise[ch.bin]));
      }
      const last = chars.length ? chars[chars.length - 1].end : ch.committed;
      if (ch.t - last > Math.max(FPS, 10 * unit)) { ch.over = ch.t; ch.steady = 0; }
      if (ch.text.length > 400) ch.text = ch.text.slice(-300);
      ch.tail = chars.slice(i).map((c) => c.ch + (c.word ? ' ' : '')).join('');
    }

    // How far each bin stands out of the noise, in dB, over the last 2 s: a
    // picture of where the signals are. Null until there is enough to go on.
    profile() {
      if (this.frames < 2.5 * FPS) return null;
      return Float64Array.from(this.loud, (x, b) => Math.min(30, Math.max(0, 10 * Math.log10(x / this.noise[b]) - 6)));
    }

    // What is being heard now, by pitch. `tail` can still change.
    signals() {
      return this.channels.filter((c) => readable(c.text + (c.tail || ''))).map((c) => ({
        id: c.id, pitch: Math.round(c.pitch), wpm: Math.round((1.2 * FPS) / UNITS[c.search.speed]),
        snr: c.snr, text: c.text, tail: c.tail || '',
        quietMs: Math.round(((this.frames - c.lastHeard) * 1000) / FPS),
      })).sort((a, b) => a.pitch - b.pitch);
    }

    // The audio stops here for a while (the radio is about to transmit): settle
    // what was heard, so it doesn't run into what comes after.
    pause() {
      for (const ch of this.channels) {
        ch.text = `${ch.text}${ch.tail || ''}`.trimEnd() + ' ';
        ch.tail = '';
        ch.committed = ch.t; ch.over = ch.t; ch.steady = 0;
        ch.search = new Search(ch.search.speed, ch.t);
      }
    }

    // The radio was tuned: everything is at another pitch now, so start over.
    reset() { this.channels = []; this.retryAt.fill(0); this.frames = 0; this.fill = 0; }
  }

  // Which way the radio's IF signal runs. `before` and `after` are profiles
  // from either side of tuning the radio up by `hz`: 1 if higher radio
  // frequencies come out higher (so the signals moved down), -1 if they come
  // out lower, 0 if the signals don't say clearly.
  function ifDirection(before, after, hz) {
    const shift = Math.round(hz / BIN_HZ);
    const match = (by) => {
      let sum = 0;
      for (let b = Math.abs(by); b < before.length - Math.abs(by); b++) sum += before[b] * after[b + by];
      return sum;
    };
    const normal = match(-shift);
    const flipped = match(shift);
    const best = Math.max(normal, flipped);
    if (best < 300 || best < 2 * Math.min(normal, flipped) || best < 1.5 * match(0)) return 0;
    return normal > flipped ? 1 : -1;
  }

  // ---- reading calls and exchanges out of decoded text ----------------------
  // One or two letters (or a digit and a letter) then a digit and 1-4 letters.
  const CALL = /^(?:[A-Z]{1,2}|[0-9][A-Z]|[A-Z][0-9])[0-9]{1,2}[A-Z]{1,4}$/;

  function isCall(word) {
    const parts = word.split('/');
    if (parts.length > 3) return false;
    return parts.some((p) => CALL.test(p)) && parts.every((p) => CALL.test(p) || /^[A-Z0-9]{1,4}$/.test(p));
  }

  // Calls in the text, newest last. `sure` means it was sent twice, or came
  // right after CQ, DE, FD, WFD, POTA, TEST or QRZ.
  function findCalls(text) {
    const words = String(text || '').toUpperCase().split(/\s+/).filter(Boolean);
    const seen = new Map();
    words.forEach((w, i) => {
      if (!isCall(w)) return;
      const c = seen.get(w) || { call: w, count: 0, lead: false };
      seen.delete(w);
      c.count++;
      if (/^(CQ|DE|FD|WFD|POTA|TEST|QRZ)$/.test(words[i - 1] || '')) c.lead = true;
      seen.set(w, c);
    });
    return [...seen.values()].map((c) => ({ call: c.call, sure: c.lead || c.count > 1 }));
  }

  // Who is calling CQ in the text: the last call sent after a CQ, with at most
  // words like FD, TEST or DE between them. Null if nobody is.
  function findCaller(text) {
    const words = String(text || '').toUpperCase().split(/\s+/).filter(Boolean);
    for (let i = words.length - 1; i > 0; i--) {
      if (!isCall(words[i])) continue;
      let k = i - 1;
      while (k >= 0 && (words[k] === words[i] || /^(DE|FD|WFD|TEST|POTA|SOTA|NA|QRP|SST|CWT|UP)$/.test(words[k]))) k--;
      if (words[k] === 'CQ') return words[i];
    }
    return null;
  }

  // The last class and section in the text, such as "3A TN", or null.
  function findExchange(text, sections, classLetters = 'ABCDEFHIMO') {
    const known = new Set(sections);
    const words = String(text || '').toUpperCase().split(/\s+/).filter(Boolean);
    for (let i = words.length - 2; i >= 0; i--) {
      const m = /^([1-9]\d?)([A-Z])$/.exec(words[i]);
      if (m && classLetters.includes(m[2]) && known.has(words[i + 1])) return { class: words[i], section: words[i + 1] };
    }
    return null;
  }

  const api = { CwDecoder, findCalls, findCaller, findExchange, isCall, ifDirection, RATE, WIDE_RATE };
  if (typeof module !== 'undefined') module.exports = api;
  else globalThis.CwDecoding = api;
})();
