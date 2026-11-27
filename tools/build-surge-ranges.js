#!/usr/bin/env node
/*
 * Costruisce surge-ranges.js (intervalli osservati di ogni parametro Surge XT)
 * leggendo tutte le patch .fxp in una o più cartelle.
 *
 *   node tools/build-surge-ranges.js "C:\ProgramData\Surge XT" ["altra cartella" ...]
 */
const fs = require('fs');
const path = require('path');
const FXP = require('../fxp-core.js');
const SURGE = require('../surge-core.js');

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.error('Uso: node tools/build-surge-ranges.js <cartella patch Surge> [...]');
  process.exit(1);
}

function* walk(d) {
  let ents;
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.fxp$/i.test(e.name)) yield p;
  }
}

const stats = {};
let ok = 0, skipped = 0;
for (const d of dirs) {
  for (const f of walk(d)) {
    try {
      const b = fs.readFileSync(f);
      const p = FXP.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
      if (p.kind !== 'fxp' || p.type !== 'chunk' || !SURGE.isSurgeChunk(p.chunk)) { skipped++; continue; }
      SURGE.collect(stats, SURGE.parse(p.chunk));
      ok++;
    } catch (e) { skipped++; }
  }
}
const table = SURGE.finalize(stats);
const out = path.join(__dirname, '..', 'surge-ranges.js');
const body = '/* Generato da tools/build-surge-ranges.js da ' + ok + ' patch Surge XT. Non modificare a mano. */\n' +
  'globalThis.SURGE_RANGES = ' + JSON.stringify(table) + ';\n' +
  "if (typeof module !== 'undefined') module.exports = globalThis.SURGE_RANGES;\n";
fs.writeFileSync(out, body);
console.log(`Patch lette: ${ok}, saltate: ${skipped}, chiavi: ${Object.keys(table).length}, file: ${out} (${(body.length / 1024).toFixed(1)} KB)`);
