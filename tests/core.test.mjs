// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  core, CORE_HASH, hashHex, normalize, publish, readPublish, newRegistry, register, identified, RegistryError, SchemaError, DecodeError, generateC,
} from '../src/index.mjs';

const room = JSON.parse(readFileSync(new URL('../examples/room.json', import.meta.url), 'utf8'));
const uid = Uint8Array.from([0x34, 0x00, 0x4a, 0x01, 0x36, 0x20]);

test('the core never changes: same numbers, same fields, same hash', () => {
  // Devices in the field rely on this. Adding a message changes the hash on purpose; changing one must not happen.
  assert.equal(hashHex(CORE_HASH), '50ddbe8e');
  assert.deepEqual(
    core.messages.map((m) => [m.name, m.id, m.topic]),
    [['ident', 1, 0xff01], ['ping', 2, 0xff02], ['reset', 3, 0xff03], ['ota_begin', 4, 0xff04], ['ota', 5, 0xff05], ['ota_ack', 6, 0xff06]],
  );
});

test("a schema's own ids stay below the core's topic ids", () => {
  const bad = structuredClone(room);
  bad.messages.climate.id = 0xff00;
  assert.throws(() => normalize(bad), SchemaError);
});

test('ident is read before the schema is known, and gives the schema', () => {
  const reg = newRegistry('room', { number: 7 });
  const { index } = register(reg, room, 'rel');
  const frame = publish(core, 'ident', { domain: 7, schema: index, build: 0x20261218, uid }, { qos: -1 });
  assert.equal(frame.length, 7 + 15); // header; 16 + 16 + 32 bits, a 5-bit length and 6 bytes of uid: 117 bits
  const id = readPublish(null, frame);
  assert.equal(id.core, true);
  assert.equal(id.message, 'ident');
  const who = identified(reg, id, '2026-12-18T00:00:00Z');
  assert.equal(who.device, '34004a013620');
  assert.equal(who.index, index);
  assert.deepEqual(reg.devices[who.device], { index, seen: '2026-12-18T00:00:00Z' });
  // Then the device's own packets, with its schema; core packets still read with it too.
  const climate = readPublish(who.schema, publish(room, 'climate', { temp: 21.5, hum: 40, bat: 3.3 }, { qos: -1 }));
  assert.equal(climate.values.temp, 21.5);
  assert.equal(readPublish(who.schema, publish(core, 'ping', { seq: 9 })).values.seq, 9);
  assert.throws(() => readPublish(null, publish(room, 'climate', { temp: 0, hum: 0, bat: 2 })), DecodeError);
});

test("a device of another domain is not taken for this one's", () => {
  const reg = newRegistry('room', { number: 7 });
  register(reg, room, 'rel');
  assert.throws(() => identified(reg, { domain: 8, schema: 1, build: 0, uid }), RegistryError);
  assert.throws(() => newRegistry('x', { number: 0 }), RegistryError);
});

test('the core in C: topics are 0xFF00 + number', () => {
  const g = generateC(core, { prefix: 'mqttsn_core' });
  assert.match(g.header, /#define MQTTSN_CORE_IDENT_TOPIC 65281u \/\* core 1 \*\//);
});
