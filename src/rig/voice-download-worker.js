'use strict';

// Runs apart from the main process (an Electron utility process in the app, a
// worker thread in tests): downloads one Piper voice (.tar.bz2), unpacks the
// model, tokens and espeak-ng-data into <dir>/<id>, and reports progress.

const fs = require('node:fs');
const path = require('node:path');
const threads = require('node:worker_threads');

// Electron utility process: job in argv, messages through process.parentPort.
const utility = !threads.parentPort && process.parentPort;
const parentPort = utility ? { postMessage: (m) => process.parentPort.postMessage(m) } : threads.parentPort;
const workerData = utility ? JSON.parse(process.argv[process.argv.length - 1]) : threads.workerData;
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const tar = require('tar');
const bz2 = require('unbzip2-stream');

async function main() {
  const { url, id, dir } = workerData;
  const final = path.join(dir, id);
  const tmp = path.join(dir, `${id}.part`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    let last = 0;
    const count = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        const now = Date.now();
        if (now - last > 250) { last = now; parentPort.postMessage({ type: 'progress', received, total }); }
        cb(null, chunk);
      },
    });
    const keep = (p) => {
      const rest = p.split('/').slice(1).join('/');
      return rest === `${id}.onnx` || rest === 'tokens.txt' || rest === 'espeak-ng-data' || rest.startsWith('espeak-ng-data/');
    };
    await pipeline(Readable.fromWeb(res.body), count, bz2(), tar.x({ cwd: tmp, strip: 1, filter: keep }));
    if (!fs.existsSync(path.join(tmp, `${id}.onnx`)) || !fs.existsSync(path.join(tmp, 'tokens.txt'))) throw new Error('The download did not contain the voice');
    parentPort.postMessage({ type: 'progress', received, total: total || received });
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(tmp, final);
    parentPort.postMessage({ type: 'done' });
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const msg = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i.test(String(err && (err.cause?.code || err.message))) ? 'No internet: download voices before Field Day' : err.message;
    parentPort.postMessage({ type: 'error', error: msg });
  }
  if (utility) process.exit(0);
}

main();
