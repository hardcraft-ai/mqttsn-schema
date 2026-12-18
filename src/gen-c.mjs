// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// C for a schema: one struct per message, its encode and decode, a PUBLISH around it and a dispatcher for the
// messages that come down to the device. Plain C99 with no library beyond <string.h>; the packing is the same as
// codec.mjs, so a gateway in JavaScript reads what the device writes.

import { normalize, hashHex, SchemaError } from './schema.mjs';

const KEYWORDS = new Set(
  ('auto break case char const continue default do double else enum extern float for goto if inline int long ' +
    'register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while ' +
    'bool true false')
    .split(' '),
);

function ctype(f) {
  const w = f.bits <= 8 ? 8 : f.bits <= 16 ? 16 : 32;
  switch (f.type) {
    case 'uint':
      return [`uint${w}_t`, w];
    case 'int':
      return [`int${w}_t`, w];
    case 'bool':
      return ['bool', 1];
    case 'enum':
      return ['uint8_t', 8];
    case 'f32':
      return ['float', 32];
  }
}

function note(f) {
  const parts = [];
  if (f.scale !== undefined || f.offset !== undefined) {
    let s = 'value = raw';
    if (f.scale !== undefined) s += ` * ${f.scale}`;
    if (f.offset !== undefined) s += ` + ${f.offset}`;
    parts.push(s);
  }
  if (f.unit) parts.push(f.unit);
  if (f.doc) parts.push(f.doc);
  return parts.length ? ` /* ${parts.join(', ').replace(/\*\//g, '* /')} */` : '';
}

function check(s) {
  for (const m of s.messages) {
    const names = new Set();
    for (const f of m.fields) {
      if (KEYWORDS.has(f.name)) throw new SchemaError(`message ${m.name} field ${f.name}: a C keyword`);
      names.add(f.name);
    }
    for (const f of m.fields)
      if (f.type === 'bytes' && names.has(`${f.name}_len`))
        throw new SchemaError(`message ${m.name}: field ${f.name}_len clashes with the length of ${f.name}`);
  }
}

function encodeField(f, P) {
  const out = [];
  const one = (e, ind) => {
    const [, w] = ctype(f) ?? [];
    switch (f.type) {
      case 'uint':
        if (f.bits < w) out.push(`${ind}if ((uint32_t)(${e}) > ${2 ** f.bits - 1}u) return ${P}_ERR_RANGE;`);
        out.push(`${ind}put_bits(&w, (uint32_t)(${e}), ${f.bits});`);
        break;
      case 'int': {
        if (f.bits < w) {
          const hi = 2 ** (f.bits - 1) - 1;
          out.push(`${ind}if ((${e}) < (-${hi} - 1) || (${e}) > ${hi}) return ${P}_ERR_RANGE;`);
        }
        const mask = f.bits === 32 ? '0xFFFFFFFFu' : `0x${(2 ** f.bits - 1).toString(16).toUpperCase()}u`;
        out.push(`${ind}put_bits(&w, (uint32_t)(int32_t)(${e}) & ${mask}, ${f.bits});`);
        break;
      }
      case 'bool':
        out.push(`${ind}put_bits(&w, (${e}) ? 1u : 0u, 1);`);
        break;
      case 'enum':
        if (f.values.length < 256) out.push(`${ind}if ((${e}) >= ${f.values.length}u) return ${P}_ERR_RANGE;`);
        out.push(`${ind}put_bits(&w, (uint32_t)(${e}), ${f.bits});`);
        break;
      case 'f32':
        out.push(`${ind}{ uint32_t u; memcpy(&u, &(${e}), 4); put_bits(&w, u, 32); }`);
        break;
    }
  };
  const a = `m->${f.name}`;
  if (f.type === 'string') {
    out.push(`    {`);
    out.push(`        size_t n = 0;`);
    out.push(`        while (n <= ${f.max} && ${a}[n]) n++;`);
    out.push(`        if (n > ${f.max}) return ${P}_ERR_RANGE;`);
    out.push(`        put_bits(&w, (uint32_t)n, ${f.lenBits});`);
    out.push(`        for (size_t k = 0; k < n; k++) put_bits(&w, (uint8_t)${a}[k], 8);`);
    out.push(`    }`);
  } else if (f.type === 'bytes') {
    out.push(`    if (${a}_len > ${f.max}) return ${P}_ERR_RANGE;`);
    out.push(`    put_bits(&w, ${a}_len, ${f.lenBits});`);
    out.push(`    for (size_t k = 0; k < ${a}_len; k++) put_bits(&w, ${a}[k], 8);`);
  } else if (f.count) {
    out.push(`    for (size_t i = 0; i < ${f.count}; i++) {`);
    one(`${a}[i]`, '        ');
    out.push(`    }`);
  } else one(a, '    ');
  return out;
}

