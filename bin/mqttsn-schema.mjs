#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalize, hashHex, encode, decode, publish, readPublish, generateC } from '../src/index.mjs';

const USAGE = `mqttsn-schema: compact MQTT-SN payloads from one schema

  mqttsn-schema check SCHEMA.json                       messages, sizes and the schema hash
  mqttsn-schema c SCHEMA.json [--prefix P] [--out DIR]  write P.h and P.c
  mqttsn-schema encode SCHEMA.json MESSAGE 'JSON' [--frame] [--qos Q] [--raw]
                                                        the payload (or the whole PUBLISH) in hex
  mqttsn-schema decode SCHEMA.json MESSAGE HEX [--raw]  a payload back to JSON
  mqttsn-schema decode SCHEMA.json --frame HEX [--raw]  a whole PUBLISH back to JSON
`;

function opts(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--frame' || a === '--raw') o[a.slice(2)] = true;
    else if (a.startsWith('--')) o[a.slice(2)] = args[++i];
    else o._.push(a);
  }
  return o;
}

const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => {
  s = s.replace(/[\s:]/g, '');
  if (!/^([0-9a-fA-F]{2})*$/.test(s)) throw new Error('not hex');
  return Uint8Array.from(Buffer.from(s, 'hex'));
};
const show = (v) => JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? hex(x) : x), 2);

function main(argv) {
  const [cmd, ...rest] = argv;
  const o = opts(rest);
  if (!cmd || cmd === '-h' || cmd === '--help' || !o._[0]) {
    process.stdout.write(USAGE);
    return cmd ? 0 : 1;
  }
  const s = normalize(JSON.parse(readFileSync(o._[0], 'utf8')));
  switch (cmd) {
    case 'check':
      console.log(`${s.name}  hash ${hashHex(s.hash)}`);
      for (const m of s.messages) {
        const bits = m.minBits === m.maxBits ? `${m.maxBits} bits` : `${m.minBits}..${m.maxBits} bits`;
        console.log(`  ${String(m.id).padStart(5)}  ${m.name.padEnd(16)} ${m.dir.padEnd(5)} ${bits}, up to ${m.maxBytes} bytes`);
      }
      return 0;
    case 'c': {
      const g = generateC(s, { prefix: o.prefix });
      const dir = o.out ?? '.';
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${g.base}.h`), g.header);
      writeFileSync(join(dir, `${g.base}.c`), g.source);
      console.log(`${join(dir, g.base)}.h, .c`);
      return 0;
    }
    case 'encode': {
      const [, msg, json] = o._;
      const values = JSON.parse(json);
      const qos = o.qos === undefined ? 0 : Number(o.qos);
      const b = o.frame ? publish(s, msg, values, { qos, raw: o.raw }) : encode(s, msg, values, { raw: o.raw });
      console.log(hex(b));
      return 0;
    }
    case 'decode': {
      if (o.frame) console.log(show(readPublish(s, unhex(o._[1]), { raw: o.raw })));
      else {
        const ref = /^\d+$/.test(o._[1]) ? Number(o._[1]) : o._[1];
        console.log(show(decode(s, ref, unhex(o._[2]), { raw: o.raw })));
      }
      return 0;
    }
  }
  process.stdout.write(USAGE);
  return 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`mqttsn-schema: ${e.message}`);
  process.exitCode = 1;
}
