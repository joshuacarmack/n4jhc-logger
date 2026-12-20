'use strict';

// Function-key messages. In CW the text is keyed by the radio; in phone F1-F8
// play the radio's voice memories T1-T8. Placeholders:
//   {MYCALL} our call (the GOTA call on the GOTA station), {MYCLASS}, {MYSECT},
//   {CALL} the call in the entry line, {OP} the operator.
const DEFAULT_MACROS = [
  { key: 'F1', label: 'CQ', cw: 'CQ FD {MYCALL} {MYCALL} FD', voice: 'T1 CQ' },
  { key: 'F2', label: 'Exch', cw: '{MYCLASS} {MYSECT}', voice: 'T2 Exchange' },
  { key: 'F3', label: 'TU', cw: 'TU {MYCALL} FD', voice: 'T3 Thanks' },
  { key: 'F4', label: 'My call', cw: '{MYCALL}', voice: 'T4 My call' },
  { key: 'F5', label: 'His call', cw: '{CALL}', voice: 'T5' },
  { key: 'F6', label: 'Call+Exch', cw: '{CALL} {MYCLASS} {MYSECT}', voice: 'T6' },
  { key: 'F7', label: '?', cw: '?', voice: 'T7' },
  { key: 'F8', label: 'AGN', cw: 'AGN', voice: 'T8 Again' },
];

function fillMacro(text, ctx) {
  return String(text || '').replace(/\{(MYCALL|MYCLASS|MYSECT|CALL|OP)\}/gi, (_, k) => {
    const v = { MYCALL: ctx.myCall, MYCLASS: ctx.myClass, MYSECT: ctx.mySection, CALL: ctx.call, OP: ctx.operator }[k.toUpperCase()];
    return String(v || '').toUpperCase();
  }).replace(/\s+/g, ' ').trim();
}

module.exports = { DEFAULT_MACROS, fillMacro };
