// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// Packing a message's fields into bytes and back. Bits go least significant first: the first field starts at bit 0
// of byte 0, and a field's lowest bit comes first. The last byte is padded with zero bits.
//
// decode() trusts nothing: a packet that is short, too long, has a length beyond the field's max, an enum value
// with no name, padding that is not zero or a string that is not UTF-8 is refused with a DecodeError.

import { normalize, message } from './schema.mjs';

export class DecodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DecodeError';
    this.code = code;
  }
}

export class EncodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EncodeError';
  }
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.pos = 0;
  }
  put(value, bits) {
    for (let i = 0; i < bits; i++) {
      const at = this.pos >> 3;
      if (at === this.bytes.length) this.bytes.push(0);
      if ((value >>> i) & 1) this.bytes[at] |= 1 << (this.pos & 7);
      this.pos++;
    }
  }
  done() {
    return Uint8Array.from(this.bytes);
  }
}

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  get(bits) {
    if (this.pos + bits > this.bytes.length * 8) throw new DecodeError('short', 'packet ends inside a field');
    let v = 0;
    for (let i = 0; i < bits; i++) {
      if ((this.bytes[this.pos >> 3] >> (this.pos & 7)) & 1) v += 2 ** i;
      this.pos++;
    }
    return v;
  }
}

const f32 = new DataView(new ArrayBuffer(4));

// Digits after the point that a scaled value can carry, so that 2137 * 0.01 reads 21.37 and not 21.370000000000001.
function decimals(f) {
  let d = 0;
  for (const x of [f.scale ?? 1, f.offset ?? 0]) {
    const s = String(x);
    const e = s.match(/e-(\d+)$/);
    const p = s.split('e')[0].split('.')[1];
    d = Math.max(d, (p ? p.length : 0) + (e ? Number(e[1]) : 0));
  }
  return Math.min(d, 15);
}

function range(f) {
  return f.type === 'int' ? [-(2 ** (f.bits - 1)), 2 ** (f.bits - 1) - 1] : [0, 2 ** f.bits - 1];
}

function putOne(w, f, v, path, opt) {
  switch (f.type) {
    case 'bool':
      if (v !== true && v !== false && v !== 0 && v !== 1) throw new EncodeError(`${path}: true or false`);
      w.put(v ? 1 : 0, 1);
      return;
    case 'enum': {
      let i = typeof v === 'string' ? f.values.indexOf(v) : v;
      if (!Number.isInteger(i) || i < 0 || i >= f.values.length)
        throw new EncodeError(`${path}: one of ${f.values.join(', ')}`);
      w.put(i, f.bits);
      return;
    }
    case 'f32':
      if (typeof v !== 'number') throw new EncodeError(`${path}: a number`);
      f32.setFloat32(0, v, true);
      w.put(f32.getUint32(0, true), 32);
      return;
    case 'uint':
    case 'int': {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new EncodeError(`${path}: a number`);
      let raw;
      if (opt.raw || (f.scale === undefined && f.offset === undefined)) {
        if (!Number.isInteger(v)) throw new EncodeError(`${path}: a whole number`);
        raw = v;
      } else {
        raw = Math.round((v - (f.offset ?? 0)) / (f.scale ?? 1));
      }
      const [lo, hi] = range(f);
      if (raw < lo || raw > hi) {
        if (!opt.clamp) throw new EncodeError(`${path}: ${v} does not fit (${lo}..${hi} raw)`);
        raw = Math.min(hi, Math.max(lo, raw));
      }
      w.put(raw < 0 ? raw + 2 ** f.bits : raw, f.bits);
      return;
    }
    case 'string':
    case 'bytes': {
      let b;
      if (f.type === 'string') {
        if (typeof v !== 'string') throw new EncodeError(`${path}: a string`);
        b = new TextEncoder().encode(v);
      } else {
        if (!(v instanceof Uint8Array) && !(Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)))
          throw new EncodeError(`${path}: bytes`);
        b = Uint8Array.from(v);
      }
      if (b.length > f.max) throw new EncodeError(`${path}: ${b.length} bytes, max ${f.max}`);
      w.put(b.length, f.lenBits);
      for (const x of b) w.put(x, 8);
      return;
    }
  }
}

function getOne(r, f, opt) {
  switch (f.type) {
    case 'bool':
      return r.get(1) === 1;
    case 'enum': {
      const i = r.get(f.bits);
      if (i >= f.values.length) throw new DecodeError('value', `${f.name}: no value ${i}`);
      return opt.raw ? i : f.values[i];
    }
    case 'f32':
      f32.setUint32(0, r.get(32), true);
      return f32.getFloat32(0, true);
    case 'uint':
    case 'int': {
      let raw = r.get(f.bits);
      if (f.type === 'int' && raw >= 2 ** (f.bits - 1)) raw -= 2 ** f.bits;
      if (opt.raw || (f.scale === undefined && f.offset === undefined)) return raw;
      return Number((raw * (f.scale ?? 1) + (f.offset ?? 0)).toFixed(decimals(f)));
    }
    case 'string':
    case 'bytes': {
      const n = r.get(f.lenBits);
      if (n > f.max) throw new DecodeError('length', `${f.name}: ${n} bytes, max ${f.max}`);
      const b = new Uint8Array(n);
      for (let i = 0; i < n; i++) b[i] = r.get(8);
      if (f.type === 'bytes') return b;
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(b);
      } catch {
        throw new DecodeError('value', `${f.name}: not UTF-8`);
      }
    }
  }
}

// values: { field: value }. Numbers with a scale or an offset are given as what they measure (21.37 for a
// temperature in hundredths), unless raw is set. An enum is given by its name or its number.
export function encode(schema, ref, values, opt = {}) {
  const m = message(schema, ref);
  const w = new BitWriter();
  for (const f of m.fields) {
    const v = values?.[f.name];
    if (v === undefined) throw new EncodeError(`${m.name}.${f.name}: missing`);
    if (f.count) {
      if (!Array.isArray(v) || v.length !== f.count) throw new EncodeError(`${m.name}.${f.name}: a list of ${f.count}`);
      v.forEach((x, i) => putOne(w, f, x, `${m.name}.${f.name}[${i}]`, opt));
    } else putOne(w, f, v, `${m.name}.${f.name}`, opt);
  }
  return w.done();
}

export function decode(schema, ref, bytes, opt = {}) {
  const m = message(schema, ref);
  if (!(bytes instanceof Uint8Array)) bytes = Uint8Array.from(bytes);
  const r = new BitReader(bytes);
  const values = {};
  for (const f of m.fields) {
    if (f.count) {
      values[f.name] = [];
      for (let i = 0; i < f.count; i++) values[f.name].push(getOne(r, f, opt));
    } else values[f.name] = getOne(r, f, opt);
  }
  if (bytes.length !== Math.ceil(r.pos / 8)) throw new DecodeError('long', `${m.name}: ${bytes.length} bytes, fields take ${Math.ceil(r.pos / 8)}`);
  for (let p = r.pos; p < bytes.length * 8; p++)
    if ((bytes[p >> 3] >> (p & 7)) & 1) throw new DecodeError('padding', `${m.name}: padding bits are not zero`);
  return { message: m.name, id: m.id, values };
}

export { normalize };
