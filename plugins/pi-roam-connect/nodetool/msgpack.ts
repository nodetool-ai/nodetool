// Minimal pure-TypeScript MessagePack encoder and decoder for NodeTool's /ws binary protocol.
// Matches NodeTool's msgpackr configuration (plain objects, no record extensions).

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export interface MsgPackExt {
	readonly type: number;
	readonly data: Uint8Array;
}

class ByteWriter {
	private buffer: Uint8Array;
	private view: DataView;
	private offset: number;

	constructor(initialCapacity = 256) {
		this.buffer = new Uint8Array(initialCapacity);
		this.view = new DataView(this.buffer.buffer);
		this.offset = 0;
	}

	private ensure(extra: number): void {
		const needed = this.offset + extra;
		if (needed <= this.buffer.byteLength) {
			return;
		}
		let nextSize = this.buffer.byteLength * 2;
		while (nextSize < needed) {
			nextSize *= 2;
		}
		const next = new Uint8Array(nextSize);
		next.set(this.buffer.subarray(0, this.offset));
		this.buffer = next;
		this.view = new DataView(this.buffer.buffer);
	}

	u8(value: number): void {
		this.ensure(1);
		this.buffer[this.offset++] = value & 0xff;
	}

	i8(value: number): void {
		this.ensure(1);
		this.view.setInt8(this.offset, value);
		this.offset += 1;
	}

	u16(value: number): void {
		this.ensure(2);
		this.view.setUint16(this.offset, value, false);
		this.offset += 2;
	}

	i16(value: number): void {
		this.ensure(2);
		this.view.setInt16(this.offset, value, false);
		this.offset += 2;
	}

	u32(value: number): void {
		this.ensure(4);
		this.view.setUint32(this.offset, value, false);
		this.offset += 4;
	}

	i32(value: number): void {
		this.ensure(4);
		this.view.setInt32(this.offset, value, false);
		this.offset += 4;
	}

	u64(value: bigint): void {
		this.ensure(8);
		this.view.setBigUint64(this.offset, value, false);
		this.offset += 8;
	}

	i64(value: bigint): void {
		this.ensure(8);
		this.view.setBigInt64(this.offset, value, false);
		this.offset += 8;
	}

	f64(value: number): void {
		this.ensure(8);
		this.view.setFloat64(this.offset, value, false);
		this.offset += 8;
	}

	bytes(data: Uint8Array): void {
		this.ensure(data.byteLength);
		this.buffer.set(data, this.offset);
		this.offset += data.byteLength;
	}

	finish(): Uint8Array {
		return this.buffer.slice(0, this.offset);
	}
}

function writeString(writer: ByteWriter, value: string): void {
	const encoded = textEncoder.encode(value);
	const len = encoded.byteLength;
	if (len <= 0x1f) {
		writer.u8(0xa0 | len);
	} else if (len <= 0xff) {
		writer.u8(0xd9);
		writer.u8(len);
	} else if (len <= 0xffff) {
		writer.u8(0xda);
		writer.u16(len);
	} else if (len <= 0xffffffff) {
		writer.u8(0xdb);
		writer.u32(len);
	} else {
		throw new RangeError(`MessagePack string too long: ${len} bytes`);
	}
	writer.bytes(encoded);
}

function writeBinary(writer: ByteWriter, data: Uint8Array): void {
	const len = data.byteLength;
	if (len <= 0xff) {
		writer.u8(0xc4);
		writer.u8(len);
	} else if (len <= 0xffff) {
		writer.u8(0xc5);
		writer.u16(len);
	} else if (len <= 0xffffffff) {
		writer.u8(0xc6);
		writer.u32(len);
	} else {
		throw new RangeError(`MessagePack binary too long: ${len} bytes`);
	}
	writer.bytes(data);
}

function writeNumber(writer: ByteWriter, value: number): void {
	if (Number.isInteger(value) && Number.isSafeInteger(value)) {
		if (value >= 0) {
			if (value <= 0x7f) {
				writer.u8(value);
			} else if (value <= 0xff) {
				writer.u8(0xcc);
				writer.u8(value);
			} else if (value <= 0xffff) {
				writer.u8(0xcd);
				writer.u16(value);
			} else if (value <= 0xffffffff) {
				writer.u8(0xce);
				writer.u32(value);
			} else {
				writer.u8(0xcf);
				writer.u64(BigInt(value));
			}
			return;
		}
		if (value >= -32) {
			writer.u8(0x100 + value);
		} else if (value >= -0x80) {
			writer.u8(0xd0);
			writer.i8(value);
		} else if (value >= -0x8000) {
			writer.u8(0xd1);
			writer.i16(value);
		} else if (value >= -0x80000000) {
			writer.u8(0xd2);
			writer.i32(value);
		} else {
			writer.u8(0xd3);
			writer.i64(BigInt(value));
		}
		return;
	}
	writer.u8(0xcb);
	writer.f64(value);
}

