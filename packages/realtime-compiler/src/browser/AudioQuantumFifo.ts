// Zero-allocation variable-render-quantum output FIFO for AudioWorklet (design 10.1).
// The engine always renders whole plan quanta (128 frames), while Web Audio 1.1 may
// invoke AudioWorkletProcessor.process with any frame count.

export class AudioQuantumFifo {
  readonly channels: number;
  readonly quantum: number;
  readonly capacity: number;
  private readonly rings: Float32Array[];
  private readIndex = 0;
  private writeIndex = 0;
  private availableFrames = 0;

  constructor(channels: number, quantum = 128, capacity = 4096) {
    if (!Number.isInteger(channels) || (channels !== 1 && channels !== 2)) {
      throw new RangeError(`AudioQuantumFifo supports 1 or 2 channels, got ${channels}`);
    }
    if (!Number.isInteger(quantum) || quantum <= 0) {
      throw new RangeError(`AudioQuantumFifo requires positive integer quantum, got ${quantum}`);
    }
    if (!Number.isInteger(capacity) || capacity < quantum * 2) {
      throw new RangeError(`AudioQuantumFifo capacity ${capacity} must be at least 2 * quantum (${quantum * 2})`);
    }
    this.channels = channels;
    this.quantum = quantum;
    this.capacity = capacity;
    this.rings = [];
    for (let c = 0; c < channels; ++c) {
      this.rings.push(new Float32Array(capacity));
    }
  }

  get available(): number {
    return this.availableFrames;
  }

  reset(): void {
    this.readIndex = 0;
    this.writeIndex = 0;
    this.availableFrames = 0;
    for (let c = 0; c < this.channels; ++c) {
      this.rings[c].fill(0);
    }
  }

  /**
   * Produces output frames into `outputs` (array of per-channel Float32Arrays of
   * arbitrary length `frames`), calling `producePlanarQuantum` only in whole quanta.
   * `producePlanarQuantum` returns a planar Float32Array of length `channels * quantum`
   * (or null to emit silence). Allocates nothing during steady-state rendering.
   */
  renderBlock(
    outputs: readonly Float32Array[],
    producePlanarQuantum: () => Float32Array | null,
  ): boolean {
    if (outputs.length === 0) {
      return true;
    }
    const frames = outputs[0].length;
    if (frames === 0) {
      return true;
    }
    if (frames + this.quantum > this.capacity) {
      return false;
    }

    // Fast path: aligned 128-frame Web Audio call with empty FIFO avoids ring copies.
    if (this.availableFrames === 0 && frames === this.quantum) {
      const planar = producePlanarQuantum();
      if (planar === null) {
        this.fillSilence(outputs);
        return true;
      }
      for (let ch = 0; ch < outputs.length; ++ch) {
        const srcCh = ch < this.channels ? ch : this.channels - 1;
        const start = srcCh * this.quantum;
        outputs[ch].set(planar.subarray(start, start + this.quantum));
      }
      return true;
    }

    while (this.availableFrames < frames) {
      const planar = producePlanarQuantum();
      if (planar === null) {
        this.pushSilenceQuantum();
      } else {
        this.pushPlanarQuantum(planar);
      }
    }

    const firstPart = Math.min(frames, this.capacity - this.readIndex);
    const secondPart = frames - firstPart;
    for (let ch = 0; ch < outputs.length; ++ch) {
      const ring = this.rings[ch < this.channels ? ch : this.channels - 1];
      const target = outputs[ch];
      target.set(ring.subarray(this.readIndex, this.readIndex + firstPart), 0);
      if (secondPart > 0) {
        target.set(ring.subarray(0, secondPart), firstPart);
      }
    }
    this.readIndex = (this.readIndex + frames) % this.capacity;
    this.availableFrames -= frames;
    return true;
  }

  private pushPlanarQuantum(planar: Float32Array): void {
    const firstPart = Math.min(this.quantum, this.capacity - this.writeIndex);
    const secondPart = this.quantum - firstPart;
    for (let ch = 0; ch < this.channels; ++ch) {
      const ring = this.rings[ch];
      const srcOffset = ch * this.quantum;
      ring.set(planar.subarray(srcOffset, srcOffset + firstPart), this.writeIndex);
      if (secondPart > 0) {
        ring.set(planar.subarray(srcOffset + firstPart, srcOffset + this.quantum), 0);
      }
    }
    this.writeIndex = (this.writeIndex + this.quantum) % this.capacity;
    this.availableFrames += this.quantum;
  }

  private pushSilenceQuantum(): void {
    const firstPart = Math.min(this.quantum, this.capacity - this.writeIndex);
    const secondPart = this.quantum - firstPart;
    for (let ch = 0; ch < this.channels; ++ch) {
      const ring = this.rings[ch];
      ring.fill(0, this.writeIndex, this.writeIndex + firstPart);
      if (secondPart > 0) {
        ring.fill(0, 0, secondPart);
      }
    }
    this.writeIndex = (this.writeIndex + this.quantum) % this.capacity;
    this.availableFrames += this.quantum;
  }

  private fillSilence(outputs: readonly Float32Array[]): void {
    for (let ch = 0; ch < outputs.length; ++ch) {
      outputs[ch].fill(0);
    }
  }
}
