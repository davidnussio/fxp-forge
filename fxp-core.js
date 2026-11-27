/*
 * fxp-core.js — lettura/scrittura dei preset VST2 (.fxp) e dei banchi (.fxb).
 *
 * Formato (big-endian), dalla specifica Steinberg VST 2.4 (vstfxstore.h):
 *   .fxp  CcnK | byteSize | FxCk|FPCh | version | fxID | fxVersion | numParams | prgName[28]
 *         FxCk -> float32 params[numParams]
 *         FPCh -> int32 chunkSize, byte chunk[chunkSize]
 *   .fxb  CcnK | byteSize | FxBk|FBCh | version | fxID | fxVersion | numPrograms | future[128]
 *         (version 2: i primi 4 byte di future = currentProgram)
 *         FxBk -> numPrograms preset .fxp completi
 *         FBCh -> int32 chunkSize, byte chunk[chunkSize]
 * byteSize = dimensione del file meno 8.
 */
(function (root) {
  'use strict';

  const FXP_HEADER = 56;   // fino a prgName incluso
  const FXB_HEADER = 156;  // fino a future[128] incluso
  const NAME_LEN = 28;

  function readStr(dv, off, len) {
    let s = '';
    for (let i = 0; i < len && off + i < dv.byteLength; i++) {
      const c = dv.getUint8(off + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function writeStr(dv, off, len, s) {
    for (let i = 0; i < len; i++) {
      const c = i < s.length ? s.charCodeAt(i) : 0;
      dv.setUint8(off + i, c > 255 ? 63 : c); // fuori da latin-1 -> '?'
    }
  }

  // Plugin ID: 4 caratteri ASCII (es. "XfsX"); si accetta anche 0x1234ABCD.
  function idToInt(id) {
    if (typeof id === 'number') return id >>> 0;
    const s = String(id).trim();
    if (/^0x[0-9a-f]{1,8}$/i.test(s)) return parseInt(s, 16) >>> 0;
    if (s.length !== 4) throw new Error('Il Plugin ID deve avere esattamente 4 caratteri (o essere esadecimale 0x…).');
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const c = s.charCodeAt(i);
      if (c > 255) throw new Error('Il Plugin ID contiene caratteri non validi.');
      n = (n * 256) + c;
    }
    return n >>> 0;
  }

  function intToId(n) {
    n >>>= 0;
    let s = '';
    for (let i = 3; i >= 0; i--) s += String.fromCharCode((n >>> (i * 8)) & 0xff);
    return s;
  }

  function idIsPrintable(n) {
    const s = intToId(n);
    return /^[\x20-\x7e]{4}$/.test(s);
  }

  function idLabel(n) {
    const hex = '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
    return idIsPrintable(n) ? `${intToId(n)} (${hex})` : hex;
  }

  function toDV(buf) {
    if (buf instanceof DataView) return buf;
    if (ArrayBuffer.isView(buf)) return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    return new DataView(buf);
  }

  function parseProgram(dv, off, warnings) {
    const magic = readStr(dv, off + 8, 4);
    const p = {
      kind: 'fxp',
      version: dv.getInt32(off + 12),
      fxID: dv.getUint32(off + 16),
      fxVersion: dv.getInt32(off + 20),
      numParams: dv.getInt32(off + 24),
      name: readStr(dv, off + 28, NAME_LEN),
    };
    const byteSize = dv.getInt32(off + 4);
    if (magic === 'FxCk') {
      p.type = 'params';
      const avail = Math.floor((dv.byteLength - off - FXP_HEADER) / 4);
      let n = p.numParams;
      if (n < 0 || n > avail) {
        warnings.push(`Il file dichiara ${p.numParams} parametri ma ne contiene ${avail}: letti ${Math.max(0, Math.min(n, avail))}.`);
        n = Math.max(0, Math.min(n, avail));
      }
      p.params = new Float32Array(n);
      for (let i = 0; i < n; i++) p.params[i] = dv.getFloat32(off + FXP_HEADER + i * 4);
      p.numParams = n;
      p.size = FXP_HEADER + n * 4;
    } else if (magic === 'FPCh') {
      p.type = 'chunk';
      const size = dv.getInt32(off + FXP_HEADER);
      const avail = dv.byteLength - off - FXP_HEADER - 4;
      let n = size;
      if (n < 0 || n > avail) {
        warnings.push(`Il chunk dichiara ${size} byte ma il file ne contiene ${avail}.`);
        n = Math.max(0, Math.min(n, avail));
      }
      p.chunk = new Uint8Array(dv.buffer.slice(dv.byteOffset + off + FXP_HEADER + 4, dv.byteOffset + off + FXP_HEADER + 4 + n));
      p.size = FXP_HEADER + 4 + n;
    } else {
      throw new Error(`Tipo di preset sconosciuto: "${magic}" (attesi FxCk o FPCh).`);
    }
    // La specifica vuole size-8; Serum scrive la dimensione totale, Surge XT scrive 0.
    // Si memorizza la convenzione per riscriverla uguale.
    if (byteSize === p.size - 8) p.byteSizeMode = 'spec';
    else if (byteSize === p.size) p.byteSizeMode = 'total';
    else if (byteSize === 0) p.byteSizeMode = 'zero';
    else {
      p.byteSizeMode = 'spec';
      warnings.push(`byteSize nell'intestazione (${byteSize}) diverso da quello calcolato (${p.size - 8}); al salvataggio verrà corretto.`);
    }
    return p;
  }

  /** Legge un .fxp o .fxb. Restituisce {kind:'fxp'|'fxb', ...} con campo warnings. */
  function parse(buf) {
    const dv = toDV(buf);
    if (dv.byteLength < 28 || readStr(dv, 0, 4) !== 'CcnK') {
      throw new Error('Non è un file FXP/FXB: manca la firma "CcnK" all\'inizio.');
    }
    const warnings = [];
    const magic = readStr(dv, 8, 4);
    if (magic === 'FxCk' || magic === 'FPCh') {
      if (dv.byteLength < FXP_HEADER) throw new Error('File troppo corto per essere un preset .fxp.');
      const p = parseProgram(dv, 0, warnings);
      p.warnings = warnings;
      return p;
    }
    if (magic === 'FxBk' || magic === 'FBCh') {
      if (dv.byteLength < FXB_HEADER) throw new Error('File troppo corto per essere un banco .fxb.');
      const b = {
        kind: 'fxb',
        version: dv.getInt32(12),
        fxID: dv.getUint32(16),
        fxVersion: dv.getInt32(20),
        numPrograms: dv.getInt32(24),
        currentProgram: 0,
        warnings,
      };
      if (b.version >= 2) b.currentProgram = dv.getInt32(28);
      if (magic === 'FxBk') {
        b.type = 'params';
        b.programs = [];
        let off = FXB_HEADER;
        for (let i = 0; i < b.numPrograms; i++) {
          if (off + FXP_HEADER > dv.byteLength) {
            warnings.push(`Il banco dichiara ${b.numPrograms} preset ma ne contiene ${i}.`);
            break;
          }
          if (readStr(dv, off, 4) !== 'CcnK') {
            warnings.push(`Preset ${i + 1}: firma CcnK mancante, lettura interrotta.`);
            break;
          }
          const p = parseProgram(dv, off, warnings);
          b.programs.push(p);
          off += p.size;
        }
        b.numPrograms = b.programs.length;
      } else {
        b.type = 'chunk';
        const size = dv.getInt32(FXB_HEADER);
        const avail = dv.byteLength - FXB_HEADER - 4;
        let n = size;
        if (n < 0 || n > avail) {
          warnings.push(`Il chunk dichiara ${size} byte ma il file ne contiene ${avail}.`);
          n = Math.max(0, Math.min(n, avail));
        }
        b.chunk = new Uint8Array(dv.buffer.slice(dv.byteOffset + FXB_HEADER + 4, dv.byteOffset + FXB_HEADER + 4 + n));
      }
      return b;
    }
    throw new Error(`Tipo sconosciuto: "${magic}" (attesi FxCk, FPCh, FxBk o FBCh).`);
  }

  function writeFxpHeader(dv, off, magic, size, p) {
    writeStr(dv, off, 4, 'CcnK');
    dv.setInt32(off + 4, p.byteSizeMode === 'total' ? size : p.byteSizeMode === 'zero' ? 0 : size - 8);
    writeStr(dv, off + 8, 4, magic);
    dv.setInt32(off + 12, p.version == null ? 1 : p.version);
    dv.setUint32(off + 16, idToInt(p.fxID));
    dv.setInt32(off + 20, p.fxVersion | 0);
    dv.setInt32(off + 24, p.numParams | 0);
    writeStr(dv, off + 28, NAME_LEN, p.name || '');
  }

  function clamp01(v) {
    v = Number(v);
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /** Preset a parametri (FxCk). p = {fxID, fxVersion, name, params[]} */
  function buildFxp(p) {
    const params = p.params || [];
    const size = FXP_HEADER + params.length * 4;
    const buf = new ArrayBuffer(size);
    const dv = new DataView(buf);
    writeFxpHeader(dv, 0, 'FxCk', size, Object.assign({}, p, { numParams: params.length }));
    for (let i = 0; i < params.length; i++) dv.setFloat32(FXP_HEADER + i * 4, clamp01(params[i]));
    return new Uint8Array(buf);
  }

  /** Preset a chunk opaco (FPCh). p = {fxID, fxVersion, numParams, name, chunk} */
  function buildFxpChunk(p) {
    const chunk = p.chunk || new Uint8Array(0);
    const size = FXP_HEADER + 4 + chunk.length;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    writeFxpHeader(dv, 0, 'FPCh', size, p);
    dv.setInt32(FXP_HEADER, chunk.length);
    out.set(chunk, FXP_HEADER + 4);
    return out;
  }

  function buildProgram(p) {
    return p.type === 'chunk' ? buildFxpChunk(p) : buildFxp(p);
  }

  function writeFxbHeader(dv, magic, size, b, numPrograms) {
    writeStr(dv, 0, 4, 'CcnK');
    dv.setInt32(4, size - 8);
    writeStr(dv, 8, 4, magic);
    const version = b.version == null ? 2 : b.version;
    dv.setInt32(12, version);
    dv.setUint32(16, idToInt(b.fxID));
    dv.setInt32(20, b.fxVersion | 0);
    dv.setInt32(24, numPrograms);
    if (version >= 2) dv.setInt32(28, b.currentProgram | 0);
    // il resto di future[128] resta a zero
  }

  /** Banco di preset a parametri (FxBk). b = {fxID, fxVersion, programs:[{name, params}]} */
  function buildFxb(b) {
    const progs = b.programs.map((p) => buildFxp({
      fxID: b.fxID, fxVersion: b.fxVersion, name: p.name, params: p.params, version: p.version,
    }));
    const size = FXB_HEADER + progs.reduce((s, u) => s + u.length, 0);
    const out = new Uint8Array(size);
    writeFxbHeader(new DataView(out.buffer), 'FxBk', size, b, progs.length);
    let off = FXB_HEADER;
    for (const u of progs) { out.set(u, off); off += u.length; }
    return out;
  }

  /** Banco a chunk opaco (FBCh). b = {fxID, fxVersion, numPrograms, chunk} */
  function buildFxbChunk(b) {
    const chunk = b.chunk || new Uint8Array(0);
    const size = FXB_HEADER + 4 + chunk.length;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    writeFxbHeader(dv, 'FBCh', size, b, b.numPrograms | 0);
    dv.setInt32(FXB_HEADER, chunk.length);
    out.set(chunk, FXB_HEADER + 4);
    return out;
  }

  // ---- Generatori -------------------------------------------------------

  /** RNG riproducibile (mulberry32). seed: numero o stringa. */
  function makeRng(seed) {
    let h = 1779033703;
    const s = String(seed == null || seed === '' ? Date.now() : seed);
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    let a = h >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function isLocked(locked, i) {
    return locked ? (locked instanceof Set ? locked.has(i) : !!locked[i]) : false;
  }

  function randomize(params, rng, locked) {
    return Array.from(params, (v, i) => (isLocked(locked, i) ? v : rng()));
  }

  /** Sposta ogni parametro di ±amount (0..1) attorno al valore attuale. */
  function mutate(params, amount, rng, locked) {
    return Array.from(params, (v, i) => (isLocked(locked, i) ? v : clamp01(v + (rng() * 2 - 1) * amount)));
  }

  /** Interpolazione lineare tra due preset (t = 0 -> a, t = 1 -> b). */
  function morph(a, b, t, locked) {
    const n = Math.min(a.length, b.length);
    const out = Array.from(a);
    for (let i = 0; i < n; i++) if (!isLocked(locked, i)) out[i] = clamp01(a[i] + (b[i] - a[i]) * t);
    return out;
  }

  // ---- ZIP (solo "store", senza compressione) ---------------------------

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    return Uint8Array.from(Buffer.from(s, 'utf8'));
  }

  /** files: [{name, data: Uint8Array}] -> Uint8Array dello zip */
  function buildZip(files, date) {
    const d = date || new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const f of files) {
      const name = utf8(f.name);
      const data = f.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + name.length);
      const l = new DataView(lh.buffer);
      l.setUint32(0, 0x04034b50, true);
      l.setUint16(4, 20, true);
      l.setUint16(6, 0x0800, true); // nomi in UTF-8
      l.setUint16(8, 0, true);      // store
      l.setUint16(10, dosTime, true);
      l.setUint16(12, dosDate, true);
      l.setUint32(14, crc, true);
      l.setUint32(18, data.length, true);
      l.setUint32(22, data.length, true);
      l.setUint16(26, name.length, true);
      l.setUint16(28, 0, true);
      lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length);
      const c = new DataView(ch.buffer);
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true);
      c.setUint16(12, dosTime, true);
      c.setUint16(14, dosDate, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true);
      c.setUint32(24, data.length, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      ch.set(name, 46);
      locals.push(lh, data);
      centrals.push(ch);
      offset += lh.length + data.length;
    }
    const cdSize = centrals.reduce((s, u) => s + u.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true);
    e.setUint32(16, offset, true);
    const parts = locals.concat(centrals, [end]);
    const out = new Uint8Array(parts.reduce((s, u) => s + u.length, 0));
    let o = 0;
    for (const u of parts) { out.set(u, o); o += u.length; }
    return out;
  }

  function safeFileName(s, fallback) {
    const clean = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
    return clean || fallback || 'preset';
  }

  const api = {
    FXP_HEADER, FXB_HEADER, NAME_LEN,
    parse, buildFxp, buildFxpChunk, buildProgram, buildFxb, buildFxbChunk,
    idToInt, intToId, idLabel, idIsPrintable,
    makeRng, randomize, mutate, morph, clamp01,
    crc32, buildZip, safeFileName,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FXP = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