function writeDate(writer: ByteWriter, date: Date): void {
	const ms = date.getTime();
	const sec = Math.floor(ms / 1000);
	const ns = (ms - sec * 1000) * 1_000_000;
	if (sec >= 0 && sec <= 0xffffffff && ns === 0) {
		writer.u8(0xd6);
		writer.i8(-1);
		writer.u32(sec);
		return;
	}
	if (sec >= 0 && sec <= 0x3ffffffff) {
		const high = (BigInt(ns) << 34n) | BigInt(sec);
		writer.u8(0xd7);
		writer.i8(-1);
		writer.u64(high);
		return;
	}
	writer.u8(0xc7);
	writer.u8(12);
	writer.i8(-1);
	writer.u32(ns);
	writer.i64(BigInt(sec));
}

function writeValue(writer: ByteWriter, value: unknown): void {
	if (value === null || value === undefined) {
		writer.u8(0xc0);
		return;
	}
	switch (typeof value) {
		case "boolean":
			writer.u8(value ? 0xc3 : 0xc2);
			return;
		case "number":
			writeNumber(writer, value);
			return;
		case "bigint":
			if (value >= 0n && value <= 0xffffffffffffffffn) {
				writer.u8(0xcf);
				writer.u64(value);
				return;
			}
			if (value >= -0x8000000000000000n && value < 0n) {
				writer.u8(0xd3);
				writer.i64(value);
				return;
			}
			throw new RangeError(`MessagePack bigint out of 64-bit range: ${value.toString()}`);
		case "string":
			writeString(writer, value);
			return;
		case "object":
			break;
		default:
			throw new TypeError(`Unsupported MessagePack value type: ${typeof value}`);
	}

	if (value instanceof Uint8Array) {
		writeBinary(writer, value);
		return;
	}
	if (ArrayBuffer.isView(value)) {
		writeBinary(writer, new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
		return;
	}
	if (value instanceof ArrayBuffer) {
		writeBinary(writer, new Uint8Array(value));
		return;
	}
	if (value instanceof Date) {
		writeDate(writer, value);
		return;
	}
	if (Array.isArray(value)) {
		const len = value.length;
		if (len <= 0x0f) {
			writer.u8(0x90 | len);
		} else if (len <= 0xffff) {
			writer.u8(0xdc);
			writer.u16(len);
		} else {
			writer.u8(0xdd);
			writer.u32(len);
		}
		for (const item of value) {
			writeValue(writer, item);
		}
		return;
	}

	// Omit undefined object properties so optional fields match JSON / Zod .optional() expectations.
	const entries: Array<[string, unknown]> = [];
	for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
		if (entryValue !== undefined) {
			entries.push([key, entryValue]);
		}
	}
	const len = entries.length;
	if (len <= 0x0f) {
		writer.u8(0x80 | len);
	} else if (len <= 0xffff) {
		writer.u8(0xde);
		writer.u16(len);
	} else {
		writer.u8(0xdf);
		writer.u32(len);
	}
	for (const [key, entryValue] of entries) {
		writeString(writer, key);
		writeValue(writer, entryValue);
	}
}

/** Encode a JavaScript value into MessagePack bytes. */
export function encodeMsgPack(value: unknown): Uint8Array {
	const writer = new ByteWriter();
	writeValue(writer, value);
	return writer.finish();
}

class ByteReader {
	private readonly bytes: Uint8Array;
	private readonly view: DataView;
	private offset: number;

