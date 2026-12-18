// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// A domain's schema registry. A domain is a product or an organisation's project: its devices say which domain they
// belong to and the number of their schema, nothing more. The number is small because it counts only the schemas of
// one domain, and few, because a build whose schema is already known gets the known number: schemas settle, builds
// do not.
//
// The numbers are in two ranges: one for release builds, one for development builds. Both work the same way. A new
// schema takes the next number in its range; at the end of the range the numbers go round. A number that is still
// in use is never given again: the registry also keeps which device last reported which number, and a number no
// device runs any more is free.
//
// The registry is plain data (config, schemas, devices) so that it works in a browser as well as on disk; the
// command line keeps it as a folder of JSON files.

import { normalize, canonical, hashHex, SchemaError } from './schema.mjs';
import { CORE_DOMAIN, SCHEMA_BITS, DOMAIN_BITS } from './core.mjs';

const KINDS = ['rel', 'dev'];

export class RegistryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegistryError';
  }
}

// domain: the domain's name; number: what its devices report in ident (1..65535, 0 is the core's own). bits: how
// many numbers the registry has, 2 ** bits; ident carries them in 16 bits whatever this is. 0 means no schema; the
// rest is split in two, release numbers first.
export function newRegistry(domain, { number, bits = 8 } = {}) {
  if (typeof domain !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(domain)) throw new RegistryError('domain must be lower case letters, digits, _ and -');
  if (!Number.isInteger(number) || number <= CORE_DOMAIN || number >= 2 ** DOMAIN_BITS)
    throw new RegistryError(`the domain number must be 1..${2 ** DOMAIN_BITS - 1} (${CORE_DOMAIN} is the core's)`);
  if (!Number.isInteger(bits) || bits < 2 || bits > SCHEMA_BITS) throw new RegistryError(`bits must be 2..${SCHEMA_BITS}`);
  const top = 2 ** bits - 1;
  const half = Math.floor(top / 2);
  return {
    config: { domain, number, bits, ranges: { rel: [1, half], dev: [half + 1, top] }, next: { rel: 1, dev: half + 1 } },
    schemas: {},
    devices: {},
  };
}

function check(reg) {
  const c = reg?.config;
  if (!c || !c.ranges || !c.next) throw new RegistryError('not a registry');
  if (!Number.isInteger(c.number) || c.number <= CORE_DOMAIN) throw new RegistryError('the registry has no domain number');
  for (const k of KINDS) {
    const [lo, hi] = c.ranges[k] ?? [];
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo || hi >= 2 ** c.bits)
      throw new RegistryError(`range ${k} is not within 1..${2 ** c.bits - 1}`);
  }
  const [a, b] = [c.ranges.rel, c.ranges.dev];
  if (a[1] >= b[0] && b[1] >= a[0]) throw new RegistryError('the release and development ranges overlap');
  reg.schemas ??= {};
  reg.devices ??= {};
  return c;
}

export function kindOf(reg, index) {
  const c = check(reg);
  for (const k of KINDS) if (index >= c.ranges[k][0] && index <= c.ranges[k][1]) return k;
  return null;
}

export function inUse(reg) {
  return new Set(Object.values(reg.devices ?? {}).map((d) => d.index));
}

// The number for a build's schema: the one it already has in this kind of range, or a new one. Returns
// { index, hash, added, replaced }, replaced being the schema whose free number was taken over.
export function register(reg, schema, kind, now = new Date().toISOString()) {
  const c = check(reg);
  if (!KINDS.includes(kind)) throw new RegistryError('kind must be rel or dev');
  const s = normalize(schema);
  const form = canonical(s);
  const [lo, hi] = c.ranges[kind];
  for (const [i, e] of Object.entries(reg.schemas)) {
    const n = Number(i);
    if (n < lo || n > hi || e.hash !== hashHex(s.hash)) continue;
    if (canonical(normalize(e.schema)) === form) return { index: n, hash: e.hash, added: false };
  }
  const used = inUse(reg);
  const size = hi - lo + 1;
  let start = c.next[kind];
  if (!(start >= lo && start <= hi)) start = lo;
  let pick = null;
  // A number never given comes first; failing that, one that no device runs.
  for (const free of [(n) => !reg.schemas[n], (n) => !used.has(n)]) {
    for (let k = 0; k < size && pick === null; k++) {
      const n = lo + ((start - lo + k) % size);
      if (free(n)) pick = n;
    }
    if (pick !== null) break;
  }
  if (pick === null) throw new RegistryError(`every ${kind} number ${lo}..${hi} is in use on some device`);
  const replaced = reg.schemas[pick] ? { index: pick, hash: reg.schemas[pick].hash } : undefined;
  reg.schemas[pick] = { kind, hash: hashHex(s.hash), added: now, schema: structuredClone(s.source) };
  c.next[kind] = pick === hi ? lo : pick + 1;
  return { index: pick, hash: hashHex(s.hash), added: true, replaced };
}

// A device has reported its schema number (with its identity).
export function seen(reg, device, index, now = new Date().toISOString()) {
  check(reg);
  if (typeof device !== 'string' || !device) throw new RegistryError('device must be named');
  if (!reg.schemas[index]) throw new RegistryError(`no schema ${index} in ${reg.config.domain}`);
  reg.devices[device] = { index, seen: now };
}

export function forget(reg, device) {
  delete reg.devices[device];
}

// The schema a number stands for, ready for decode().
export function lookup(reg, index) {
  check(reg);
  const e = reg.schemas[index];
  if (!e) throw new RegistryError(`no schema ${index} in ${reg.config.domain}`);
  try {
    return normalize(e.schema);
  } catch (err) {
    if (err instanceof SchemaError) throw new RegistryError(`schema ${index}: ${err.message}`);
    throw err;
  }
}

// A device's ident (as readPublish gives it): checks it is this domain's, keeps that the device runs the number, and
// gives the schema to read the rest of its packets with. The device is named by its uid in hex.
export function identified(reg, ident, now) {
  const c = check(reg);
  const v = ident?.values ?? ident;
  if (v.domain !== c.number) throw new RegistryError(`the device is in domain ${v.domain}, this registry is ${c.domain} (${c.number})`);
  const device = Array.from(v.uid ?? [], (b) => b.toString(16).padStart(2, '0')).join('');
  if (!device) throw new RegistryError('the ident has no uid');
  if (!v.schema) return { device, index: 0, schema: null };
  seen(reg, device, v.schema, now);
  return { device, index: v.schema, schema: lookup(reg, v.schema) };
}
