'use strict';

// Thin adapter so the log can use Node's built-in SQLite (node:sqlite) and fall
// back to better-sqlite3 if the runtime lacks it. Only the API subset that both
// share is used: exec(), prepare().run/get/all() with positional parameters.

function openDatabase(file) {
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file);
  } catch (err) {
    if (err && (err.code === 'ERR_UNKNOWN_BUILTIN_MODULE' || err.code === 'MODULE_NOT_FOUND')) {
      let Better;
      try {
        Better = require('better-sqlite3');
      } catch {
        throw new Error('No SQLite available: this runtime has no node:sqlite and better-sqlite3 is not installed.');
      }
      db = new Better(file);
    } else {
      throw err;
    }
  }
  // WAL plus FULL sync: once a write returns, it survives a power cut.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
  return db;
}

// Run fn inside a transaction. Works on both drivers.
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

module.exports = { openDatabase, transaction };
