// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// The generated C against the JavaScript codec: JavaScript packs random values, the C decodes them, checks every
// field and packs them again to the same bytes. Random bytes go through the C decoder too. Built with the system's C
// compiler, warnings as errors, and with the address and undefined-behaviour sanitizers where the compiler has them.
// Skipped when there is no C compiler. With arm-none-eabi-gcc on the path the C is also built for a Cortex-M0.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalize, encode, generateC, publish, core } from '../src/index.mjs';
import { rng, randomSchema, randomValues } from './random.mjs';

const CC = process.env.CC || 'cc';
const haveCC = spawnSync(CC, ['--version']).status === 0;
// A microcontroller compiler, when there is one: the generated C must build for a Cortex-M0 with GCC's warnings too.
const ARM = process.env.ARM_CC || 'arm-none-eabi-gcc';
const haveARM = spawnSync(ARM, ['--version']).status === 0;
const WARN = ['-Wall', '-Wextra', '-Wconversion', '-Wsign-conversion', '-Wshadow', '-Werror'];

const bytes = (b) => (b.length ? [...b].join(', ') : '0');
const cstr = (s) =>
  '"' + [...new TextEncoder().encode(s)].map((x) => '\\' + x.toString(8).padStart(3, '0')).join('') + '"';
const f32bits = (v) => {
  const d = new DataView(new ArrayBuffer(4));
  d.setFloat32(0, v, true);
  return d.getUint32(0, true);
};

function checks(f, v, at) {
  const e = `m.${f.name}${at}`;
  switch (f.type) {
    case 'uint':
      return [`if ((uint64_t)${e} != ${v}ULL) FAIL("${f.name}");`];
    case 'int':
      return [`if ((int64_t)${e} != (int64_t)(${v}LL)) FAIL("${f.name}");`];
    case 'bool':
      return [`if (${e} != ${v ? 'true' : 'false'}) FAIL("${f.name}");`];
    case 'enum':
      return [`if ((unsigned)${e} != ${v}u) FAIL("${f.name}");`];
    case 'f32':
      return [`{ uint32_t u; memcpy(&u, &${e}, 4); if (u != ${f32bits(v)}u) FAIL("${f.name}"); }`];
    case 'string':
      return [`if (strcmp(${e}, ${cstr(v)}) != 0) FAIL("${f.name}");`];
    case 'bytes':
      return [
        `{ static const uint8_t b[] = { ${bytes(v)} }; if (m.${f.name}_len != ${v.length} || memcmp(m.${f.name}, b, ${v.length}) != 0) FAIL("${f.name}"); }`,
      ];
  }
}

