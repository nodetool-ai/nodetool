// Lock-free seqlock parameter table over SharedArrayBuffer for page <-> AudioWorklet
// communication when crossOriginIsolated is true (design 14.5, 11.1, 11.4).

export const SHARED_PARAM_TABLE_MAGIC = 0x4e545054; // "NTPT"
export const SHARED_PARAM_TABLE_VERSION = 1;
export const SHARED_PARAM_HEADER_WORDS = 5;
export const SHARED_PARAM_ENTRY_WORDS = 4;

const MAGIC_WORD = 0;
const VERSION_WORD = 1;
const CAPACITY_WORD = 2;
const GLOBAL_SEQ_WORD = 3;
const EPOCH_WORD = 4;

const ENTRY_SEQ_OFFSET = 0;
const ENTRY_SLOT_ID_OFFSET = 1;
const ENTRY_VALUE_BITS_OFFSET = 2;
const ENTRY_REVISION_OFFSET = 3;

const scratchBuffer = new ArrayBuffer(4);
const scratchF32 = new Float32Array(scratchBuffer);
const scratchI32 = new Int32Array(scratchBuffer);

export function floatToInt32Bits(value: number): number {
  scratchF32[0] = value;
  return scratchI32[0];
}

export function int32BitsToFloat(bits: number): number {
  scratchI32[0] = bits;
  return scratchF32[0];
}

export function sharedParamBufferByteLength(capacity: number): number {
  if (!Number.isInteger(capacity) || capacity <= 0 || capacity > 65536) {
    throw new RangeError(`Invalid shared parameter capacity: ${capacity}`);
  }
  return (SHARED_PARAM_HEADER_WORDS + capacity * SHARED_PARAM_ENTRY_WORDS) * Int32Array.BYTES_PER_ELEMENT;
}

export function createSharedParamBuffer(capacity = 256): SharedArrayBuffer {
  const SabCtor = globalThis.SharedArrayBuffer;
  if (SabCtor === undefined) {
    throw new Error("SharedArrayBuffer is unavailable in this environment");
  }
  const buffer = new SabCtor(sharedParamBufferByteLength(capacity));
  const words = new Int32Array(buffer);
  Atomics.store(words, MAGIC_WORD, SHARED_PARAM_TABLE_MAGIC);
  Atomics.store(words, VERSION_WORD, SHARED_PARAM_TABLE_VERSION);
  Atomics.store(words, CAPACITY_WORD, capacity);
  Atomics.store(words, GLOBAL_SEQ_WORD, 0);
  Atomics.store(words, EPOCH_WORD, 0);
  for (let i = 0; i < capacity; ++i) {
    const base = SHARED_PARAM_HEADER_WORDS + i * SHARED_PARAM_ENTRY_WORDS;
    Atomics.store(words, base + ENTRY_SEQ_OFFSET, 0);
    Atomics.store(words, base + ENTRY_SLOT_ID_OFFSET, -1);
    Atomics.store(words, base + ENTRY_VALUE_BITS_OFFSET, 0);
    Atomics.store(words, base + ENTRY_REVISION_OFFSET, 0);
  }
  return buffer;
}

export class SharedParamWriter {
  private readonly words: Int32Array;
  private readonly capacity: number;
  private readonly slotToEntry = new Map<number, number>();
  private readonly lastValues = new Map<number, number>();

  constructor(readonly buffer: SharedArrayBuffer) {
    this.words = new Int32Array(buffer);
    if (
      Atomics.load(this.words, MAGIC_WORD) !== SHARED_PARAM_TABLE_MAGIC ||
      Atomics.load(this.words, VERSION_WORD) !== SHARED_PARAM_TABLE_VERSION
    ) {
      throw new Error("Invalid SharedParamTable header");
    }
    this.capacity = Atomics.load(this.words, CAPACITY_WORD);
  }

  get maxSlots(): number {
    return this.capacity;
  }

  configureSlots(
    slotIds: readonly number[],
    initialValues?: readonly number[],
    epoch?: number,
  ): void {
    if (slotIds.length > this.capacity) {
      throw new RangeError(`Plan requires ${slotIds.length} params, exceeding shared capacity ${this.capacity}`);
    }
    this.slotToEntry.clear();
    this.lastValues.clear();
    for (let i = 0; i < this.capacity; ++i) {
      const base = SHARED_PARAM_HEADER_WORDS + i * SHARED_PARAM_ENTRY_WORDS;
      const slotId = i < slotIds.length ? slotIds[i] : -1;
      const value = i < slotIds.length && initialValues !== undefined ? initialValues[i] : 0;
      const bits = floatToInt32Bits(value);
      Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
      Atomics.store(this.words, base + ENTRY_SLOT_ID_OFFSET, slotId);
      Atomics.store(this.words, base + ENTRY_VALUE_BITS_OFFSET, bits);
      Atomics.add(this.words, base + ENTRY_REVISION_OFFSET, 1);
      Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
      if (slotId >= 0) {
        this.slotToEntry.set(slotId, i);
        this.lastValues.set(slotId, value);
      }
    }
    if (epoch !== undefined) {
      Atomics.store(this.words, EPOCH_WORD, epoch | 0);
    } else {
      Atomics.add(this.words, EPOCH_WORD, 1);
    }
    Atomics.add(this.words, GLOBAL_SEQ_WORD, 1);
  }

