/**
 * Web Audio AudioWorkletProcessor：将麦克风任意采样率实时重采样为 16 kHz 16-bit LE Mono PCM。
 * 每攒满 1600 个采样点（100ms）向主线程发送一次 ArrayBuffer，兼顾低延迟与低消息开销。
 */
class Pcm16kCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._targetRate = 16000;
    this._chunkSamples = 1600;
    this._buffer = new Int16Array(this._chunkSamples);
    this._writeOffset = 0;
    this._resamplePhase = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }
    const channelData = input[0];
    const ratio = sampleRate / this._targetRate;

    while (this._resamplePhase < channelData.length) {
      const idx = Math.floor(this._resamplePhase);
      const frac = this._resamplePhase - idx;
      const s0 = channelData[idx] || 0;
      const s1 = idx + 1 < channelData.length ? channelData[idx + 1] : s0;
      const sample = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      this._buffer[this._writeOffset++] =
        clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);

      if (this._writeOffset >= this._chunkSamples) {
        const out = this._buffer.slice(0);
        this.port.postMessage(out.buffer, [out.buffer]);
        this._writeOffset = 0;
      }
      this._resamplePhase += ratio;
    }
    this._resamplePhase -= channelData.length;
    return true;
  }
}

registerProcessor('pcm-16k-capture-processor', Pcm16kCaptureProcessor);
