// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalize, bitsFor, encode, decode, DecodeError, EncodeError, SchemaError,
  publishFrame, parsePublish, publish, readPublish,
} from '../src/index.mjs';
import { rng, randomSchema, randomValues } from './random.mjs';

const room = JSON.parse(readFileSync(new URL('../examples/room.json', import.meta.url), 'utf8'));

test('bitsFor', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 255, 256].map(bitsFor), [1, 1, 2, 2, 3, 8, 9]);
});

test('a climate report is four bytes, least significant bit first', () => {
  const b = encode(room, 'climate', { temp: 21.37, hum: 45.5, bat: 3.61 });
  // temp 2137 = 0x0859, hum 91 = 0x5b, bat 161 = 0xa1
  assert.deepEqual([...b], [0x59, 0x08, 0x5b, 0xa1]);
  assert.deepEqual(decode(room, 'climate', b).values, { temp: 21.37, hum: 45.5, bat: 3.61 });
  assert.deepEqual(decode(room, 1, b, { raw: true }).values, { temp: 2137, hum: 91, bat: 161 });
});

test('fields share bytes', () => {
  const b = encode(room, 'presence', { present: true, distance: 1023, light: 40950 });
  assert.equal(b.length, 3); // 1 + 10 + 12 = 23 bits
  assert.deepEqual(decode(room, 'presence', b).values, { present: true, distance: 1023, light: 40950 });
});

test('negative numbers and enums by name or index', () => {
  const v = decode(room, 'climate', encode(room, 'climate', { temp: -40.01, hum: 0, bat: 2 })).values;
  assert.deepEqual(v, { temp: -40.01, hum: 0, bat: 2 });
  const a = encode(room, 'setup', { period: 60, led: 'blink', label: '' });
  const b = encode(room, 'setup', { period: 60, led: 2, label: '' });
  assert.deepEqual(a, b);
});

test('encode refuses what does not fit', () => {
  assert.throws(() => encode(room, 'climate', { temp: 400, hum: 1, bat: 3 }), EncodeError);
  assert.throws(() => encode(room, 'climate', { temp: 1, hum: 1 }), EncodeError);
  assert.throws(() => encode(room, 'setup', { period: 1, led: 'red', label: '' }), EncodeError);
  assert.throws(() => encode(room, 'setup', { period: 1, led: 'on', label: 'x'.repeat(25) }), EncodeError);
  assert.throws(() => encode(room, 'presence', { present: true, distance: 1.5, light: 0 }), EncodeError);
  const c = encode(room, 'climate', { temp: 400, hum: 1, bat: 3 }, { clamp: true });
  assert.equal(decode(room, 'climate', c).values.temp, 327.67);
});

test('decode refuses short, long and dirty packets', () => {
  const b = encode(room, 'presence', { present: true, distance: 5, light: 100 });
  const code = (f) => {
    try {
      f();
    } catch (e) {
      assert.ok(e instanceof DecodeError, e.message);
      return e.code;
    }
    assert.fail('no error');
  };
  assert.equal(code(() => decode(room, 'presence', b.subarray(0, 2))), 'short');
  assert.equal(code(() => decode(room, 'presence', [...b, 0])), 'long');
  assert.equal(code(() => decode(room, 'presence', [b[0], b[1], b[2] | 0x80])), 'padding');
  // led 3 has no name
  assert.equal(code(() => decode(room, 'setup', [0, 0x30, 0])), 'value');
  // a label longer than its max
  assert.equal(code(() => decode(room, 'setup', [0, 0x20 | 0xc0, 0x07])), 'length');
  // invalid UTF-8
  const bad = encode(room, 'setup', { period: 1, led: 0, label: 'ab' });
  bad[2] |= 0xff;
  assert.throws(() => decode(room, 'setup', bad), DecodeError);
});

test('random schemas: what is encoded decodes the same', () => {
  const r = rng(12345);
  for (let i = 0; i < 300; i++) {
    const s = normalize(randomSchema(r));
    for (const m of s.messages) {
      const v = randomValues(r, m);
      const b = encode(s, m.name, v, { raw: true });
      assert.ok(b.length <= m.maxBytes);
      assert.deepEqual(decode(s, m.name, b, { raw: true }).values, v);
    }
  }
});

test('random bytes: decode returns or refuses, nothing else', () => {
  const r = rng(777);
  for (let i = 0; i < 200; i++) {
    const s = normalize(randomSchema(r));
    for (const m of s.messages)
      for (let k = 0; k < 20; k++) {
        const b = Uint8Array.from({ length: r.int(0, m.maxBytes + 2) }, () => r.int(0, 255));
        try {
          decode(s, m.name, b);
        } catch (e) {
          assert.ok(e instanceof DecodeError, e.message);
        }
      }
  }
});

test('the hash names the wire format, not the descriptions', () => {
  const a = normalize(room).hash;
  const b = normalize({ ...room, doc: 'other words' }).hash;
  assert.equal(a, b);
  const c = structuredClone(room);
  c.messages.climate.fields[1].bits = 9;
  assert.notEqual(normalize(c).hash, a);
});

test('bad schemas are refused with the place named', () => {
  const bad = [
    { name: 'x', messages: { a: { id: 0 } } },
    { name: 'x', messages: { a: { id: 1 }, b: { id: 1 } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'uint' }] } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'int', bits: 1 }] } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'bool', scale: 2 }] } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'string', max: 300 }] } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'enum', values: ['a', 'a'] }] } } },
    { name: 'x', messages: { a: { id: 1, fields: [{ name: 'f', type: 'bool' }, { name: 'f', type: 'bool' }] } } },
    { name: 'X', messages: {} },
  ];
  for (const s of bad) assert.throws(() => normalize(s), SchemaError, JSON.stringify(s));
});

test('PUBLISH: standard MQTT-SN 1.2 framing', () => {
  const f = publishFrame({ topicId: 2, data: Uint8Array.of(0xaa) });
  assert.deepEqual([...f], [0x08, 0x0c, 0x01, 0x00, 0x02, 0x00, 0x00, 0xaa]);
  const g = publishFrame({ topicId: 0x1234, data: Uint8Array.of(), qos: -1, retain: true, msgId: 7 });
  assert.deepEqual([...g], [0x07, 0x0c, 0x71, 0x12, 0x34, 0x00, 0x07]);
  const long = publishFrame({ topicId: 9, data: new Uint8Array(300), qos: 1, msgId: 0x0102 });
  assert.deepEqual([...long.subarray(0, 9)], [0x01, 0x01, 0x35, 0x0c, 0x21, 0x00, 0x09, 0x01, 0x02]);
  const p = parsePublish(long);
  assert.equal(p.data.length, 300);
  assert.equal(p.qos, 1);
  assert.equal(p.msgId, 0x0102);
});

test('PUBLISH: a schema message round trip and wrong frames', () => {
  const f = publish(room, 'climate', { temp: 21.37, hum: 45.5, bat: 3.61 }, { qos: -1 });
  assert.equal(f.length, 11);
  assert.deepEqual(readPublish(room, f).values, { temp: 21.37, hum: 45.5, bat: 3.61 });
  const other = publishFrame({ topicId: 99, data: Uint8Array.of(1) });
  assert.throws(() => readPublish(room, other), DecodeError);
  const named = publishFrame({ topicId: 1, data: f.subarray(7), topicIdType: 'normal' });
  assert.throws(() => readPublish(room, named), DecodeError);
  assert.throws(() => parsePublish([...f, 0]), DecodeError);
});
