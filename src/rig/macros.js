'use strict';

// Function-key messages. In CW the text is keyed by the radio. In phone F1-F8
// either play the radio's voice memories T1-T8 or speak the `say` text with
// the computer's text to speech (Setup › Radio › Phone messages), with calls
// spelled phonetically. Placeholders:
//   {MYCALL} our call (the GOTA call on the GOTA station), {MYCLASS}, {MYSECT},
//   {MYPARK} our park (Parks on the Air), {CALL} the call in the entry line,
//   {OP} the operator.
const DEFAULT_MACROS = [
  { key: 'F1', label: 'CQ', cw: 'CQ FD {MYCALL} {MYCALL} FD', voice: 'T1 CQ', say: 'CQ Field Day, CQ Field Day, {MYCALL}, {MYCALL}, Field Day.' },
  { key: 'F2', label: 'Exch', cw: '{MYCLASS} {MYSECT}', voice: 'T2 Exchange', say: '{MYCLASS}, {MYSECT}.' },
  { key: 'F3', label: 'TU', cw: 'TU {MYCALL} FD', voice: 'T3 Thanks', say: 'Thank you. {MYCALL}, Field Day.' },
  { key: 'F4', label: 'My call', cw: '{MYCALL}', voice: 'T4 My call', say: '{MYCALL}.' },
  { key: 'F5', label: 'His call', cw: '{CALL}', voice: 'T5', say: '{CALL}' },
  { key: 'F6', label: 'Call+Exch', cw: '{CALL} {MYCLASS} {MYSECT}', voice: 'T6', say: '{CALL}, you are {MYCLASS}, {MYSECT}.' },
  { key: 'F7', label: '?', cw: '?', voice: 'T7', say: 'Your call again?' },
  { key: 'F8', label: 'AGN', cw: 'AGN', voice: 'T8 Again', say: 'Please say again.' },
];

// Messages for general and special event logs, kept apart from the Field Day
// ones so switching events never changes either set.
const GENERAL_MACROS = [
  { key: 'F1', label: 'CQ', cw: 'CQ CQ DE {MYCALL} {MYCALL} K', voice: 'T1 CQ', say: 'CQ, CQ, CQ, this is {MYCALL}, {MYCALL}, calling CQ and standing by.' },
  { key: 'F2', label: 'Report', cw: 'UR 5NN {MYSECT} K', voice: 'T2 Report', say: 'You are five nine in {MYSECT}.' },
  { key: 'F3', label: 'TU 73', cw: 'TU 73 DE {MYCALL}', voice: 'T3 Thanks', say: 'Thank you and seventy three. This is {MYCALL}.' },
  { key: 'F4', label: 'My call', cw: '{MYCALL}', voice: 'T4 My call', say: '{MYCALL}.' },
  { key: 'F5', label: 'His call', cw: '{CALL}', voice: 'T5', say: '{CALL}' },
  { key: 'F6', label: 'Call+Rpt', cw: '{CALL} UR 5NN {MYSECT} K', voice: 'T6', say: '{CALL}, you are five nine in {MYSECT}.' },
  { key: 'F7', label: '?', cw: '?', voice: 'T7', say: 'Your call again?' },
  { key: 'F8', label: 'AGN', cw: 'AGN', voice: 'T8 Again', say: 'Please say again.' },
];

// Parks on the Air: the general messages with a POTA CQ, and our park number on F8.
const POTA_MACROS = [
  { key: 'F1', label: 'CQ POTA', cw: 'CQ POTA DE {MYCALL} {MYCALL} K', voice: 'T1 CQ', say: 'CQ Parks on the Air, CQ Parks on the Air, this is {MYCALL}, {MYCALL}, calling CQ and standing by.' },
  ...GENERAL_MACROS.slice(1, 7),
  { key: 'F8', label: 'My park', cw: '{MYPARK}', voice: 'T8 My park', say: 'We are in park {MYPARK}.' },
];

function fillMacro(text, ctx) {
  return String(text || '').replace(/\{(MYCALL|MYCLASS|MYSECT|MYPARK|CALL|OP)\}/gi, (_, k) => {
    const v = { MYCALL: ctx.myCall, MYCLASS: ctx.myClass, MYSECT: ctx.mySection, MYPARK: ctx.myPark, CALL: ctx.call, OP: ctx.operator }[k.toUpperCase()];
    return String(v || '').toUpperCase();
  }).replace(/\s+/g, ' ').trim();
}

module.exports = { DEFAULT_MACROS, GENERAL_MACROS, POTA_MACROS, fillMacro };
