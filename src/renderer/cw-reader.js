// The CW reader: listens to the radio's receive audio, shows what every CW
// signal in it is sending, and lists the calls heard. Sound goes from the
// input device through cw-feed.js (audio thread) to cw-worker.js (decoder).

const HEARD_MS = 15 * 60 * 1000;
const NEAR_HZ = 120; // this close to the CW pitch counts as the station tuned in

// The radio frequency of a signal heard at `pitch`. Icoms receive CW on the
// lower sideband unless told otherwise, so a higher pitch is a lower
// frequency; Kenwoods the other way round. CW-R swaps them.
export function signalKhz(rig, pitch, cwPitch) {
  if (!rig.connected || !rig.freqKhz || !['CW', 'CW-R'].includes(rig.mode)) return null;
  const up = (rig.make === 'kenwood') === (rig.mode === 'CW');
  return rig.freqKhz + ((up ? 1 : -1) * (pitch - cwPitch)) / 1000;
}

export class CwReader {
  constructor(deps) {
    Object.assign(this, deps);
    this.signals = [];
    this.heard = new Map(); // `${band} ${call}` -> { call, band, khz, wpm, at }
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
    const key = cfg.enabled && cw && input ? input.id : '';
    if (key !== (this.audio ? this.audio.key : '')) {
      this.stop();
      if (key) this.start(key);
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

  async start(key) {
    const a = { key };
    this.audio = a;
    this.error = '';
    this.quietSince = Date.now();
    this.tunedTo = ''; this.sentSections = null;
    try {
      if (!(await this.allow())) throw new Error('This computer does not let the logger listen. Allow it under System Settings › Privacy & Security › Microphone');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: key }, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (this.audio !== a) { stream.getTracks().forEach((t) => t.stop()); return; }
      a.stream = stream;
      stream.getTracks()[0].addEventListener('ended', () => { if (this.audio === a) { this.stop(); this.loadInputs(); } });
      a.ctx = new AudioContext({ sampleRate: 8000 });
      await a.ctx.audioWorklet.addModule('cw-feed.js');
      if (this.audio !== a) return;
      const feed = new AudioWorkletNode(a.ctx, 'cw-feed', { numberOfOutputs: 0 });
      a.ctx.createMediaStreamSource(stream).connect(feed);
      const pipe = new MessageChannel();
      a.worker = new Worker('cw-worker.js');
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

  onSignals({ peak, signals }) {
    const st = this.getState();
    const now = Date.now();
    if (peak > 0.0003) this.quietSince = now;
    if (peak > 0.98) this.loudAt = now;
    this.signals = signals;
    const own = new Set([st.event.call, st.event.gotaCall].filter(Boolean));
    const { band } = st.station;
    for (const s of signals) {
      s.khz = signalKhz(st.rig, s.pitch, st.cwread.pitch);
      s.calls = s.calls.filter((c) => !own.has(c.call)).slice(-3);
      if (s.quietMs > 5000) continue;
      const last = s.calls[s.calls.length - 1];
      if (last && last.sure) this.heard.set(`${band} ${last.call}`, { call: last.call, band, khz: s.khz, wpm: s.wpm, at: now });
    }
    for (const [k, h] of this.heard) if (now - h.at > HEARD_MS) this.heard.delete(k);
    if (now - (this.drawnAt || 0) > 180) { this.drawnAt = now; this.render(); }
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
    $('cwOn').addEventListener('change', () => save({ enabled: $('cwOn').checked }));
    $('cwPitch').addEventListener('change', () => save({ pitch: Number($('cwPitch').value) }));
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
        const b = e.target.closest('[data-cwcall], [data-cwclass], [data-cwtab]');
        if (!b || e.button !== 0) return;
        e.preventDefault();
        if (b.dataset.cwcall) this.fillCall(b.dataset.cwcall);
        else if (b.dataset.cwclass) this.fillExchange({ class: b.dataset.cwclass, section: b.dataset.cwsection });
        else document.querySelector('#tabs [data-tab="cw"]').click();
      });
    }
    document.querySelector('#tabs [data-tab="cw"]').addEventListener('click', () => setTimeout(() => this.render()));
  }
}
