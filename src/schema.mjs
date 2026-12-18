// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// A schema describes the messages of one firmware build: each message is a predefined MQTT-SN topic id and a
// list of fields packed bit by bit, without keys or tags. normalize() checks a schema and works out its layout;
// its hash names the wire format, so a gateway that knows a device's build knows how to read its packets.

export class SchemaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchemaError';
  }
}

const NAME = /^[a-z][a-z0-9_]*$/;
const SCALARS = new Set(['uint', 'int', 'bool', 'enum', 'f32']);
const VARIABLE = new Set(['string', 'bytes']);
const DIRS = new Set(['up', 'down', 'both']);

// The core messages every device has (core.mjs) are numbered 1, 2, 3 … in their own domain like any schema's, and
// travel on topic id CORE_FIRST + id; a schema's own ids are its topic ids, below CORE_FIRST.
export const CORE_FIRST = 0xff00;

// The fewest bits that hold every number from 0 to n.
export function bitsFor(n) {
  let b = 1;
  while (2 ** b <= n) b++;
  return b;
}

function fail(where, what) {
  throw new SchemaError(`${where}: ${what}`);
}

function isInt(v, lo, hi) {
  return Number.isInteger(v) && v >= lo && v <= hi;
}

function field(f, where) {
  if (!f || typeof f !== 'object') fail(where, 'a field must be an object');
  if (typeof f.name !== 'string' || !NAME.test(f.name)) fail(where, 'name must be lower case letters, digits and _');
  where = `${where} (${f.name})`;
  const type = f.type;
  if (!SCALARS.has(type) && !VARIABLE.has(type)) fail(where, `unknown type ${JSON.stringify(type)}`);
  const out = { name: f.name, type };
  if (f.doc !== undefined) out.doc = String(f.doc);

  if (type === 'uint' || type === 'int') {
    const lo = type === 'int' ? 2 : 1;
    if (!isInt(f.bits, lo, 32)) fail(where, `bits must be ${lo}..32`);
    out.bits = f.bits;
    if (f.scale !== undefined) {
      if (typeof f.scale !== 'number' || !Number.isFinite(f.scale) || f.scale === 0) fail(where, 'scale must be a number, not 0');
      out.scale = f.scale;
    }
    if (f.offset !== undefined) {
      if (typeof f.offset !== 'number' || !Number.isFinite(f.offset)) fail(where, 'offset must be a number');
      out.offset = f.offset;
    }
    if (f.unit !== undefined) out.unit = String(f.unit);
  } else if (type === 'bool') {
    out.bits = 1;
  } else if (type === 'f32') {
    out.bits = 32;
  } else if (type === 'enum') {
    const v = f.values;
    if (!Array.isArray(v) || v.length < 1 || v.length > 256) fail(where, 'values must list 1..256 names');
    for (const s of v) if (typeof s !== 'string' || !NAME.test(s)) fail(where, `bad value name ${JSON.stringify(s)}`);
    if (new Set(v).size !== v.length) fail(where, 'values must differ');
    out.values = [...v];
    out.bits = bitsFor(v.length - 1);
    if (f.bits !== undefined) {
      if (!isInt(f.bits, out.bits, 8)) fail(where, `bits must be ${out.bits}..8 for ${v.length} values`);
      out.bits = f.bits;
    }
  } else {
    if (!isInt(f.max, 1, 255)) fail(where, 'max must be 1..255 bytes');
    out.max = f.max;
    out.lenBits = bitsFor(f.max);
  }
  if (f.count !== undefined) {
    if (VARIABLE.has(type)) fail(where, 'count is for numbers, bool and enum');
    if (!isInt(f.count, 1, 255)) fail(where, 'count must be 1..255');
    out.count = f.count;
  }
  if ((f.scale !== undefined || f.offset !== undefined || f.unit !== undefined) && !(type === 'uint' || type === 'int'))
    fail(where, 'scale, offset and unit are for uint and int');
  for (const k of Object.keys(f))
    if (!['name', 'type', 'doc', 'bits', 'scale', 'offset', 'unit', 'values', 'max', 'count'].includes(k)) fail(where, `unknown key ${k}`);
  return out;
}

