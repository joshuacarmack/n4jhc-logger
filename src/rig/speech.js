'use strict';

// Synthesized voice for phone messages: turns a message like
// "CQ Field Day {MYCALL}" into spoken words ("... November Four Juliett Hotel
// Charlie") and renders them to a WAV file with the computer's own
// text-to-speech, so it works with no internet:
//   Windows: System.Speech (SAPI) voices, through one PowerShell process that
//            stays running so each message takes a fraction of a second.
//   macOS:   the built-in `say` command.
//   Linux:   espeak-ng or espeak, if installed (development only).
// Rendered files are cached by text, voice and speed, so CQ and the exchange
// are only made once.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { SECTIONS } = require('../core/sections');

const SECTION_NAMES = Object.fromEntries(SECTIONS.map((x) => [x.code, x.name.replace(/-/g, ' ')]));

const NATO = {
  A: 'Alpha', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India',
  J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo',
  S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu',
};
const DIGITS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

// "N4JHC" -> "November Four Juliett Hotel Charlie" (phonetic) or "N 4 J H C".
// A "/" reads as "stroke" and a "?" stays a question.
function spellCall(call, phonetic = true) {
  const s = String(call || '').toUpperCase().trim();
  if (!s) return '';
  const words = [];
  for (const ch of s) {
    if (/[A-Z]/.test(ch)) words.push(phonetic ? NATO[ch] : ch);
    else if (/[0-9]/.test(ch)) words.push(DIGITS[Number(ch)]);
    else if (ch === '/') words.push('stroke');
    else if (ch === '?') { if (words.length) words[words.length - 1] += '?'; else words.push('?'); }
  }
  return words.join(' ');
}

// Field Day class "3A" -> "Three Alpha"; "12F" -> "Twelve Foxtrot".
function spellClass(cls, phonetic = true) {
  const m = /^(\d+)([A-Z]+)$/i.exec(String(cls || '').trim());
  if (!m) return spellCall(cls, phonetic);
  const letters = [...m[2].toUpperCase()].map((c) => (phonetic ? NATO[c] : c)).join(' ');
  return `${Number(m[1])} ${letters}`;
}

// "TN" -> "Tennessee" when sayNames is on, else spelled.
function spellSection(sect, { phonetic = true, sayNames = true } = {}) {
  const s = String(sect || '').toUpperCase().trim();
  if (sayNames && SECTION_NAMES[s]) return SECTION_NAMES[s];
  return spellCall(s, phonetic);
}

// Fill a message's placeholders with words to speak.
function spokenText(text, ctx, opts = {}) {
  const phonetic = opts.phonetic !== false;
  const sayNames = opts.sectionNames !== false;
  const words = {
    MYCALL: () => spellCall(ctx.myCall, phonetic),
    MYCLASS: () => spellClass(ctx.myClass, phonetic),
    MYSECT: () => spellSection(ctx.mySection, { phonetic, sayNames }),
    // "US-2169" -> "Uniform Sierra, Two One Six Nine".
    MYPARK: () => String(ctx.myPark || '').split(/\s+/).filter(Boolean).map((p) => p.split('-').map((s) => spellCall(s, phonetic)).join(', ')).join(', and '),
    CALL: () => spellCall(ctx.call, phonetic),
    OP: () => spellCall(ctx.operator, phonetic),
  };
  return String(text || '').replace(/\{(MYCALL|MYCLASS|MYSECT|MYPARK|CALL|OP)\}/gi, (_, k) => words[k.toUpperCase()]())
    .replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').replace(/^[,.\s]+/, '').trim();
}

// Length of a PCM WAV file in milliseconds, from its header.
function wavDurationMs(buf) {
  if (!buf || buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let byteRate = null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    let size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 16);
    if (id === 'data') {
      // Some writers leave the size at 0 or 0xFFFFFFFF while streaming.
      if (!size || size === 0xffffffff || off + 8 + size > buf.length) size = buf.length - off - 8;
      return byteRate ? Math.round((size / byteRate) * 1000) : null;
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

// ---- engines ---------------------------------------------------------------
// Each engine: { name, voices(): Promise<string[]>, render(text, {voice, rate}, file): Promise<void>, close() }.
// rate is -10 (slow) .. 0 (normal) .. 10 (fast).

const PS_WORKER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
function Reply($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 3)); [Console]::Out.Flush() }
Reply @{ id = 0; ok = $true; ready = $true }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $r = $null
  try {
    $r = $line | ConvertFrom-Json
    if ($r.op -eq 'voices') {
      $v = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name })
      Reply @{ id = $r.id; ok = $true; voices = $v }
    } else {
      $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($r.text))
      if ($r.voice) { $s.SelectVoice([string]$r.voice) }
      $s.Rate = [Math]::Max(-10, [Math]::Min(10, [int]$r.rate))
      $s.SetOutputToWaveFile([string]$r.file, $fmt)
      try { $s.Speak($text) } finally { $s.SetOutputToNull() }
      Reply @{ id = $r.id; ok = $true }
    }
  } catch {
    $rid = 0; if ($r) { $rid = $r.id }
    Reply @{ id = $rid; ok = $false; error = $_.Exception.Message }
  }
}
`;

class WindowsEngine {
  constructor() { this.name = 'windows'; this.proc = null; this.pending = new Map(); this.seq = 0; this.buf = ''; }

  _start() {
    if (this.proc) return this.ready;
    const encoded = Buffer.from(PS_WORKER, 'utf16le').toString('base64');
    const proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    this.ready = new Promise((resolve, reject) => { this.pending.set(0, { resolve, reject }); });
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg); else p.reject(new Error(msg.error || 'Text to speech failed'));
      }
    });
    let errText = '';
    proc.stderr.on('data', (d) => { errText = (errText + d).slice(-500); });
    const fail = (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    proc.on('error', (err) => fail(new Error(`Can't start Windows text to speech: ${err.message}`)));
    proc.on('exit', () => fail(new Error(`Windows text to speech stopped${errText ? ': ' + errText.trim() : ''}`)));
    return this.ready;
  }

  async _ask(req, timeoutMs = 15000) {
    await this._start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Text to speech took too long')); }, timeoutMs);
      this.pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  async voices() { return (await this._ask({ op: 'voices' })).voices || []; }

  async render(text, { voice, rate }, file) {
    await this._ask({ op: 'speak', text: Buffer.from(text, 'utf8').toString('base64'), voice: voice || '', rate: Number(rate) || 0, file });
  }

  close() { if (this.proc) { const p = this.proc; this.proc = null; p.stdin.end(); p.kill(); } }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split('\n')[0])); else resolve(stdout);
    });
  });
}

