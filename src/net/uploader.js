'use strict';

// Sends the log to the public dashboard Worker (dashboard/README.md) whenever
// internet is up. Every station runs one: the Worker keeps one row per QSO id
// and applies a change only if its rev is newer, so repeats from several
// stations are harmless and no single station has to stay up.

const { LogStore } = require('../core/log-store');
const { findDupes } = require('../core/scoring');
const { rulesFor, eventIdFor, isGeneral, isPublic } = require('../core/rules');

const BATCH = 450; // the Worker takes at most 500 events per request
const MIN_DELAY = 10 * 1000;
const MAX_DELAY = 2 * 60 * 1000;
const HEARTBEAT_MS = 2 * 60 * 1000; // the dashboard shows a station as live for 5 minutes
const EVENT_AGAIN_MS = 10 * 60 * 1000;

function dashTs(iso) {
  return iso.slice(0, 19).replace('T', ' ');
}

class Uploader {
  // getConfig(): { url, secret, event, stats, station } where event is the
  // shared event settings, stats the buildStats() result, station this station's settings.
  constructor({ store, getConfig, fetchImpl = fetch, now = () => Date.now() }) {
    this.store = store;
    this.getConfig = getConfig;
    this.fetch = fetchImpl;
    this.now = now;
    this.timer = null;
    this.delay = MIN_DELAY;
    this.running = false;
    this.last = {}; // the event settings and heartbeat last sent, and when
    this.status = { state: 'off', lastOk: null, lastError: null, pending: 0, sent: 0 };
  }

