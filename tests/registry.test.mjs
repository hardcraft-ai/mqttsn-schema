// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRegistry, register, seen, forget, lookup, kindOf, RegistryError, encode, decode, generateC } from '../src/index.mjs';
import { createRegistry, loadRegistry, saveRegistry } from '../src/registry-fs.mjs';

const room = JSON.parse(readFileSync(new URL('../examples/room.json', import.meta.url), 'utf8'));
const variant = (bits) => {
  const s = structuredClone(room);
  s.messages.presence.fields[1].bits = bits;
  return s;
};

test('ranges: release first, development after, 0 for none', () => {
  const r = newRegistry('room', { number: 7 });
  assert.deepEqual(r.config.ranges, { rel: [1, 127], dev: [128, 255] });
  assert.equal(kindOf(r, 1), 'rel');
  assert.equal(kindOf(r, 128), 'dev');
  assert.equal(kindOf(r, 0), null);
});

test('a known schema keeps its number; descriptions do not make a new one', () => {
  const r = newRegistry('room', { number: 7 });
  const a = register(r, room, 'rel');
  assert.deepEqual([a.index, a.added], [1, true]);
  const b = register(r, { ...room, doc: 'reworded' }, 'rel');
  assert.deepEqual([b.index, b.added], [1, false]);
  const c = register(r, variant(11), 'rel');
  assert.deepEqual([c.index, c.added], [2, true]);
  // the same schema in a development build gets a development number of its own
  const d = register(r, room, 'dev');
  assert.deepEqual([d.index, d.added], [128, true]);
  assert.equal(register(r, room, 'dev').index, 128);
});

test('numbers go round, and a number a device runs is not given again', () => {
  const r = newRegistry('tiny', { number: 9, bits: 3 }); // release 1..3, development 4..7
  assert.deepEqual(r.config.ranges, { rel: [1, 3], dev: [4, 7] });
  const n = [9, 10, 11, 12, 13].map((b) => register(r, variant(b), 'dev').index);
  assert.deepEqual(n.slice(0, 4), [4, 5, 6, 7]);
  assert.equal(n[4], 4); // went round, 4 was nobody's
  seen(r, 'board-a', 5);
  seen(r, 'board-b', 6);
  const m = register(r, variant(14), 'dev');
  assert.equal(m.index, 7); // 5 and 6 are on boards
  assert.ok(m.replaced);
  seen(r, 'board-c', 7);
  seen(r, 'board-d', 4);
  assert.throws(() => register(r, variant(15), 'dev'), RegistryError);
  forget(r, 'board-d');
  assert.equal(register(r, variant(15), 'dev').index, 4);
  // release numbers are untouched by all this
  assert.equal(register(r, room, 'rel').index, 1);
});

test('lookup gives a schema that reads what the build wrote', () => {
  const r = newRegistry('room', { number: 7 });
  const { index } = register(r, room, 'rel');
  const b = encode(room, 'climate', { temp: 21.37, hum: 45.5, bat: 3.61 });
  assert.deepEqual(decode(lookup(r, index), 'climate', b).values, { temp: 21.37, hum: 45.5, bat: 3.61 });
  assert.throws(() => lookup(r, 99), RegistryError);
  assert.throws(() => seen(r, 'x', 99), RegistryError);
});

test('a registry on disk round trips and drops the files of numbers taken over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mqttsn-registry-'));
  try {
    const r = createRegistry(dir, 'tiny', { number: 9, bits: 3 });
    assert.throws(() => createRegistry(dir, 'tiny', { number: 9, bits: 3 }), RegistryError);
    register(r, room, 'rel');
    register(r, variant(9), 'dev');
    seen(r, 'board-a', 4);
    saveRegistry(dir, r);
    const back = loadRegistry(dir);
    assert.deepEqual(back, JSON.parse(JSON.stringify(r)));
    assert.equal(register(back, room, 'rel').added, false);
    assert.ok(existsSync(join(dir, 'schemas', '1.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the C names its domain and number', () => {
  const g = generateC(room, { id: 3, domain: 7, domainName: 'room', idBits: 8 });
  assert.match(g.header, /#define ROOM_SCHEMA_ID 3u\n/);
  assert.match(g.header, /#define ROOM_DOMAIN 7u \/\* room \*\//);
  assert.match(g.header, /#define ROOM_SCHEMA_ID_BITS 8/);
});