class MacEngine {
  constructor() { this.name = 'mac'; }
  async voices() {
    const out = await run('say', ['-v', '?']);
    // "Samantha            en_US    # Hello..." : keep English voices first.
    const rows = out.split('\n').map((l) => /^(.+?)\s{2,}([a-z]{2}[_-][A-Z]{2})\s/.exec(l)).filter(Boolean);
    return [...rows.filter((m) => m[2].startsWith('en')), ...rows.filter((m) => !m[2].startsWith('en'))].map((m) => m[1].trim());
  }
  async render(text, { voice, rate }, file) {
    const wpm = Math.round(180 + (Number(rate) || 0) * 12);
    const args = ['-r', String(wpm), '-o', file, '--file-format=WAVE', '--data-format=LEI16@22050'];
    if (voice) args.unshift('-v', voice);
    await run('say', [...args, '--', text]);
  }
  close() {}
}

class EspeakEngine {
  constructor(cmd) { this.name = 'espeak'; this.cmd = cmd; }
  async voices() { return ['en-us', 'en', 'en-gb']; }
  async render(text, { voice, rate }, file) {
    await run(this.cmd, ['-v', voice || 'en-us', '-s', String(Math.round(170 + (Number(rate) || 0) * 10)), '-w', file, '--', text]);
  }
  close() {}
}

function defaultEngine(platform = process.platform) {
  if (platform === 'win32') return new WindowsEngine();
  if (platform === 'darwin') return new MacEngine();
  for (const cmd of ['espeak-ng', 'espeak']) {
    const found = (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, cmd)));
    if (found) return new EspeakEngine(cmd);
  }
  return null;
}

// ---- synthesizer with a file cache ------------------------------------------
class Synthesizer {
  // engine: the computer's own voices. neural: optional NeuralVoices, used for
  // voices named "neural:<id>".
  constructor({ cacheDir, engine = defaultEngine(), neural = null, maxFiles = 400 }) {
    this.cacheDir = cacheDir;
    this.engine = engine;
    this.neural = neural;
    this.maxFiles = maxFiles;
    this.inFlight = new Map();
  }

  get available() { return Boolean(this.engine || (this.neural && this.neural.available)); }

  _engineFor(voice) {
    if (String(voice || '').startsWith('neural:')) {
      if (!this.neural || !this.neural.available) throw new Error('Natural voices are not available on this computer');
      return this.neural;
    }
    if (!this.engine) throw new Error('No text to speech on this computer');
    return this.engine;
  }

  async voices() {
    if (!this.engine) return [];
    if (!this._voices) this._voices = this.engine.voices().catch((err) => { this._voices = null; throw err; });
    return this._voices;
  }

  // Returns { file, durationMs, audio } for text, rendering it if not cached.
  async synthesize(text, { voice = '', rate = 0 } = {}) {
    const words = String(text || '').trim();
    if (!words) throw new Error('Nothing to say: the message is empty');
    const engine = this._engineFor(voice);
    const key = crypto.createHash('sha1').update(JSON.stringify([engine.name, voice, Number(rate) || 0, words])).digest('hex').slice(0, 20);
    const file = path.join(this.cacheDir, `${key}.wav`);
    if (!this.inFlight.has(key)) {
      this.inFlight.set(key, (async () => {
        if (!fs.existsSync(file)) {
          fs.mkdirSync(this.cacheDir, { recursive: true });
          const tmp = `${file}.${process.pid}.tmp.wav`;
          try {
            await engine.render(words, { voice, rate }, tmp);
            fs.renameSync(tmp, file);
          } finally { fs.rmSync(tmp, { force: true }); }
          this._prune();
        }
      })().finally(() => this.inFlight.delete(key)));
    }
    await this.inFlight.get(key);
    const audio = fs.readFileSync(file);
    const durationMs = wavDurationMs(audio);
    if (!durationMs) throw new Error('Text to speech made no sound');
    return { file, durationMs, audio };
  }

  _prune() {
    try {
      const files = fs.readdirSync(this.cacheDir).filter((f) => f.endsWith('.wav') && !f.includes('.tmp'));
      if (files.length <= this.maxFiles) return;
      const aged = files.map((f) => ({ f, t: fs.statSync(path.join(this.cacheDir, f)).mtimeMs })).sort((a, b) => a.t - b.t);
      for (const { f } of aged.slice(0, files.length - this.maxFiles)) fs.rmSync(path.join(this.cacheDir, f), { force: true });
    } catch { /* cache tidy-up is best effort */ }
  }

  close() { if (this.engine) this.engine.close(); if (this.neural) this.neural.close(); }
}

module.exports = { spellCall, spellClass, spellSection, spokenText, wavDurationMs, Synthesizer, WindowsEngine, MacEngine, EspeakEngine, defaultEngine, NATO };
