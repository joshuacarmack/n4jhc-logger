'use strict';

// The battery warning at the station: what to tell the operator when this
// computer is not on outside power. Pure, so it can be tested without a battery.

const LOW_PCT = 30;
const CRITICAL_PCT = 15;
const STAGES = ['battery', 'low', 'critical'];

function timeLeft(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return `about ${Math.max(1, Math.round(minutes))} min`;
  // The computer's estimate is rough, so round to 10 minutes.
  const tens = Math.round(minutes / 10) * 10;
  const h = Math.floor(tens / 60);
  const m = tens % 60;
  return `about ${h} h${m ? ` ${m} min` : ''}`;
}

// onBattery: true, false, or null when the computer can't say.
// pct and minutes: charge and time left, null when unknown.
// dismissed: the stage the operator last pressed OK on, or null. OK hides the
// bar until the next, more urgent stage; the badge at the top stays.
// Returns null when there is nothing to say.
function powerView({ onBattery, pct = null, minutes = null, dismissed = null }) {
  if (!onBattery) return null;
  const stage = pct == null ? 'battery' : pct <= CRITICAL_PCT ? 'critical' : pct <= LOW_PCT ? 'low' : 'battery';
  const left = [pct == null ? '' : `${pct}% left`, timeLeft(minutes)].filter(Boolean).join(', ');
  const title = { battery: 'Running on battery', low: 'Battery low', critical: 'Battery almost empty' }[stage];
  const text = {
    battery: 'This computer has no outside power. Check the power cord, the power strip and the generator.',
    low: 'Plug this computer in soon, or it will shut down.',
    critical: 'Plug this computer in now, or it will shut down.',
  }[stage];
  return { stage, pct, title: left ? `${title}: ${left}.` : `${title}.`, text, show: STAGES.indexOf(stage) > STAGES.indexOf(dismissed) };
}

module.exports = { powerView, LOW_PCT, CRITICAL_PCT };