  start() {
    this._schedule(1000);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  // Ask for an upload soon, e.g. right after a QSO is logged.
  nudge() {
    if (this.status.state === 'ok' || this.status.state === 'off') this._schedule(1500);
  }

  _schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick().finally(() => this._schedule(this.delay)), ms);
  }

  _state() {
    return this.store.getMeta('upload_state', { vector: {}, sentDupe: {}, target: '' });
  }

  // Build the next batch: event settings and this station's heartbeat
  // when they changed or are due again, then every QSO changed since the last confirmed
  // upload, plus any QSO whose dupe flag has changed since it was sent (e.g. after two split networks met).
  buildBatch() {
    const cfg = this.getConfig();
    let st = this._state();
    // A new Worker URL or event starts the upload over from the beginning.
    const target = `${cfg.url}|${eventIdFor(cfg.event)}`;
    if (st.target !== target) st = { vector: {}, sentDupe: {}, target };

    const rules = rulesFor(cfg.event);
    const eventId = eventIdFor(cfg.event);
    const score = cfg.stats.score;
    const power = rules.power.find((p) => p.id === cfg.event.power) || rules.power.find((p) => p.id === 'low');
    const wfd = rules.scoring === 'objectives';
    // The dashboard scores sum(points) x power_mult + bonus. For Winter Field Day
    // power_mult carries (objective multipliers + 1) and bonus is 0.
    // chosen: when this event was picked; the newest pick is the one the public board shows.
    const evOut = { id: eventId, chosen: cfg.chosen || 0, contest: rules.contest, contest_name: rules.name, call: cfg.event.call, gota_call: wfd ? '' : (cfg.event.gotaCall || ''), class: cfg.event.class, section: cfg.event.section, power_mult: wfd ? score.multiplier : power.multiplier, bonus: score.bonus + score.gotaBonus, gota_bonus: score.gotaBonus, bonus_lines: (score.bonusLines || []).map((l) => ({ label: l.label, points: l.points })), club: cfg.event.club || '' };
    if (wfd) Object.assign(evOut, { om: score.om, objective_lines: (score.objectiveLines || []).map((l) => ({ label: l.label, om: l.om })) });
    const banned = new Set(rules.bannedModes || []);
    const events = [];
    const sent = { ...this.last };
    const t = this.now();
    const sendIfDue = (op, body, every) => {
      const text = JSON.stringify([target, body]);
      const was = this.last[op];
      if (was && was.text === text && t - was.at < every && t >= was.at) return;
      events.push({ op, [op]: body });
      sent[op] = { text, at: t };
    };
    sendIfDue('event', evOut, EVENT_AGAIN_MS);
    sendIfDue('station', { id: this.store.stationId, event: eventId, name: cfg.station.name || '', operator: cfg.station.operator || '', band: cfg.station.band, mode: cfg.station.mode, role: cfg.station.role }, HEARTBEAT_MS);
    const settings = events.length;

    const all = this.store.allQsos({ includeDeleted: true });
    const live = all.filter((q) => !q.deleted);
    const dupes = findDupes(live);
    const byId = new Map(all.map((q) => [q.id, q]));

    const changes = this.store.changesSince(st.vector, BATCH);
    const vector = { ...st.vector };
    const ids = new Set();
    for (const c of changes) {
      ids.add(c.qso_id);
      vector[c.origin] = Math.max(vector[c.origin] || 0, c.seq);
    }
    for (const q of live) {
      const was = st.sentDupe[q.id];
      if (was !== undefined && was !== (dupes.has(q.id) ? 1 : 0)) ids.add(q.id);
    }

    const sentDupe = { ...st.sentDupe };
    for (const id of [...ids].slice(0, BATCH)) {
      const q = byId.get(id);
      if (!q) {
        // Only a delete marker exists for it; nothing more to say than the delete.
        continue;
      }
      if (q.deleted) {
        events.push({ op: 'delete', id: q.id, rev: LogStore.revOf(q.version), event: eventId });
        delete sentDupe[q.id];
        continue;
      }
      const isDupe = dupes.has(q.id) ? 1 : 0;
      const gota = !wfd && q.role === 'gota' ? 1 : 0;
      events.push({
        op: 'upsert',
        qso: {
          id: q.id, rev: LogStore.revOf(q.version), event: eventId,
          call: q.call, band: q.band, mode: q.mode, operator: q.operator,
          // Special events send where the contact was in place of a section. Names,
          // cities and notes of the people worked never leave the stations.
          section: isGeneral(cfg.event) ? q.state : q.section,
          ts: dashTs(q.ts), ts_epoch: Math.floor(q.ts_epoch / 1000),
          points: isDupe || gota || banned.has(q.mode) ? 0 : (rules.pointsByModeGroup[q.mode_group] || 0),
          is_dupe: isDupe, gota, station: q.station_name || '', class: q.class, freq: q.freq_khz || null,
        },
      });
      sentDupe[q.id] = isDupe;
    }
    const pending = this.store.changesSince(vector, 1).length;
    return { events, next: { vector, sentDupe, target }, sent, qsoEvents: events.length - settings, more: pending > 0 };
  }

  async tick() {
    if (this.running) return;
    const cfg = this.getConfig();
    // The everyday log stays private: the dashboard keeps showing the last event.
    if (!cfg.url || !cfg.secret || !isPublic(cfg.event)) {
      this.status = { ...this.status, state: 'off', lastError: null };
      this.delay = MIN_DELAY;
      return;
    }
    this.running = true;
    try {
      for (let i = 0; i < 20; i++) {
        const batch = this.buildBatch();
        if (!batch.events.length) { this.store.setMeta('upload_state', batch.next); if (batch.more) continue; break; } // nothing new
        const res = await this.fetch(cfg.url.replace(/\/+$/, '') + '/ingest', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.secret}` },
          body: JSON.stringify({ events: batch.events }),
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(res.status === 401 ? 'Dashboard refused the ingest secret' : `Dashboard answered HTTP ${res.status} ${text.slice(0, 120)}`);
        }
        this.last = batch.sent;
        this.store.setMeta('upload_state', batch.next);
        this.status = { ...this.status, state: 'ok', lastOk: this.now(), lastError: null, sent: this.status.sent + batch.qsoEvents };
        if (!batch.more) break;
      }
      this.status.pending = this.store.changesSince(this._state().vector, 1000).length;
      this.delay = MIN_DELAY;
    } catch (err) {
      this.status = { ...this.status, state: 'error', lastError: err.name === 'TimeoutError' ? 'No answer from the dashboard' : (err.cause?.code || err.message) };
      this.status.pending = this.store.changesSince(this._state().vector, 1000).length;
      this.delay = Math.min(MAX_DELAY, this.delay * 2);
    } finally {
      this.running = false;
    }
  }
}

module.exports = { Uploader, dashTs };