function decodeField(f, P) {
  const out = [];
  const one = (e, ind) => {
    const [t] = ctype(f);
    switch (f.type) {
      case 'uint':
        out.push(`${ind}${e} = (${t})get_bits(&r, ${f.bits});`);
        break;
      case 'int':
        out.push(`${ind}${e} = (${t})sign_extend(get_bits(&r, ${f.bits}), ${f.bits});`);
        break;
      case 'bool':
        out.push(`${ind}${e} = get_bits(&r, 1) != 0;`);
        break;
      case 'enum':
        out.push(`${ind}{ uint32_t u = get_bits(&r, ${f.bits}); if (u >= ${f.values.length}u) return ${P}_ERR_VALUE; ${e} = (uint8_t)u; }`);
        break;
      case 'f32':
        out.push(`${ind}{ uint32_t u = get_bits(&r, 32); memcpy(&(${e}), &u, 4); }`);
        break;
    }
  };
  const a = `m->${f.name}`;
  if (f.type === 'string' || f.type === 'bytes') {
    out.push(`    {`);
    out.push(`        uint32_t n = get_bits(&r, ${f.lenBits});`);
    out.push(`        if (n > ${f.max}) return ${P}_ERR_VALUE;`);
    if (f.type === 'string') {
      out.push(`        for (uint32_t k = 0; k < n; k++) ${a}[k] = (char)get_bits(&r, 8);`);
      out.push(`        ${a}[n] = 0;`);
    } else {
      out.push(`        for (uint32_t k = 0; k < n; k++) ${a}[k] = (uint8_t)get_bits(&r, 8);`);
      out.push(`        ${a}_len = (uint8_t)n;`);
    }
    out.push(`    }`);
  } else if (f.count) {
    out.push(`    for (size_t i = 0; i < ${f.count}; i++) {`);
    one(`${a}[i]`, '        ');
    out.push(`    }`);
  } else one(a, '    ');
  return out;
}

