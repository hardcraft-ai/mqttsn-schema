// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// The standard MQTT-SN 1.2 PUBLISH message around a packed payload. Each schema message is a predefined topic id,
// so a device needs no REGISTER before it publishes, and QoS -1 lets it publish without connecting at all.
//
//   Length   1 byte, or 0x01 and 2 bytes (big-endian) when the message is longer than 255 bytes; counts itself
//   MsgType  0x0C (PUBLISH)
//   Flags    DUP bit 7, QoS bits 6-5 (3 = QoS -1), Retain bit 4, TopicIdType bits 1-0 (0 normal, 1 predefined, 2 short)
//   TopicId  2 bytes, big-endian
//   MsgId    2 bytes, big-endian (0 for QoS 0 and -1)
//   Data

import { encode, decode, DecodeError } from './codec.mjs';
import { message } from './schema.mjs';
import { core, isCore, CORE_FIRST } from './core.mjs';

export const PUBLISH = 0x0c;
const TOPIC_TYPES = ['normal', 'predefined', 'short'];

export function publishFrame({ topicId, data, qos = 0, msgId = 0, retain = false, dup = false, topicIdType = 'predefined' }) {
  if (![-1, 0, 1, 2].includes(qos)) throw new RangeError('qos must be -1, 0, 1 or 2');
  const tt = TOPIC_TYPES.indexOf(topicIdType);
  if (tt < 0) throw new RangeError('topicIdType must be normal, predefined or short');
  if (!Number.isInteger(topicId) || topicId < 0 || topicId > 0xffff) throw new RangeError('topicId must be 0..65535');
  if (!Number.isInteger(msgId) || msgId < 0 || msgId > 0xffff) throw new RangeError('msgId must be 0..65535');
  data = data ?? new Uint8Array(0);
  const body = 6 + data.length;
  const head = body + 1 <= 255 ? 1 : 3;
  const total = body + head;
  if (total > 0xffff) throw new RangeError('message longer than 65535 bytes');
  const out = new Uint8Array(total);
  let i = 0;
  if (head === 1) out[i++] = total;
  else {
    out[i++] = 0x01;
    out[i++] = total >> 8;
    out[i++] = total & 0xff;
  }
  out[i++] = PUBLISH;
  out[i++] = (dup ? 0x80 : 0) | ((qos === -1 ? 3 : qos) << 5) | (retain ? 0x10 : 0) | tt;
  out[i++] = topicId >> 8;
  out[i++] = topicId & 0xff;
  out[i++] = msgId >> 8;
  out[i++] = msgId & 0xff;
  out.set(data, i);
  return out;
}

export function parsePublish(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = Uint8Array.from(bytes);
  if (bytes.length < 7) throw new DecodeError('short', 'shorter than a PUBLISH');
  let i = 0;
  let total = bytes[i++];
  if (total === 0x01) {
    total = (bytes[1] << 8) | bytes[2];
    i = 3;
  }
  if (total !== bytes.length) throw new DecodeError('length', `length says ${total}, got ${bytes.length}`);
  if (total < i + 6) throw new DecodeError('short', 'shorter than a PUBLISH');
  if (bytes[i++] !== PUBLISH) throw new DecodeError('type', `message type 0x${bytes[i - 1].toString(16)} is not PUBLISH`);
  const flags = bytes[i++];
  const tt = flags & 3;
  if (tt === 3) throw new DecodeError('value', 'reserved topic id type');
  const q = (flags >> 5) & 3;
  const topicId = (bytes[i] << 8) | bytes[i + 1];
  const msgId = (bytes[i + 2] << 8) | bytes[i + 3];
  return {
    qos: q === 3 ? -1 : q,
    dup: !!(flags & 0x80),
    retain: !!(flags & 0x10),
    topicIdType: TOPIC_TYPES[tt],
    topicId,
    msgId,
    data: bytes.subarray(i + 4),
  };
}

// A schema message as a PUBLISH on its predefined topic id.
export function publish(schema, ref, values, opt = {}) {
  const m = message(schema, ref);
  return publishFrame({ ...opt, topicId: m.topic, topicIdType: 'predefined', data: encode(schema, m.name, values, opt) });
}

// A PUBLISH read with the schema of the sender's build. Only predefined topic ids belong to a schema. The core
// messages (ident, ping …) are read without one: schema may be null before the device has said who it is.
export function readPublish(schema, bytes, opt = {}) {
  const p = parsePublish(bytes);
  if (p.topicIdType !== 'predefined') throw new DecodeError('topic', `topic id type ${p.topicIdType} is not in a schema`);
  if (isCore(p.topicId)) schema = core;
  else if (!schema) throw new DecodeError('topic', `topic id ${p.topicId} needs the device's schema`);
  let m;
  try {
    m = message(schema, schema === core ? p.topicId - CORE_FIRST : p.topicId);
  } catch {
    throw new DecodeError('topic', `topic id ${p.topicId} is not in the schema`);
  }
  return { ...decode(schema, m.name, p.data, opt), core: schema === core, qos: p.qos, msgId: p.msgId, retain: p.retain, dup: p.dup };
}