	constructor(bytes: Uint8Array) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.offset = 0;
	}

	private require(length: number): void {
		if (this.offset + length > this.bytes.byteLength) {
			throw new RangeError(
				`Truncated MessagePack input at offset ${this.offset}: needed ${length} byte(s), have ${this.bytes.byteLength - this.offset}`,
			);
		}
	}

	u8(): number {
		this.require(1);
		const value = this.bytes[this.offset]!;
		this.offset += 1;
		return value;
	}

	i8(): number {
		this.require(1);
		const value = this.view.getInt8(this.offset);
		this.offset += 1;
		return value;
	}

	u16(): number {
		this.require(2);
		const value = this.view.getUint16(this.offset, false);
		this.offset += 2;
		return value;
	}

	i16(): number {
		this.require(2);
		const value = this.view.getInt16(this.offset, false);
		this.offset += 2;
		return value;
	}

	u32(): number {
		this.require(4);
		const value = this.view.getUint32(this.offset, false);
		this.offset += 4;
		return value;
	}

	i32(): number {
		this.require(4);
		const value = this.view.getInt32(this.offset, false);
		this.offset += 4;
		return value;
	}

	u64(): number | bigint {
		this.require(8);
		const value = this.view.getBigUint64(this.offset, false);
		this.offset += 8;
		return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
	}

	i64(): number | bigint {
		this.require(8);
		const value = this.view.getBigInt64(this.offset, false);
		this.offset += 8;
		if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
			return Number(value);
		}
		return value;
	}

	f32(): number {
		this.require(4);
		const value = this.view.getFloat32(this.offset, false);
		this.offset += 4;
		return value;
	}

	f64(): number {
		this.require(8);
		const value = this.view.getFloat64(this.offset, false);
		this.offset += 8;
		return value;
	}

	slice(length: number): Uint8Array {
		this.require(length);
		const result = this.bytes.slice(this.offset, this.offset + length);
		this.offset += length;
		return result;
	}

	str(length: number): string {
		this.require(length);
		const slice = this.bytes.subarray(this.offset, this.offset + length);
		this.offset += length;
		return textDecoder.decode(slice);
	}

	readExt(length: number): Date | MsgPackExt {
		const type = this.i8();
		const data = this.slice(length);
		if (type === -1) {
			const extView = new DataView(data.buffer, data.byteOffset, data.byteLength);
			if (length === 4) {
				return new Date(extView.getUint32(0, false) * 1000);
			}
			if (length === 8) {
				const raw = extView.getBigUint64(0, false);
				const ns = Number(raw >> 34n);
				const sec = Number(raw & 0x3ffffffffn);
				return new Date(sec * 1000 + Math.floor(ns / 1_000_000));
			}
			if (length === 12) {
				const ns = extView.getUint32(0, false);
				const sec = Number(extView.getBigInt64(4, false));
				return new Date(sec * 1000 + Math.floor(ns / 1_000_000));
			}
		}
		return { type, data };
	}

	readArray(length: number): unknown[] {
		const out: unknown[] = new Array(length);
		for (let index = 0; index < length; index += 1) {
			out[index] = this.readValue();
		}
		return out;
	}

	readMap(length: number): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (let index = 0; index < length; index += 1) {
			const rawKey = this.readValue();
			const key = typeof rawKey === "string" ? rawKey : String(rawKey);
			const value = this.readValue();
			Object.defineProperty(out, key, {
				value,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		return out;
	}

	readValue(): unknown {
		const prefix = this.u8();
		if (prefix <= 0x7f) {
			return prefix;
		}
		if (prefix >= 0xe0) {
			return prefix - 0x100;
		}
		if (prefix >= 0xa0 && prefix <= 0xbf) {
			return this.str(prefix & 0x1f);
		}
		if (prefix >= 0x90 && prefix <= 0x9f) {
			return this.readArray(prefix & 0x0f);
		}
		if (prefix >= 0x80 && prefix <= 0x8f) {
			return this.readMap(prefix & 0x0f);
		}
		switch (prefix) {
			case 0xc0:
				return null;
			case 0xc2:
				return false;
			case 0xc3:
				return true;
			case 0xc4:
				return this.slice(this.u8());
			case 0xc5:
				return this.slice(this.u16());
			case 0xc6:
				return this.slice(this.u32());
			case 0xc7:
				return this.readExt(this.u8());
			case 0xc8:
				return this.readExt(this.u16());
			case 0xc9:
				return this.readExt(this.u32());
			case 0xca:
				return this.f32();
			case 0xcb:
				return this.f64();
			case 0xcc:
				return this.u8();
			case 0xcd:
				return this.u16();
			case 0xce:
				return this.u32();
			case 0xcf:
				return this.u64();
			case 0xd0:
				return this.i8();
			case 0xd1:
				return this.i16();
			case 0xd2:
				return this.i32();
			case 0xd3:
				return this.i64();
			case 0xd4:
				return this.readExt(1);
			case 0xd5:
				return this.readExt(2);
			case 0xd6:
				return this.readExt(4);
			case 0xd7:
				return this.readExt(8);
			case 0xd8:
				return this.readExt(16);
			case 0xd9:
				return this.str(this.u8());
			case 0xda:
				return this.str(this.u16());
			case 0xdb:
				return this.str(this.u32());
			case 0xdc:
				return this.readArray(this.u16());
			case 0xdd:
				return this.readArray(this.u32());
			case 0xde:
				return this.readMap(this.u16());
			case 0xdf:
				return this.readMap(this.u32());
			default:
				throw new RangeError(`Invalid MessagePack prefix byte: 0x${prefix.toString(16)}`);
		}
	}

	get remaining(): number {
		return this.bytes.byteLength - this.offset;
	}
}

/** Decode a single MessagePack value from binary bytes. */
export function decodeMsgPack(input: Uint8Array | ArrayBuffer): unknown {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	const reader = new ByteReader(bytes);
	const value = reader.readValue();
	if (reader.remaining > 0) {
		throw new RangeError(`Unexpected ${reader.remaining} trailing byte(s) after MessagePack value`);
	}
	return value;
}
