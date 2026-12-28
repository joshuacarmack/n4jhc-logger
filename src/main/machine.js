'use strict';

// A stable mark for this computer, so the log can tell when its folder was copied
// to another one. Only a hash is kept. Null if the computer won't say; copies are
// then caught when the stations meet (see _idTaken in src/net/sync-node.js).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function run(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

const READERS = {
  win32: () => /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'])),
  darwin: () => /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])),
  linux: () => /^(\S+)/.exec(fs.readFileSync('/etc/machine-id', 'utf8')),
};

function machineMark(platform = process.platform, readers = READERS) {
  try {
    const m = readers[platform]();
    return m ? crypto.createHash('sha256').update('n4jhc-machine:' + m[1]).digest('hex').slice(0, 32) : null;
  } catch {
    return null;
  }
}

module.exports = { machineMark };
