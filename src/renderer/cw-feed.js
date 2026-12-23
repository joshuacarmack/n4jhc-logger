// Runs on the audio thread: hands the radio's sound to the decoder's worker in
// blocks of a tenth of a second.
class CwFeed extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 10);
    this.block = new Float32Array(this.size);
    this.fill = 0;
    this.port.onmessage = (e) => { this.out = e.data; };
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || !this.out) return true;
    for (let i = 0; i < ch.length; i++) {
      this.block[this.fill++] = ch[i];
      if (this.fill === this.block.length) {
        this.out.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(this.size);
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('cw-feed', CwFeed);
