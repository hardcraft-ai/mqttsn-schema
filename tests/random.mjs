// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// Random schemas and values for the tests, from a seed so that a failure can be repeated.

export function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 2 ** 32;
  };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = (a) => a[Math.floor(next() * a.length)];
  return next;
}

export function randomSchema(r, name = 'rnd') {
  const messages = {};
  const n = r.int(1, 4);
  const ids = new Set();
  for (let i = 0; i < n; i++) {
    let id;
    do id = r.int(1, 0xfffe);
    while (ids.has(id));
    ids.add(id);
    const fields = [];
    const k = r.int(0, 7);
    for (let j = 0; j < k; j++) {
      const type = r.pick(['uint', 'int', 'bool', 'enum', 'f32', 'string', 'bytes']);
      const f = { name: `f${j}`, type };
      if (type === 'uint') f.bits = r.int(1, 32);
      if (type === 'int') f.bits = r.int(2, 32);
      if (type === 'enum') f.values = Array.from({ length: r.int(1, 9) }, (_, x) => `v${x}`);
      if (type === 'string' || type === 'bytes') f.max = r.int(1, 40);
      if (['uint', 'int', 'bool', 'enum', 'f32'].includes(type) && r() < 0.25) f.count = r.int(1, 5);
      fields.push(f);
    }
    messages[`m${i}`] = { id, dir: r.pick(['up', 'down', 'both']), fields };
  }
  return { name, messages };
}

function one(r, f) {
  switch (f.type) {
    case 'uint':
      return r.int(0, 2 ** f.bits - 1);
    case 'int':
      return r.int(-(2 ** (f.bits - 1)), 2 ** (f.bits - 1) - 1);
    case 'bool':
      return r() < 0.5;
    case 'enum':
      return r.int(0, f.values.length - 1);
    case 'f32':
      return Math.fround((r() - 0.5) * 10 ** r.int(-3, 8));
  }
}

// Raw values: numbers as they go on the wire, enums by index.
export function randomValues(r, m) {
  const v = {};
  for (const f of m.fields) {
    if (f.type === 'string') {
      const n = r.int(0, f.max);
      let s = '';
      while (new TextEncoder().encode(s + 'x').length <= n) s += r.pick(['a', 'b', 'Z', '0', ' ', 'ä']);
      if (new TextEncoder().encode(s).length > n) s = s.slice(0, -1);
      v[f.name] = s;
    } else if (f.type === 'bytes') v[f.name] = Uint8Array.from({ length: r.int(0, f.max) }, () => r.int(0, 255));
    else if (f.count) v[f.name] = Array.from({ length: f.count }, () => one(r, f));
    else v[f.name] = one(r, f);
  }
  return v;
}