function size(fields) {
  let min = 0;
  let max = 0;
  for (const f of fields) {
    const n = f.count ?? 1;
    if (VARIABLE.has(f.type)) {
      min += f.lenBits;
      max += f.lenBits + 8 * f.max;
    } else {
      min += f.bits * n;
      max += f.bits * n;
    }
  }
  return { minBits: min, maxBits: max, maxBytes: Math.ceil(max / 8) };
}

// The parts of a schema that decide how a packet is read, in a fixed order: the hash is taken over these only, so
// a changed description does not change it.
export function canonical(s) {
  return JSON.stringify({
    name: s.name,
    messages: s.messages.map((m) => ({
      name: m.name,
      id: m.id,
      dir: m.dir,
      fields: m.fields.map((f) => {
        const o = { name: f.name, type: f.type, bits: f.bits };
        for (const k of ['scale', 'offset', 'unit', 'values', 'max', 'count']) if (f[k] !== undefined) o[k] = f[k];
        return o;
      }),
    })),
  });
}

// FNV-1a, 32 bits, over the UTF-8 of the canonical form.
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function normalize(schema, opt = {}) {
  if (schema && schema.byName instanceof Map) return schema;
  if (!schema || typeof schema !== 'object') fail('schema', 'must be an object');
  if (typeof schema.name !== 'string' || !NAME.test(schema.name)) fail('schema', 'name must be lower case letters, digits and _');
  if (!schema.messages || typeof schema.messages !== 'object' || Array.isArray(schema.messages))
    fail('schema', 'messages must be an object of name: message');
  for (const k of Object.keys(schema)) if (!['name', 'doc', 'messages'].includes(k)) fail('schema', `unknown key ${k}`);

  const messages = [];
  const byName = new Map();
  const byId = new Map();
  for (const [name, m] of Object.entries(schema.messages)) {
    const where = `message ${name}`;
    if (!NAME.test(name)) fail(where, 'name must be lower case letters, digits and _');
    if (!m || typeof m !== 'object') fail(where, 'must be an object');
    // 0x0000 and 0xFFFF are reserved topic ids in MQTT-SN; CORE_FIRST and up carry the core messages.
    const top = opt.core ? 0xfffe - CORE_FIRST : CORE_FIRST - 1;
    if (!isInt(m.id, 1, top)) fail(where, `id must be 1..${top}`);
    if (byId.has(m.id)) fail(where, `id ${m.id} is also ${byId.get(m.id).name}`);
    const dir = m.dir ?? 'up';
    if (!DIRS.has(dir)) fail(where, 'dir must be up, down or both');
    const list = m.fields ?? [];
    if (!Array.isArray(list)) fail(where, 'fields must be a list');
    const fields = list.map((f, i) => field(f, `${where} field ${i + 1}`));
    const seen = new Set();
    for (const f of fields) {
      if (seen.has(f.name)) fail(where, `field ${f.name} twice`);
      seen.add(f.name);
    }
    for (const k of Object.keys(m)) if (!['id', 'dir', 'doc', 'fields'].includes(k)) fail(where, `unknown key ${k}`);
    const msg = { name, id: m.id, topic: opt.core ? CORE_FIRST + m.id : m.id, dir, fields, ...size(fields) };
    if (m.doc !== undefined) msg.doc = String(m.doc);
    messages.push(msg);
    byName.set(name, msg);
    byId.set(m.id, msg);
  }
  const out = { name: schema.name, messages, byName, byId };
  if (schema.doc !== undefined) out.doc = String(schema.doc);
  out.hash = fnv1a(canonical(out));
  // The schema as it was written, descriptions and all: what a registry keeps.
  Object.defineProperty(out, 'source', { value: schema, enumerable: false });
  return out;
}

export function message(schema, ref) {
  const s = normalize(schema);
  const m = typeof ref === 'number' ? s.byId.get(ref) : s.byName.get(ref);
  if (!m) throw new SchemaError(`no message ${JSON.stringify(ref)} in schema ${s.name}`);
  return m;
}

export function hashHex(h) {
  return h.toString(16).padStart(8, '0');
}
