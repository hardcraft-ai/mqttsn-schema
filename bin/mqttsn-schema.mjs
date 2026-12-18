#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { core, normalize, hashHex, encode, decode, publish, readPublish, generateC, register, seen, lookup, kindOf } from '../src/index.mjs';
import { createRegistry, loadRegistry, saveRegistry } from '../src/registry-fs.mjs';

const USAGE = `mqttsn-schema: compact MQTT-SN payloads from one schema

  mqttsn-schema check SCHEMA.json                       messages, sizes and the schema hash
  mqttsn-schema c SCHEMA.json [--prefix P] [--out DIR]  write P.h and P.c
  mqttsn-schema c core [--prefix P] [--out DIR]         the core messages every device has (ident, ping, reset, ota)
  mqttsn-schema encode SCHEMA.json MESSAGE 'JSON' [--frame] [--qos Q] [--raw]
                                                        the payload (or the whole PUBLISH) in hex
  mqttsn-schema decode SCHEMA.json MESSAGE HEX [--raw]  a payload back to JSON
  mqttsn-schema decode SCHEMA.json --frame HEX [--raw]  a whole PUBLISH back to JSON

A domain's registry (a product or a project): schemas by number, release and development numbers apart
  mqttsn-schema registry DIR --domain D --number N [--bits 8]
                                                        start one; N (1..65535) is what devices report in ident
  mqttsn-schema register DIR SCHEMA.json --rel|--dev    the schema's number: the known one, or a new one
  mqttsn-schema c SCHEMA.json --registry DIR --rel|--dev [--prefix P] [--out DIR]
                                                        register, and put the number in the C
  mqttsn-schema seen DIR DEVICE N                       a device reported number N
  mqttsn-schema list DIR                                the numbers, their schemas and the devices on them
Where a SCHEMA.json is read, DIR@N reads schema N from a registry and "core" the core messages. A PUBLISH of a core
message (topic id 0xFF00 and up) decodes with any schema.
`;

function opts(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (['--frame', '--raw', '--rel', '--dev'].includes(a)) o[a.slice(2)] = true;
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
  const kind = () => {
    if (o.rel === o.dev) throw new Error('say --rel or --dev');
    return o.rel ? 'rel' : 'dev';
  };
  const read = (arg) => {
    if (arg === 'core') return core;
    const m = arg.match(/^(.+)@(\d+)$/);
    if (m) return lookup(loadRegistry(m[1]), Number(m[2]));
    return JSON.parse(readFileSync(arg, 'utf8'));
  };
  switch (cmd) {
    case 'registry': {
      if (!o.domain) throw new Error('--domain is needed');
      if (o.number === undefined) throw new Error('--number is needed');
      const reg = createRegistry(o._[0], o.domain, { number: Number(o.number), bits: o.bits === undefined ? 8 : Number(o.bits) });
      const { rel, dev } = reg.config.ranges;
      console.log(`${o._[0]}: ${reg.config.domain} (${reg.config.number}), ${reg.config.bits} bits, release ${rel[0]}..${rel[1]}, development ${dev[0]}..${dev[1]}`);
      return 0;
    }
    case 'register': {
      const reg = loadRegistry(o._[0]);
      const r = register(reg, read(o._[1]), kind());
      saveRegistry(o._[0], reg);
      console.log(`${r.index}  ${r.added ? 'new' : 'known'}  hash ${r.hash}${r.replaced ? `  (took over the free number of ${r.replaced.hash})` : ''}`);
      return 0;
    }
    case 'seen': {
      const reg = loadRegistry(o._[0]);
      seen(reg, o._[1], Number(o._[2]));
      saveRegistry(o._[0], reg);
      return 0;
    }
    case 'list': {
      const reg = loadRegistry(o._[0]);
      const on = {};
      for (const [d, v] of Object.entries(reg.devices)) (on[v.index] ??= []).push(d);
      console.log(`${reg.config.domain} (${reg.config.number}), ${reg.config.bits} bits`);
      for (const n of Object.keys(reg.schemas).map(Number).sort((a, b) => a - b)) {
        const e = reg.schemas[n];
        console.log(`  ${String(n).padStart(5)}  ${kindOf(reg, n)}  ${e.hash}  ${e.added.slice(0, 10)}  ${(on[n] ?? []).join(' ') || '(no device)'}`);
      }
      return 0;
    }
  }
  const s = normalize(read(o._[0]));
  switch (cmd) {
    case 'check':
      console.log(`${s.name}  hash ${hashHex(s.hash)}`);
      for (const m of s.messages) {
        const bits = m.minBits === m.maxBits ? `${m.maxBits} bits` : `${m.minBits}..${m.maxBits} bits`;
        console.log(`  ${String(m.id).padStart(5)}  ${m.name.padEnd(16)} ${m.dir.padEnd(5)} ${bits}, up to ${m.maxBytes} bytes`);
      }
      return 0;
    case 'c': {
      let id = {};
      if (o.registry) {
        const reg = loadRegistry(o.registry);
        const r = register(reg, s, kind());
        saveRegistry(o.registry, reg);
        id = { id: r.index, domain: reg.config.number, domainName: reg.config.domain, idBits: reg.config.bits };
        console.log(`schema ${r.index} (${r.added ? 'new' : 'known'}) in ${reg.config.domain}`);
      }
      const g = generateC(s, { prefix: o.prefix ?? (s === core ? 'mqttsn_core' : undefined), ...id });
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
      // bytes fields as hex on the command line, as decode shows them
      for (const f of s.byName.get(msg)?.fields ?? []) if (f.type === 'bytes' && typeof values[f.name] === 'string') values[f.name] = unhex(values[f.name]);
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