  setSlotValue(slotId: number, value: number): boolean {
    if (!Number.isFinite(value)) {
      return false;
    }
    let entryIndex = this.slotToEntry.get(slotId);
    if (entryIndex === undefined) {
      if (this.slotToEntry.size >= this.capacity) {
        return false;
      }
      entryIndex = this.slotToEntry.size;
      this.slotToEntry.set(slotId, entryIndex);
    }
    const previous = this.lastValues.get(slotId);
    if (previous !== undefined && Object.is(previous, value)) {
      return true;
    }
    const base = SHARED_PARAM_HEADER_WORDS + entryIndex * SHARED_PARAM_ENTRY_WORDS;
    const bits = floatToInt32Bits(value);
    Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
    Atomics.store(this.words, base + ENTRY_SLOT_ID_OFFSET, slotId);
    Atomics.store(this.words, base + ENTRY_VALUE_BITS_OFFSET, bits);
    Atomics.add(this.words, base + ENTRY_REVISION_OFFSET, 1);
    Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
    Atomics.add(this.words, GLOBAL_SEQ_WORD, 1);
    this.lastValues.set(slotId, value);
    return true;
  }

  getRevision(slotId: number): number {
    const entryIndex = this.slotToEntry.get(slotId);
    if (entryIndex === undefined) {
      return 0;
    }
    const base = SHARED_PARAM_HEADER_WORDS + entryIndex * SHARED_PARAM_ENTRY_WORDS;
    return Atomics.load(this.words, base + ENTRY_REVISION_OFFSET);
  }

  /** Test hook matching native seqlock holdWriteForTest (section 15). */
  holdWriteForTest(slotId: number): boolean {
    const entryIndex = this.slotToEntry.get(slotId);
    if (entryIndex === undefined) {
      return false;
    }
    const base = SHARED_PARAM_HEADER_WORDS + entryIndex * SHARED_PARAM_ENTRY_WORDS;
    const seq = Atomics.load(this.words, base + ENTRY_SEQ_OFFSET);
    if ((seq & 1) === 0) {
      Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
      Atomics.add(this.words, GLOBAL_SEQ_WORD, 1);
    }
    return true;
  }

  releaseWriteForTest(slotId: number): boolean {
    const entryIndex = this.slotToEntry.get(slotId);
    if (entryIndex === undefined) {
      return false;
    }
    const base = SHARED_PARAM_HEADER_WORDS + entryIndex * SHARED_PARAM_ENTRY_WORDS;
    const seq = Atomics.load(this.words, base + ENTRY_SEQ_OFFSET);
    if ((seq & 1) !== 0) {
      Atomics.add(this.words, base + ENTRY_SEQ_OFFSET, 1);
      Atomics.add(this.words, GLOBAL_SEQ_WORD, 1);
    }
    return true;
  }
}

export interface SharedParamReadStats {
  readonly applied: number;
  readonly contended: number;
}

export class SharedParamReader {
  private readonly words: Int32Array;
  private readonly capacity: number;
  private readonly seenRevisions: Int32Array;
  private lastGlobalSeq = -1;
  private expectedEpoch: number | null = null;

  constructor(buffer: SharedArrayBuffer) {
    this.words = new Int32Array(buffer);
    if (
      Atomics.load(this.words, MAGIC_WORD) !== SHARED_PARAM_TABLE_MAGIC ||
      Atomics.load(this.words, VERSION_WORD) !== SHARED_PARAM_TABLE_VERSION
    ) {
      throw new Error("Invalid SharedParamTable header");
    }
    this.capacity = Atomics.load(this.words, CAPACITY_WORD);
    this.seenRevisions = new Int32Array(this.capacity);
  }

  resetCursor(expectedEpoch?: number): void {
    this.lastGlobalSeq = -1;
    this.seenRevisions.fill(0);
    this.expectedEpoch = expectedEpoch !== undefined ? (expectedEpoch | 0) : null;
  }

  /**
   * Bounded lock-free read (section 10.3, 11.4): at most two read attempts per
   * entry. Contended entries retain their prior value without blocking.
   */
  readUpdated(onValue: (slotId: number, value: number) => void): SharedParamReadStats {
    if (this.expectedEpoch !== null) {
      const tableEpoch = Atomics.load(this.words, EPOCH_WORD);
      if (tableEpoch !== this.expectedEpoch) {
        return { applied: 0, contended: 0 };
      }
    }
    const globalSeq = Atomics.load(this.words, GLOBAL_SEQ_WORD);
    if (globalSeq === this.lastGlobalSeq) {
      return { applied: 0, contended: 0 };
    }
    let applied = 0;
    let contended = 0;
    for (let i = 0; i < this.capacity; ++i) {
      const base = SHARED_PARAM_HEADER_WORDS + i * SHARED_PARAM_ENTRY_WORDS;
      let readOk = false;
      let slotId = -1;
      let valueBits = 0;
      let revision = 0;
      for (let attempt = 0; attempt < 2; ++attempt) {
        const s1 = Atomics.load(this.words, base + ENTRY_SEQ_OFFSET);
        if ((s1 & 1) !== 0) {
          continue;
        }
        slotId = Atomics.load(this.words, base + ENTRY_SLOT_ID_OFFSET);
        valueBits = Atomics.load(this.words, base + ENTRY_VALUE_BITS_OFFSET);
        revision = Atomics.load(this.words, base + ENTRY_REVISION_OFFSET);
        const s2 = Atomics.load(this.words, base + ENTRY_SEQ_OFFSET);
        if (s1 === s2) {
          readOk = true;
          break;
        }
      }
      if (!readOk) {
        ++contended;
        continue;
      }
      if (slotId < 0 || revision === this.seenRevisions[i]) {
        continue;
      }
      this.seenRevisions[i] = revision;
      const value = int32BitsToFloat(valueBits);
      if (Number.isFinite(value)) {
        onValue(slotId, value);
        ++applied;
      }
    }
    if (contended === 0) {
      this.lastGlobalSeq = globalSeq;
    }
    return { applied, contended };
  }
}