function harness(s, p, r) {
  const c = [];
  c.push(`#include "${p}.h"`);
  c.push('#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n');
  c.push('static int fails;');
  c.push('#define FAIL(what) do { printf("FAIL %s %s line %d\\n", msg, what, __LINE__); fails++; } while (0)\n');
  c.push('static uint32_t seed = 1;');
  c.push('static uint32_t lcg(void) { seed = seed * 1664525u + 1013904223u; return seed >> 8; }\n');
  c.push('int main(void)\n{\n    const char *msg = "";\n    int cases = 0;');
  for (const m of s.messages) {
    const T = `${p}_${m.name}_t`;
    for (let k = 0; k < 8; k++) {
      const v = randomValues(r, m);
      const want = encode(s, m.name, v, { raw: true });
      c.push('    {');
      c.push(`        static const uint8_t want[] = { ${bytes(want)} };`);
      c.push(`        uint8_t *buf; uint8_t frame[${m.maxBytes + 9}]; ${T} m; int n, e;`);
      c.push(`        msg = "${m.name}";`);
      c.push(`        e = ${p}_${m.name}_decode(want, ${want.length}, &m);`);
      c.push('        if (e) { FAIL("decode"); } else {');
      for (const f of m.fields) {
        if (f.count) v[f.name].forEach((x, i) => c.push('            ' + checks(f, x, `[${i}]`).join(' ')));
        else c.push('            ' + checks(f, v[f.name], '').join(' '));
      }
      c.push(`            buf = malloc(${want.length} + 1);`);
      c.push(`            n = ${p}_${m.name}_encode(&m, buf, ${want.length});`);
      c.push(`            if (n != ${want.length} || memcmp(buf, want, ${want.length}) != 0) FAIL("encode");`);
      if (want.length) {
        c.push(`            n = ${p}_${m.name}_encode(&m, buf, ${want.length - 1});`);
        c.push(`            if (n != ${p.toUpperCase()}_ERR_SPACE) FAIL("encode into too little");`);
      }
      c.push('            free(buf);');
      const fr = publish(s, m.name, v, { raw: true, qos: -1, msgId: 0 });
      c.push(`            n = ${p}_${m.name}_publish(&m, -1, 0, frame, sizeof frame);`);
      c.push(`            { static const uint8_t f[] = { ${bytes(fr)} }; if (n != ${fr.length} || memcmp(frame, f, ${fr.length}) != 0) FAIL("publish"); }`);
      if (m.dir !== 'up') c.push(`            if (${p}_dispatch(frame, (size_t)n) != 0) FAIL("dispatch");`);
      c.push('        }');
      c.push('        cases++;');
      c.push('    }');
    }
    c.push('    {');
    c.push(`        msg = "${m.name} random bytes";`);
    c.push('        for (int k = 0; k < 3000; k++) {');
    c.push(`            size_t len = lcg() % (${m.maxBytes} + 3);`);
    c.push('            uint8_t *b = malloc(len ? len : 1);');
    c.push(`            ${T} m;`);
    c.push('            for (size_t i = 0; i < len; i++) b[i] = (uint8_t)lcg();');
    c.push(`            (void)${p}_${m.name}_decode(b, len, &m);`);
    c.push('            free(b);');
    c.push('        }');
    c.push('    }');
  }
  c.push('    printf("cases %d fails %d\\n", cases, fails);');
  c.push('    return fails != 0;');
  c.push('}');
  return c.join('\n') + '\n';
}

function build(dir, flags) {
  const exe = join(dir, 't');
  const args = ['-std=c99', '-O1', '-g', ...WARN,
    ...flags, '-o', exe, join(dir, 'main.c'), join(dir, 'gen.c')];
  const r = spawnSync(CC, args, { encoding: 'utf8' });
  return r.status === 0 ? exe : (flags.length ? null : assert.fail(r.stderr));
}

test('generated C agrees with the JavaScript codec', { skip: !haveCC && 'no C compiler' }, () => {
  const r = rng(4242);
  const schemas = [JSON.parse(readFileSync(new URL('../examples/room.json', import.meta.url), 'utf8'))];
  schemas.push(core);
  for (let i = 0; i < 25; i++) schemas.push(randomSchema(r, `rnd${i}`));
  const dir = mkdtempSync(join(tmpdir(), 'mqttsn-schema-'));
  try {
    for (const raw of schemas) {
      const s = normalize(raw);
      const g = generateC(s, { prefix: s.name, base: 'gen' });
      writeFileSync(join(dir, 'gen.h'), g.header);
      writeFileSync(join(dir, 'gen.c'), g.source);
      writeFileSync(join(dir, 'main.c'), harness(s, s.name, r).replace(`#include "${s.name}.h"`, '#include "gen.h"'));
      if (haveARM) {
        const a = spawnSync(ARM, ['-std=c99', '-Os', '-mcpu=cortex-m0', '-mthumb', ...WARN, '-c', '-o', join(dir, 'gen.o'), join(dir, 'gen.c')], { encoding: 'utf8' });
        assert.equal(a.status, 0, `${s.name} for Cortex-M0: ${a.stderr}`);
      }
      const exe = build(dir, ['-fsanitize=address,undefined', '-fno-sanitize-recover=all']) ?? build(dir, []);
      const out = execFileSync(exe, { encoding: 'utf8', env: { ...process.env, ASAN_OPTIONS: 'detect_leaks=0' } });
      assert.match(out, /fails 0/, `${s.name}: ${out}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
