class WorkestraRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._active = true;
    this._chunkSize = 4096;
    this._left = new Float32Array(this._chunkSize);
    this._right = new Float32Array(this._chunkSize);
    this._offset = 0;

    this.port.onmessage = (ev) => {
      if (ev.data && ev.data.type === 'stop') {
        this._flush();
        this._active = false;
      }
    };
  }

  _flush() {
    if (this._offset <= 0) return;
    const l = this._left.slice(0, this._offset);
    const r = this._right.slice(0, this._offset);
    this.port.postMessage({ type: 'chunk', left: l, right: r }, [l.buffer, r.buffer]);
    this._offset = 0;
  }

  process(inputs) {
    if (!this._active) return false;
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;
    if (!inL || inL.length === 0) return true;

    let readIdx = 0;
    while (readIdx < inL.length) {
      const space = this._chunkSize - this._offset;
      const take = Math.min(space, inL.length - readIdx);
      this._left.set(inL.subarray(readIdx, readIdx + take), this._offset);
      this._right.set(inR.subarray(readIdx, readIdx + take), this._offset);
      this._offset += take;
      readIdx += take;
      if (this._offset >= this._chunkSize) {
        this._flush();
      }
    }
    return true;
  }
}

registerProcessor('workestra-recorder-processor', WorkestraRecorderProcessor);