export function generateC(schema, opt = {}) {
  const s = normalize(schema);
  check(s);
  const p = opt.prefix ?? s.name;
  if (!/^[a-z][a-z0-9_]*$/.test(p)) throw new SchemaError('prefix must be lower case letters, digits and _');
  const P = p.toUpperCase();
  const base = opt.base ?? p;
  const maxAll = Math.max(0, ...s.messages.map((m) => m.maxBytes));
  const down = s.messages.filter((m) => m.dir !== 'up');
  const banner = `/* Generated by mqttsn-schema from schema "${s.name}" (hash ${hashHex(s.hash)}). Do not edit. */\n`;

  const h = [];
  h.push(banner);
  h.push(`#ifndef ${P}_SCHEMA_H`);
  h.push(`#define ${P}_SCHEMA_H\n`);
  h.push('#include <stdbool.h>');
  h.push('#include <stddef.h>');
  h.push('#include <stdint.h>\n');
  h.push('#ifdef __cplusplus\nextern "C" {\n#endif\n');
  h.push(`/* The wire format of this build. */`);
  h.push(`#define ${P}_SCHEMA_HASH 0x${hashHex(s.hash).toUpperCase()}u`);
  if (opt.id !== undefined) {
    h.push(`/* What the device reports with its identity: its domain and the schema's number in the domain's registry. */`);
    h.push(`#define ${P}_DOMAIN ${opt.domain}u${opt.domainName ? ` /* ${opt.domainName} */` : ''}`);
    h.push(`#define ${P}_SCHEMA_ID ${opt.id}u`);
    h.push(`#define ${P}_SCHEMA_ID_BITS ${opt.idBits}`);
  }
  h.push('');
  h.push(`#define ${P}_ERR_SPACE (-1) /* the buffer is too small */`);
  h.push(`#define ${P}_ERR_RANGE (-2) /* a value does not fit its field */`);
  h.push(`#define ${P}_ERR_SHORT (-3) /* the packet ends inside a field */`);
  h.push(`#define ${P}_ERR_LONG (-4) /* bytes left after the last field */`);
  h.push(`#define ${P}_ERR_VALUE (-5) /* an enum, a length or the padding is wrong */`);
  h.push(`#define ${P}_ERR_FRAME (-6) /* not a PUBLISH, or its topic is not in this schema */\n`);
  h.push(`/* The longest payload of any message, and the longest PUBLISH carrying it. */`);
  h.push(`#define ${P}_MAX_BYTES ${maxAll}`);
  h.push(`#define ${P}_MAX_FRAME ${maxAll + (maxAll + 7 > 255 ? 9 : 7)}\n`);

  for (const m of s.messages) {
    const M = `${P}_${m.name.toUpperCase()}`;
    h.push(`/* ${m.name}: ${m.dir}${m.doc ? `, ${m.doc.replace(/\*\//g, '* /')}` : ''} */`);
    h.push(`#define ${M}_TOPIC ${m.topic}${m.topic !== m.id ? `u /* core ${m.id} */` : ''}`);
    h.push(`#define ${M}_MAX_BYTES ${m.maxBytes}`);
    for (const f of m.fields)
      if (f.type === 'enum')
        f.values.forEach((v, i) => h.push(`#define ${M}_${f.name.toUpperCase()}_${v.toUpperCase()} ${i}`));
    h.push('typedef struct {');
    if (!m.fields.length) h.push('    uint8_t unused_;');
    for (const f of m.fields) {
      if (f.type === 'string') h.push(`    char ${f.name}[${f.max + 1}];${note(f)}`);
      else if (f.type === 'bytes') {
        h.push(`    uint8_t ${f.name}[${f.max}];${note(f)}`);
        h.push(`    uint8_t ${f.name}_len;`);
      } else h.push(`    ${ctype(f)[0]} ${f.name}${f.count ? `[${f.count}]` : ''};${note(f)}`);
    }
    h.push(`} ${p}_${m.name}_t;\n`);
    h.push(`/* Packs m into buf; returns the bytes written or a ${P}_ERR_ code. */`);
    h.push(`int ${p}_${m.name}_encode(const ${p}_${m.name}_t *m, uint8_t *buf, size_t cap);`);
    h.push(`/* Unpacks a payload of exactly len bytes into m; returns 0 or a ${P}_ERR_ code. */`);
    h.push(`int ${p}_${m.name}_decode(const uint8_t *buf, size_t len, ${p}_${m.name}_t *m);`);
    h.push(`/* A whole MQTT-SN PUBLISH (qos -1, 0, 1 or 2) on the predefined topic; returns its length or a ${P}_ERR_ code. */`);
    h.push(`int ${p}_${m.name}_publish(const ${p}_${m.name}_t *m, int qos, uint16_t msg_id, uint8_t *buf, size_t cap);\n`);
  }
  h.push(`/* Reads an MQTT-SN PUBLISH: its topic, QoS, message id and payload. Returns 0 or a ${P}_ERR_ code. */`);
  h.push(`int ${p}_parse_publish(const uint8_t *buf, size_t len, uint16_t *topic, int *qos, uint16_t *msg_id,`);
  h.push(`                       const uint8_t **data, size_t *data_len);`);
  if (down.length) {
    h.push(`\n/* Messages that come down to the device. Define the handlers you need; the others do nothing. */`);
    for (const m of down) h.push(`void ${p}_on_${m.name}(const ${p}_${m.name}_t *m);`);
    h.push(`/* Decodes a received PUBLISH and calls its handler. Returns 0 or a ${P}_ERR_ code. */`);
    h.push(`int ${p}_dispatch(const uint8_t *buf, size_t len);`);
  }
  h.push('\n#ifdef __cplusplus\n}\n#endif\n');
  h.push(`#endif /* ${P}_SCHEMA_H */\n`);

  const c = [];
  c.push(banner);
  c.push(`#include "${base}.h"\n`);
  c.push('#include <string.h>\n');
  c.push('#if defined(__GNUC__)\n#define MAYBE_UNUSED __attribute__((unused))\n#else\n#define MAYBE_UNUSED\n#endif\n');
  c.push('typedef struct { uint8_t *buf; size_t cap; size_t pos; int err; } wr_t;');
  c.push('typedef struct { const uint8_t *buf; size_t len; size_t pos; int err; } rd_t;\n');
  c.push('/* Bits go least significant first, from bit 0 of byte 0. The buffer is cleared before, so put sets only. */');
  c.push('MAYBE_UNUSED static void put_bits(wr_t *w, uint32_t v, unsigned bits)');
  c.push('{');
  c.push('    for (unsigned i = 0; i < bits; i++, w->pos++) {');
  c.push('        if ((w->pos >> 3) >= w->cap) { w->err = 1; return; }');
  c.push('        if ((v >> i) & 1u) w->buf[w->pos >> 3] |= (uint8_t)(1u << (w->pos & 7));');
  c.push('    }');
  c.push('}\n');
  c.push('MAYBE_UNUSED static uint32_t get_bits(rd_t *r, unsigned bits)');
  c.push('{');
  c.push('    uint32_t v = 0;');
  c.push('    if (r->err || r->pos + bits > r->len * 8) { r->err = 1; return 0; }');
  c.push('    for (unsigned i = 0; i < bits; i++, r->pos++)');
  c.push('        if ((r->buf[r->pos >> 3] >> (r->pos & 7)) & 1u) v |= 1u << i;');
  c.push('    return v;');
  c.push('}\n');
  if (s.messages.some((m) => m.fields.some((f) => f.type === 'int'))) {
    c.push('static int32_t sign_extend(uint32_t u, unsigned bits)');
    c.push('{');
    c.push('    int32_t v;');
    c.push('    if (bits < 32 && ((u >> (bits - 1)) & 1u)) u |= ~((1u << bits) - 1u);');
    c.push('    memcpy(&v, &u, 4);');
    c.push('    return v;');
    c.push('}\n');
  }
  c.push('/* The end of a payload: every byte used, and the padding bits zero. */');
  c.push('MAYBE_UNUSED static int finish(const rd_t *r)');
  c.push('{');
  c.push(`    if (r->err) return ${P}_ERR_SHORT;`);
  c.push(`    if (r->len != (r->pos + 7) / 8) return ${P}_ERR_LONG;`);
  c.push('    for (size_t p = r->pos; p < r->len * 8; p++)');
  c.push(`        if ((r->buf[p >> 3] >> (p & 7)) & 1u) return ${P}_ERR_VALUE;`);
  c.push('    return 0;');
  c.push('}\n');
  c.push('/* The PUBLISH header in front of a payload of n bytes that is already at buf + 7. */');
  c.push('static int publish_head(uint8_t *buf, size_t cap, uint16_t topic, int qos, uint16_t msg_id, size_t n)');
  c.push('{');
  c.push('    size_t total = 7 + n, i = 0;');
  c.push(`    if (qos < -1 || qos > 2) return ${P}_ERR_RANGE;`);
  c.push('    if (total > 255) {');
  c.push('        total += 2;');
  c.push(`        if (total > 0xFFFF || cap < total) return ${P}_ERR_SPACE;`);
  c.push('        memmove(buf + 9, buf + 7, n);');
  c.push('        buf[i++] = 0x01;');
  c.push('        buf[i++] = (uint8_t)(total >> 8);');
  c.push('        buf[i++] = (uint8_t)total;');
  c.push('    } else {');
  c.push('        buf[i++] = (uint8_t)total;');
  c.push('    }');
  c.push('    buf[i++] = 0x0C;');
  c.push('    buf[i++] = (uint8_t)((((qos < 0 ? 3 : qos) & 3) << 5) | 0x01); /* predefined topic id */');
  c.push('    buf[i++] = (uint8_t)(topic >> 8);');
  c.push('    buf[i++] = (uint8_t)topic;');
  c.push('    buf[i++] = (uint8_t)(msg_id >> 8);');
  c.push('    buf[i++] = (uint8_t)msg_id;');
  c.push('    return (int)total;');
  c.push('}\n');

  for (const m of s.messages) {
    const T = `${p}_${m.name}_t`;
    const M = `${P}_${m.name.toUpperCase()}`;
    c.push(`int ${p}_${m.name}_encode(const ${T} *m, uint8_t *buf, size_t cap)`);
    c.push('{');
    c.push('    wr_t w = { buf, cap, 0, 0 };');
    if (!m.fields.length) c.push('    (void)m;');
    if (m.maxBytes) c.push(`    memset(buf, 0, cap < ${M}_MAX_BYTES ? cap : ${M}_MAX_BYTES);`);
    for (const f of m.fields) c.push(...encodeField(f, P));
    c.push(`    if (w.err) return ${P}_ERR_SPACE;`);
    c.push('    return (int)((w.pos + 7) / 8);');
    c.push('}\n');
    c.push(`int ${p}_${m.name}_decode(const uint8_t *buf, size_t len, ${T} *m)`);
    c.push('{');
    c.push('    rd_t r = { buf, len, 0, 0 };');
    c.push('    memset(m, 0, sizeof *m);');
    for (const f of m.fields) c.push(...decodeField(f, P));
    c.push('    return finish(&r);');
    c.push('}\n');
    c.push(`int ${p}_${m.name}_publish(const ${T} *m, int qos, uint16_t msg_id, uint8_t *buf, size_t cap)`);
    c.push('{');
    c.push('    int n;');
    c.push(`    if (cap < 7) return ${P}_ERR_SPACE;`);
    c.push(`    n = ${p}_${m.name}_encode(m, buf + 7, cap - 7);`);
    c.push('    if (n < 0) return n;');
    c.push(`    return publish_head(buf, cap, ${M}_TOPIC, qos, msg_id, (size_t)n);`);
    c.push('}\n');
  }

  c.push(`int ${p}_parse_publish(const uint8_t *buf, size_t len, uint16_t *topic, int *qos, uint16_t *msg_id,`);
  c.push(`                       const uint8_t **data, size_t *data_len)`);
  c.push('{');
  c.push('    size_t total, i = 1;');
  c.push(`    if (len < 7) return ${P}_ERR_SHORT;`);
  c.push('    total = buf[0];');
  c.push('    if (total == 0x01) {');
  c.push('        total = ((size_t)buf[1] << 8) | buf[2];');
  c.push('        i = 3;');
  c.push(`        if (len < 9) return ${P}_ERR_SHORT;`);
  c.push('    }');
  c.push(`    if (total != len) return ${P}_ERR_FRAME;`);
  c.push(`    if (buf[i] != 0x0C || (buf[i + 1] & 3u) != 0x01) return ${P}_ERR_FRAME;`);
  c.push('    *qos = (buf[i + 1] >> 5) & 3;');
  c.push('    if (*qos == 3) *qos = -1;');
  c.push('    *topic = (uint16_t)((buf[i + 2] << 8) | buf[i + 3]);');
  c.push('    *msg_id = (uint16_t)((buf[i + 4] << 8) | buf[i + 5]);');
  c.push('    *data = buf + i + 6;');
  c.push('    *data_len = len - i - 6;');
  c.push('    return 0;');
  c.push('}\n');

  if (down.length) {
    for (const m of down) {
      c.push(`__attribute__((weak)) void ${p}_on_${m.name}(const ${p}_${m.name}_t *m)`);
      c.push('{');
      c.push('    (void)m;');
      c.push('}\n');
    }
    c.push(`int ${p}_dispatch(const uint8_t *buf, size_t len)`);
    c.push('{');
    c.push('    uint16_t topic, msg_id;');
    c.push('    int qos, e;');
    c.push('    const uint8_t *data;');
    c.push('    size_t n;');
    c.push(`    e = ${p}_parse_publish(buf, len, &topic, &qos, &msg_id, &data, &n);`);
    c.push('    if (e) return e;');
    c.push('    switch (topic) {');
    for (const m of down) {
      const M = `${P}_${m.name.toUpperCase()}`;
      c.push(`    case ${M}_TOPIC: {`);
      c.push(`        ${p}_${m.name}_t m;`);
      c.push(`        e = ${p}_${m.name}_decode(data, n, &m);`);
      c.push(`        if (!e) ${p}_on_${m.name}(&m);`);
      c.push('        return e;');
      c.push('    }');
    }
    c.push('    }');
    c.push(`    return ${P}_ERR_FRAME;`);
    c.push('}');
  }

  return { header: h.join('\n'), source: c.join('\n') + '\n', base };
}
