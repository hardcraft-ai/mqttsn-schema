// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// The core messages: the few every device has, whatever its domain and build, always with the same numbers and the
// same fields. They are numbered 1, 2, 3 … like any schema's messages and travel on topic id 0xFF00 + number. They are their own domain (number 0) and their own schema, apart from every registry, so that a
// gateway reads them before it knows anything about the device: the first thing a device says is ident, and ident
// tells the domain and the schema number, from which the gateway knows the rest.
//
// The fields of ident have fixed widths for the same reason: 16 bits of domain and 16 bits of schema number, whatever
// a domain's registry uses. Ident goes once a connection, so the two bytes this may cost do not matter.
//
// Changing anything here changes CORE_HASH and breaks every device in the field: add messages, never change one.

import { normalize, CORE_FIRST } from './schema.mjs';

export { CORE_FIRST };
export const CORE_DOMAIN = 0;
export const DOMAIN_BITS = 16;
export const SCHEMA_BITS = 16;

export const CORE_SOURCE = {
  name: 'core',
  doc: 'Messages every device has, numbered 1, 2, 3 …, on topic id 0xFF00 + number.',
  messages: {
    ident: {
      id: 1,
      dir: 'up',
      doc: 'Who the device is, sent first: its domain, the number of its schema in that domain, its firmware build and its unique id.',
      fields: [
        { name: 'domain', type: 'uint', bits: DOMAIN_BITS, doc: 'the domain number; 0 is the core itself' },
        { name: 'schema', type: 'uint', bits: SCHEMA_BITS, doc: "the schema's number in the domain's registry; 0 for none" },
        { name: 'build', type: 'uint', bits: 32, doc: 'the firmware build, as the domain numbers its builds' },
        { name: 'uid', type: 'bytes', max: 16, doc: "the device's unique id, for example the microcontroller's" },
      ],
    },
    ping: {
      id: 2,
      dir: 'both',
      doc: 'Is it there: the other side answers with a ping of the same seq.',
      fields: [{ name: 'seq', type: 'uint', bits: 16 }],
    },
    reset: {
      id: 3,
      dir: 'down',
      doc: 'Restart, into the application or into the boot loader.',
      fields: [{ name: 'to', type: 'enum', values: ['app', 'boot'] }],
    },
    ota_begin: {
      id: 4,
      dir: 'down',
      doc: 'A firmware image is coming: its size in bytes and its CRC-32.',
      fields: [
        { name: 'size', type: 'uint', bits: 32 },
        { name: 'crc', type: 'uint', bits: 32 },
      ],
    },
    ota: {
      id: 5,
      dir: 'down',
      doc: 'A piece of the image at an offset; the sender picks the piece size to suit the link.',
      fields: [
        { name: 'offset', type: 'uint', bits: 32 },
        { name: 'data', type: 'bytes', max: 200 },
      ],
    },
    ota_ack: {
      id: 6,
      dir: 'up',
      doc: 'How far the image has come, or why not.',
      fields: [
        { name: 'offset', type: 'uint', bits: 32, doc: 'the next byte the device wants' },
        { name: 'status', type: 'enum', values: ['ok', 'bad_offset', 'bad_crc', 'busy', 'done'] },
      ],
    },
  },
};

export const core = normalize(CORE_SOURCE, { core: true });
export const CORE_HASH = core.hash;

export const isCore = (topicId) => topicId >= CORE_FIRST && topicId <= 0xfffe;
