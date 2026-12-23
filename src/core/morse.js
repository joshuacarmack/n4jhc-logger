'use strict';

// Morse code, shared by the keyer (how long text takes to send) and the CW
// decoder. The decoder runs in a web worker, which has no require(), so this
// file and cw-decoder.js also work as plain scripts and set globals.
(function () {
  const MORSE = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
    K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
    U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
    0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
    '/': '-..-.', '?': '..--..', '.': '.-.-.-', ',': '--..--', '-': '-....-', ':': '---...', "'": '.----.',
    '(': '-.--.', ')': '-.--.-', '=': '-...-', '+': '.-.-.', '"': '.-..-.', '@': '.--.-.',
  };
  if (typeof module !== 'undefined') module.exports = { MORSE };
  else globalThis.CwMorse = { MORSE };
})();
