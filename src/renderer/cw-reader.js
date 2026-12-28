// The CW reader: listens to the radio's receive audio, shows what every CW
// signal in it is sending, and lists the calls heard. Sound goes from the
// input device through cw-feed.js (audio thread) to cw-worker.js (decoder).

const HEARD_MS = 15 * 60 * 1000;
const IF_HZ = 12000; // where the tuned frequency sits in the radio's wide signal
const NUDGE_HZ = 250;
const NEAR_HZ = 120; // this close to the CW pitch counts as the station tuned in

// The radio frequency of a signal heard at `pitch`. Icoms receive CW on the
// lower sideband unless told otherwise, so a higher pitch is a lower
// frequency; Kenwoods the other way round. CW-R swaps them.
export function signalKhz(rig, pitch, cwPitch) {
  if (!rig.connected || !rig.freqKhz || !['CW', 'CW-R'].includes(rig.mode)) return null;
  const up = (rig.make === 'kenwood') === (rig.mode === 'CW');
  return rig.freqKhz + ((up ? 1 : -1) * (pitch - cwPitch)) / 1000;
}

// The same for a wide scan. The radio is in AM or FM then, and the frequency it
// shows is in the middle of its IF signal.
export function wideKhz(rig, pitch, flipped) {
  return rig.freqKhz ? rig.freqKhz + ((flipped ? -1 : 1) * (pitch - IF_HZ)) / 1000 : null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class CwReader {
  constructor(deps) {
    Object.assign(this, deps);
    this.signals = [];
    this.heard = new Map(); // `${band} ${call}` -> { call, band, khz, wpm, at }
    this.stations = new Map(); // found by wide scans: `${band} ${call}` -> { call, band, khz, wpm, snr, cqAt, at, text }
    this.checks = new Map(); // `${band} ${call}` -> { at, label, kind }
    this.audio = null; // { key, stream, ctx, worker }
    this.error = '';
    this.inputs = null;
    this.quietSince = 0;
    this.loudAt = 0;
  }

  // Called whenever the station's state changes: start, stop or retune as needed.
  update() {
    const st = this.getState();
    const cfg = st.cwread;
    const cw = st.station.mode === 'CW';
    if (!this.inputs) { this.inputs = []; this.loadInputs(); }
    const input = this.findInput(cfg);
    const scan = st.rig.scan;
    if (scan && scan.ready && !cw) this.scanCommand(() => this.scan.stop()); // another mode was picked
    // While the radio is switching over, its sound is neither one thing nor the other.
    const key = cfg.enabled && cw && input && (!scan || scan.ready) ? `${scan ? 'wide ' : ''}${input.id}` : '';
    if (key !== (this.audio ? this.audio.key : '')) {
      this.stop();
      if (key) this.start(key, input.id, Boolean(scan));
    }
    if (this.audio && this.audio.worker) {
      const secs = this.sections();
      if (secs.join() !== this.sentSections) { this.sentSections = secs.join(); this.audio.worker.postMessage({ sections: secs }); }
      this.audio.worker.postMessage({ muted: Boolean(st.rig.sending) });
      const at = `${st.rig.freqKhz} ${st.rig.mode} ${st.station.band}`;
      if (at !== this.tunedTo) { if (this.tunedTo) { this.audio.worker.postMessage({ reset: true }); this.signals = []; } this.tunedTo = at; }
    }
    this.render();
  }

  async loadInputs() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      this.inputs = all.filter((d) => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId)).map((d) => ({ id: d.deviceId, label: d.label || 'Sound input' }));
    } catch { this.inputs = []; }
    if (this.getState()) this.update();
  }

  // The chosen input, by id or by name if the id changed. With none chosen, the
  // radio's usual name; never the laptop's own microphone by itself.
  findInput(cfg) {
    const list = this.inputs || [];
    if (cfg.inputId) return list.find((d) => d.id === cfg.inputId) || list.find((d) => d.label === cfg.inputLabel) || null;
    return list.find((d) => /USB Audio CODEC/i.test(d.label)) || null;
  }

  async start(key, inputId, wide) {
    const a = { key, wide, startedAt: Date.now() };
    this.audio = a;
    this.error = '';
    this.quietSince = Date.now();
    this.tunedTo = ''; this.sentSections = null;
    try {
      if (!(await this.allow())) throw new Error('This computer does not let the logger listen. Allow it under System Settings › Privacy & Security › Microphone');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: inputId }, channelCount: 1, ...(wide ? { sampleRate: 48000 } : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (this.audio !== a) { stream.getTracks().forEach((t) => t.stop()); return; }
      a.stream = stream;
      stream.getTracks()[0].addEventListener('ended', () => { if (this.audio === a) { this.stop(); this.loadInputs(); } });
      a.ctx = new AudioContext({ sampleRate: wide ? 64000 : 8000 });
      await a.ctx.audioWorklet.addModule('cw-feed.js');
      if (this.audio !== a) return;
      const feed = new AudioWorkletNode(a.ctx, 'cw-feed', { numberOfOutputs: 0 });
      a.ctx.createMediaStreamSource(stream).connect(feed);
      const pipe = new MessageChannel();
      a.worker = new Worker('cw-worker.js', { name: wide ? 'wide' : '' });
      a.worker.onmessage = (e) => { if (this.audio === a) this.onSignals(e.data); };
      a.worker.onerror = (e) => { if (this.audio === a) { this.error = e.message || 'the decoder stopped'; this.render(); } };
      a.worker.postMessage({ audio: pipe.port1 }, [pipe.port1]);
      feed.port.postMessage(pipe.port2, [pipe.port2]);
      await a.ctx.resume();
      if (this.audio === a) this.update();
    } catch (err) {
      if (this.audio !== a) return;
      this.error = err.message || String(err);
      this.render();
      // The sound device may be busy or still starting up: keep trying.
      setTimeout(() => { if (this.audio === a) { this.stop(); this.loadInputs(); } }, 5000);
    }
  }

  stop() {
    const a = this.audio;
    this.audio = null;
    this.signals = [];
    if (!a) return;
    if (a.worker) a.worker.terminate();
    if (a.stream) a.stream.getTracks().forEach((t) => t.stop());
    if (a.ctx) a.ctx.close().catch(() => {});
  }

  onSignals({ peak, signals, direction }) {
    if (direction !== undefined) { if (this.gotDirection) this.gotDirection(direction); return; }
    const st = this.getState();
    const now = Date.now();
    if (peak > 0.0003) this.quietSince = now;
    if (peak > 0.98) this.loudAt = now;
    this.signals = signals;
    const own = new Set([st.event.call, st.event.gotaCall].filter(Boolean));
    const { band } = st.station;
    if (this.audio.wide) this.onWideSignals(st, own, now);
    else for (const s of signals) {
      s.khz = signalKhz(st.rig, s.pitch, st.cwread.pitch);
      s.calls = s.calls.filter((c) => !own.has(c.call)).slice(-3);
      if (s.quietMs > 5000) continue;
      const last = s.calls[s.calls.length - 1];
      if (last && last.sure) this.heard.set(`${band} ${last.call}`, { call: last.call, band, khz: s.khz, wpm: s.wpm, at: now });
    }
    for (const [k, h] of this.heard) if (now - h.at > HEARD_MS) this.heard.delete(k);
    if (now - (this.drawnAt || 0) > 180) { this.drawnAt = now; this.render(); }
  }

  onWideSignals(st, own, now) {
    const { ifFlipped } = st.cwread;
    const { band } = st.station;
    if (ifFlipped === null) { if (this.signals.length >= 2) this.measureDirection(); return; }
    if (this.measuring) return;
    for (const s of this.signals) {
      s.khz = wideKhz(st.rig, s.pitch, ifFlipped);
      if (!s.khz || s.quietMs > 5000) continue;
      const sure = s.calls.filter((c) => c.sure).pop();
      const callText = s.caller || (sure && sure.call);
      if (!callText || own.has(callText)) continue;
      const key = `${band} ${callText}`;
      const old = this.stations.get(key);
      // Another call on the same spot that hasn't been heard lately was misread, or has gone.
      for (const [k, o] of this.stations) if (k !== key && o.band === band && Math.abs(o.khz - s.khz) < 0.06 && now - o.at > 20000) this.stations.delete(k);
      this.stations.set(key, { call: callText, band, khz: s.khz, wpm: s.wpm, snr: s.snr, at: now, cqAt: s.caller ? now : old ? old.cqAt : 0, text: `${s.text}${s.tail}`.slice(-60) });
    }
    for (const [k, o] of this.stations) if (now - o.at > HEARD_MS) this.stations.delete(k);
  }

  // Icom doesn't say which way round its IF signal is. A real IC-7300 has it the
  // right way, so this only runs when asked for: tune up a little and see which way the signals move. Then tune back.
  async measureDirection() {
    const a = this.audio;
    if (this.measuring || Date.now() < Math.max(this.measureAfter || 0, a.startedAt + 4000)) return;
    this.measuring = true;
    let base = 0;
    try {
      a.worker.postMessage({ profile: 'before' });
      const moved = await this.scan.nudge(NUDGE_HZ);
      base = moved - NUDGE_HZ;
      await wait(3500);
      const still = () => this.audio === a && Math.round((this.getState().rig.freqKhz || 0) * 1000);
      if (still() !== moved) { base = 0; return; } // stopped, or the operator is tuning
      const direction = await new Promise((r) => { this.gotDirection = r; a.worker.postMessage({ profile: 'after', hz: NUDGE_HZ }); setTimeout(() => r(0), 2000); });
      if (still() === moved) await this.scan.nudge(-NUDGE_HZ);
      if (direction) await this.save({ ifFlipped: direction < 0 });
      else this.measureAfter = Date.now() + 10000;
    } catch (err) {
      this.measureAfter = Date.now() + 10000;
      if (this.audio === a) this.setStatus(err.message, 'bad');
    } finally { this.measuring = false; this.gotDirection = null; }
  }

  async scanCommand(run) {
    if (this.scanBusy) return false;
    this.scanBusy = true;
    this.render();
    try { await run(); return true; } catch (err) { this.setStatus(err.message, 'bad'); return false; } finally { this.scanBusy = false; this.render(); }
  }

  // Clicked in the list: back to CW on that station's frequency, with the call filled in.
  async goTo(callText, khz) {
    if (!(await this.scanCommand(() => this.scan.goto(khz)))) return;
    this.fillCall(callText);
    this.setStatus(`Tuned to ${callText} on ${khz.toFixed(2)} kHz`, 'good');
  }

  listed() {
    const { $ } = this;
    const { band } = this.getState().station;
    const now = Date.now();
    return [...this.stations.values()].filter((o) => o.band === band
      && (!$('cwOnlyCq').checked || now - o.cqAt < 3 * 60000)
      && (!$('cwHideDupes').checked || this.standing(o.call).kind !== 'dupe')).sort((a, b) => a.khz - b.khz);
  }

  goButton(o) {
    const s = this.standing(o.call);
    return `<button class="cw-call ${s.kind}" data-cwgo="${this.esc(o.call)}" data-khz="${o.khz}" tabindex="-1" title="Tune to ${this.esc(o.call)} on ${o.khz.toFixed(2)} kHz">${this.esc(o.call)}${s.label ? ` <i>${s.label}</i>` : ''}</button>`;
  }

  renderWide(st) {
    const { $, esc } = this;
    const { scan, make, connected } = st.rig;
    const can = connected && make === 'icom' && st.station.mode === 'CW';
    $('cwScan').textContent = this.scanBusy ? 'Switching the radio…' : scan ? 'Stop wide scan' : 'Start wide scan';
    $('cwScan').disabled = this.scanBusy || (!scan && !can);
    $('cwScanKind').disabled = Boolean(scan) || this.scanBusy;
    if (document.activeElement !== $('cwScanKind')) $('cwScanKind').value = st.cwread.scanKind;
    $('cwScanNote').textContent = scan && scan.notch ? 'The radio\'s manual notch (MN) is on and hides stations. Turn it off with the NOTCH button on the radio.'
      : scan ? 'The radio can\'t send and sounds different until you pick a station or stop.'
      : make !== 'icom' ? 'Needs an Icom IC-7300.' : !connected ? 'Connect the radio first (Setup › Radio).' : st.station.mode !== 'CW' ? 'Set the mode to CW first.'
      : 'Finds who is calling CQ around this frequency. The logger switches the radio over and back by itself.';
    $('cwWide').classList.toggle('hidden', !scan && !this.stations.size);
    $('cwNarrow').classList.toggle('hidden', Boolean(scan));
    const now = Date.now();
    $('cwStations').innerHTML = this.listed().map((o) => `<div class="cw-station" data-cwgo="${esc(o.call)}" data-khz="${o.khz}">
      <span class="cw-khz">${o.khz.toFixed(2)}</span>${this.goButton(o)}<span class="cw-cq">${now - o.cqAt < 3 * 60000 ? 'CQ' : ''}</span>
      <span class="muted small cw-nums">${o.wpm} WPM · ${o.snr} dB · ${this.ago(o.at)}</span>${this.textHtml({ text: o.text, tail: '' }, 60)}</div>`).join('')
      || `<p class="muted">${this.stations.size ? 'Nobody that fits the boxes ticked above.' : 'Nobody found yet. It takes a CQ or two to be sure of a call.'}</p>`;
  }

  // Dupe, new or worked before, looked up in the log and kept for 5 seconds.
  standing(callText) {
    const { band } = this.getState().station;
    const key = `${band} ${callText}`;
    const c = this.checks.get(key);
    if (!c || Date.now() - c.at > 5000) {
      this.checks.set(key, { label: '', kind: '', ...c, at: Date.now() });
      if (this.checks.size > 500) this.checks.delete(this.checks.keys().next().value);
      this.check(callText).then((r) => {
        const v = r.dupe ? ['dupe', 'dupe'] : r.worked.length || r.last ? ['worked', 'before'] : ['new', 'new'];
        this.checks.set(key, { at: Date.now(), kind: v[0], label: v[1] });
      }).catch(() => {});
    }
    return this.checks.get(key);
  }

  callButton(c) {
    const s = this.standing(c.call);
    return `<button class="cw-call ${s.kind}${c.sure === false ? ' unsure' : ''}" data-cwcall="${this.esc(c.call)}" tabindex="-1" title="Put ${this.esc(c.call)} in the call box${c.sure === false ? ' (heard once, may be misread)' : ''}">${this.esc(c.call)}${c.sure === false ? '?' : ''}${s.label ? ` <i>${s.label}</i>` : ''}</button>`;
  }

  exchangeButton(x) {
    return x ? `<button class="cw-call exch" data-cwclass="${this.esc(x.class)}" data-cwsection="${this.esc(x.section)}" tabindex="-1" title="Put the class and section in the entry line">${this.esc(x.class)} ${this.esc(x.section)}</button>` : '';
  }

  textHtml(s, length) {
    return `<span class="cw-text">${this.esc(s.text.slice(-length))}<span class="tail">${this.esc(s.tail)}</span></span>`;
  }

  status() {
    const { cwread: cfg, station, rig } = this.getState();
    if (!cfg.enabled) return ['Off.', 'muted'];
    if (station.mode !== 'CW') return ['Waiting: the reader works when the mode is CW.', 'muted'];
    if (!this.findInput(cfg)) return [cfg.inputId ? `${cfg.inputLabel || 'The sound input'} isn't connected.` : 'Pick the radio\'s sound input under Setup below.', 'bad'];
    if (this.error) return [`Can't listen: ${this.error}`, 'bad'];
    if (rig.sending) return ['Paused while the radio sends.', 'muted'];
    const now = Date.now();
    if (rig.scan) {
      if (!rig.scan.ready) return ['Switching the radio over.', 'muted'];
      if (now - this.quietSince > 3000) return ['No wide signal from the radio. Check the input below and ACC/USB IF Output Level on the radio.', 'bad'];
      if (now - this.loudAt < 3000) return ['The wide signal is too strong and distorts. Turn down ACC/USB IF Output Level on the radio.', 'warn'];
      if (cfg.ifFlipped === null) return [this.measuring ? 'Measuring which way the signal runs. The dial moves a little and comes back.' : 'Waiting for a few signals to measure frequencies with.', 'muted'];
      const cq = [...this.stations.values()].filter((o) => o.band === station.band && now - o.cqAt < 3 * 60000).length;
      return [`Wide scan: following ${this.signals.length} signal${this.signals.length === 1 ? '' : 's'}, ${cq} calling CQ.`, 'good'];
    }
    if (now - this.quietSince > 3000) return ['No sound from the radio. Check the input and the radio\'s USB output below.', 'bad'];
    if (now - this.loudAt < 3000) return ['The sound is too loud and distorts. Turn down ACC/USB AF Output Level on the radio.', 'warn'];
    return [this.signals.length ? `Reading ${this.signals.length} signal${this.signals.length === 1 ? '' : 's'}.` : 'Listening. No CW heard yet.', 'good'];
  }

  render() {
    const { $, esc } = this;
    const st = this.getState();
    if (!st) return;
    const cfg = st.cwread;
    const [text, kind] = this.status();
    this.renderStrip(cfg, st, text, kind);
    if ($('tab-cw').classList.contains('hidden')) return;
    $('cwOn').checked = cfg.enabled;
    $('cwState').textContent = text;
    $('cwState').className = `status ${kind}`;
    if (document.activeElement !== $('cwPitch')) $('cwPitch').value = cfg.pitch;
    this.renderInputs(cfg);
    this.renderWide(st);
    $('cwSignals').innerHTML = this.signals.map((s) => `<div class="cw-row${Math.abs(s.pitch - cfg.pitch) <= NEAR_HZ ? ' near' : ''}${s.quietMs > 6000 ? ' quiet' : ''}">
      <span class="cw-at">${s.khz ? `<b>${s.khz.toFixed(2)}</b> kHz` : `<b>${s.pitch}</b> Hz`}<br><span class="muted">${s.wpm} WPM · ${s.snr} dB</span></span>
      ${this.textHtml(s, 90)}
      <span class="cw-picks">${s.calls.map((c) => this.callButton(c)).join('')}${this.exchangeButton(s.exchange)}</span></div>`).join('') || '<p class="muted">Nothing yet.</p>';
    const heard = [...this.heard.values()].filter((h) => h.band === st.station.band).sort((a, b) => (a.khz || 0) - (b.khz || 0) || a.call.localeCompare(b.call));
    $('cwHeard').innerHTML = heard.map((h) => `<span class="cw-heard-one">${this.callButton(h)}<span class="muted small">${h.khz ? `${esc(h.khz.toFixed(1))} · ` : ''}${this.ago(h.at)}</span></span>`).join('') || '<p class="muted">Calls show up here once they are heard twice, or after CQ or DE.</p>';
  }

  ago(at) {
    const min = Math.floor((Date.now() - at) / 60000);
    return min < 1 ? 'now' : `${min} min ago`;
  }

  // One line under the entry boxes: the station the radio is tuned to.
  renderStrip(cfg, st, text, kind) {
    const el = this.$('cwStrip');
    const show = cfg.enabled && st.station.mode === 'CW';
    el.classList.toggle('hidden', !show);
    if (!show) return;
    if (st.rig.scan) {
      const best = this.listed().filter((o) => this.standing(o.call).kind !== 'dupe').sort((a, b) => b.cqAt - a.cqAt || b.snr - a.snr).slice(0, 5).sort((a, b) => a.khz - b.khz);
      el.innerHTML = `<span class="rx">SCAN</span><span class="cw-note ${kind}">${this.esc(text)}</span><span class="cw-picks">${best.map((o) => this.goButton(o)).join('')}</span><button class="cw-more" data-cwstop tabindex="-1">Stop scan</button>`;
      return;
    }
    const near = this.signals.filter((s) => Math.abs(s.pitch - cfg.pitch) <= NEAR_HZ)
      .sort((a, b) => a.quietMs - b.quietMs || Math.abs(a.pitch - cfg.pitch) - Math.abs(b.pitch - cfg.pitch))[0];
    const others = this.signals.length - (near ? 1 : 0);
    el.innerHTML = `<span class="rx">RX</span>${near
      ? `${this.textHtml(near, 80)}<span class="cw-picks">${near.calls.slice(-2).map((c) => this.callButton(c)).join('')}${this.exchangeButton(near.exchange)}</span>`
      : `<span class="cw-note ${kind}">${this.esc(others && kind === 'good' ? 'Nobody on this frequency.' : text)}</span>`}${others ? `<button class="cw-more" data-cwtab tabindex="-1" title="Open the CW reader tab">+${others} more</button>` : ''}`;
  }

  renderInputs(cfg) {
    const sel = this.$('cwInput');
    if (document.activeElement === sel) return;
    const auto = !cfg.inputId && this.findInput(cfg);
    const missing = cfg.inputId && !this.findInput(cfg);
    const html = `<option value="">${auto ? `Automatic: ${this.esc(auto.label)}` : 'Choose the radio\'s sound input…'}</option>`
      + this.inputs.map((d) => `<option value="${this.esc(d.id)}">${this.esc(d.label)}</option>`).join('')
      + (missing ? `<option value="${this.esc(cfg.inputId)}">${this.esc(cfg.inputLabel || 'Saved input')} (not found now)</option>` : '');
    if (html !== this.inputsHtml) { this.inputsHtml = html; sel.innerHTML = html; }
    const now = this.findInput(cfg);
    sel.value = !cfg.inputId ? '' : now ? now.id : cfg.inputId;
  }

  wire() {
    const { $ } = this;
    const save = async (patch) => { try { await this.save(patch); } catch (err) { this.setStatus(err.message, 'bad'); } };
    $('cwOn').addEventListener('change', async () => {
      const enabled = $('cwOn').checked;
      if (!enabled && this.getState().rig.scan && !(await this.scanCommand(() => this.scan.stop()))) return;
      save({ enabled });
    });
    $('cwPitch').addEventListener('change', () => save({ pitch: Number($('cwPitch').value) }));
    $('cwScan').addEventListener('click', () => this.scanCommand(() => (this.getState().rig.scan ? this.scan.stop() : this.scan.start())));
    $('cwScanKind').addEventListener('change', () => { $('cwScanKind').blur(); save({ scanKind: $('cwScanKind').value }); });
    $('cwRemeasure').addEventListener('click', () => { this.stations.clear(); this.measureAfter = 0; save({ ifFlipped: null }); });
    $('cwClear').addEventListener('click', () => { this.stations.clear(); this.render(); });
    for (const id of ['cwOnlyCq', 'cwHideDupes']) $(id).addEventListener('change', () => this.render());
    $('cwInput').addEventListener('change', () => {
      const d = this.inputs.find((x) => x.id === $('cwInput').value);
      $('cwInput').blur();
      save({ inputId: d ? d.id : '', inputLabel: d ? d.label : '' });
    });
    if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => this.loadInputs());
    // On press, not on click: the text redraws several times a second, and a
    // button redrawn between press and release never gets its click.
    for (const id of ['cwStrip', 'tab-cw']) {
      $(id).addEventListener('mousedown', (e) => {
        const b = e.target.closest('[data-cwgo], [data-cwstop], [data-cwcall], [data-cwclass], [data-cwtab]');
        if (!b || e.button !== 0) return;
        e.preventDefault();
        if (b.dataset.cwgo) this.goTo(b.dataset.cwgo, Number(b.dataset.khz));
        else if ('cwstop' in b.dataset) this.scanCommand(() => this.scan.stop());
        else if (b.dataset.cwcall) this.fillCall(b.dataset.cwcall);
        else if (b.dataset.cwclass) this.fillExchange({ class: b.dataset.cwclass, section: b.dataset.cwsection });
        else document.querySelector('#tabs [data-tab="cw"]').click();
      });
    }
    document.querySelector('#tabs [data-tab="cw"]').addEventListener('click', () => setTimeout(() => this.render()));
  }
}
