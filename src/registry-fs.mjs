// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Hardcraft
//
// A registry kept as a folder, for Node: registry.json (the domain, the bits, the ranges and where each range goes
// on), schemas/N.json (one per number) and devices.json (which device last reported which number). Plain files,
// meant to be kept in git.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { newRegistry, RegistryError } from './registry.mjs';

const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

export function createRegistry(dir, domain, bits) {
  if (existsSync(join(dir, 'registry.json'))) throw new RegistryError(`${dir} already holds a registry`);
  const reg = newRegistry(domain, bits);
  saveRegistry(dir, reg);
  return reg;
}

export function loadRegistry(dir) {
  if (!existsSync(join(dir, 'registry.json'))) throw new RegistryError(`no registry in ${dir}`);
  const reg = { config: json(join(dir, 'registry.json')), schemas: {}, devices: {} };
  const sd = join(dir, 'schemas');
  if (existsSync(sd))
    for (const f of readdirSync(sd)) {
      const m = f.match(/^(\d+)\.json$/);
      if (m) reg.schemas[Number(m[1])] = json(join(sd, f));
    }
  if (existsSync(join(dir, 'devices.json'))) reg.devices = json(join(dir, 'devices.json'));
  return reg;
}

export function saveRegistry(dir, reg) {
  const sd = join(dir, 'schemas');
  mkdirSync(sd, { recursive: true });
  write(join(dir, 'registry.json'), reg.config);
  for (const f of readdirSync(sd)) {
    const m = f.match(/^(\d+)\.json$/);
    if (m && !reg.schemas[Number(m[1])]) rmSync(join(sd, f));
  }
  for (const [n, e] of Object.entries(reg.schemas)) write(join(sd, `${n}.json`), e);
  write(join(dir, 'devices.json'), reg.devices);
}
