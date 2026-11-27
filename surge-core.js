/*
 * surge-core.js — patch Surge XT dentro un .fxp a chunk (Plugin ID "cjs3").
 *
 * Chunk (little-endian):
 *   char tag[4] = "sub3" | uint32 xmlSize | uint32 wtSize[2][3] | xml[xmlSize] | wavetable...
 * L'XML contiene <meta name category comment author .../> e <parameters> con un
 * elemento per parametro:  <a_osc1_pitch type="2" value="0.00000000000000" .../>
 *   type 0 = intero (selettori, tipi, switch)   type 2 = float (unità reali)
 * Si modificano solo gli attributi value e meta: il resto dell'XML e le
 * wavetable restano identici byte per byte.
 */
(function (root) {
  'use strict';

  const HEADER = 32;
  const PARAM_RE = /<([A-Za-z0-9_]+) type="(\d+)" value="([^"]*)"/g;

  // L'XML è gestito come "stringa binaria" (1 carattere = 1 byte) per non alterare
  // nessun byte: alcune patch contengono testo Latin-1 non valido in UTF-8.
  function dec(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
    return s;
  }
  function enc(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return out;
  }
  // testo dell'utente -> byte UTF-8 come stringa binaria, e ritorno
  function toBin(s) { return dec(new TextEncoder().encode(String(s))); }
  function fromBin(b) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(enc(b)); } catch (e) { return b; }
  }

  function isSurgeChunk(chunk) {
    return chunk && chunk.length >= HEADER && chunk[0] === 0x73 && chunk[1] === 0x75 && chunk[2] === 0x62 && chunk[3] >= 0x30 && chunk[3] <= 0x39; // "sub0".."sub9"
  }

  function xmlEscape(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function xmlUnescape(s) {
    return String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
  }

  function paramsBlock(xml) {
    const a = xml.indexOf('<parameters>');
    const b = xml.indexOf('</parameters>');
    if (a < 0 || b < 0) throw new Error('Patch Surge senza blocco <parameters>.');
    return [a, b];
  }

  /** chunk (Uint8Array) -> { tag, wtSizes, xml, tail, meta, params:[{name,type,value,num}], index } */
  function parse(chunk) {
    if (!isSurgeChunk(chunk)) throw new Error('Il chunk non è una patch Surge (manca "sub3").');
    const dv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const xmlSize = dv.getUint32(4, true);
    if (HEADER + xmlSize > chunk.length) throw new Error('Patch Surge troncata: XML più lungo del chunk.');
    const wtSizes = [];
    for (let i = 0; i < 6; i++) wtSizes.push(dv.getUint32(8 + i * 4, true));
    const xml = dec(chunk.subarray(HEADER, HEADER + xmlSize));
    const tail = chunk.slice(HEADER + xmlSize);
    const header = chunk.slice(0, HEADER);

    const meta = { name: '', category: '', author: '', comment: '' };
    const m = xml.match(/<meta\b([^>]*)>/);
    if (m) for (const k of Object.keys(meta)) {
      const a = m[1].match(new RegExp('\\s' + k + '="([^"]*)"'));
      if (a) meta[k] = xmlUnescape(fromBin(a[1]));
    }
    const rev = xml.match(/<patch revision="(\d+)"/);

    const [a, b] = paramsBlock(xml);
    const params = [];
    const index = {};
    const block = xml.slice(a, b);
    let r;
    PARAM_RE.lastIndex = 0;
    while ((r = PARAM_RE.exec(block))) {
      const p = { name: r[1], type: +r[2], value: r[3], num: parseFloat(r[3]) };
      index[p.name] = params.length;
      params.push(p);
    }
    return { tag: String.fromCharCode(...header.subarray(0, 4)), header, wtSizes, xml, tail, meta, revision: rev ? +rev[1] : null, params, index };
  }

  function fmtValue(p, v) {
    if (p.type === 2) {
      const n = Number(v);
      return (Number.isFinite(n) ? n : 0).toFixed(14);
    }
    return String(Math.round(Number(v)) | 0);
  }

  /** Ricostruisce il chunk. values: {nome: numero} (solo i parametri cambiati); meta: {name,...} */
  function build(s, values, meta) {
    let xml = s.xml;
    const [a, b] = paramsBlock(xml);
    const byName = {};
    for (const p of s.params) byName[p.name] = p;
    const block = xml.slice(a, b).replace(PARAM_RE, (all, name, type, value) => {
      if (!values || !(name in values)) return all;
      const p = byName[name] || { type: +type };
      return `<${name} type="${type}" value="${fmtValue(p, values[name])}"`;
    });
    xml = xml.slice(0, a) + block + xml.slice(b);
    if (meta) {
      xml = xml.replace(/<meta\b([^>]*)>/, (all, attrs) => {
        let out = attrs;
        for (const k of Object.keys(meta)) {
          const v = toBin(xmlEscape(meta[k] == null ? '' : meta[k]));
          const re = new RegExp('(\\s' + k + '=")[^"]*(")');
          out = re.test(out) ? out.replace(re, (_, p1, p2) => p1 + v + p2) : out.replace(/(\s*\/?)$/, ` ${k}="${v}"$1`);
        }
        return '<meta' + out + '>';
      });
    }
    const x = enc(xml);
    const out = new Uint8Array(HEADER + x.length + s.tail.length);
    out.set(s.header, 0);
    new DataView(out.buffer).setUint32(4, x.length, true);
    out.set(x, HEADER);
    out.set(s.tail, HEADER + x.length);
    return out;
  }

  // ---- classificazione dei parametri -------------------------------------

  /** Chiave per la tabella degli intervalli: i parametri degli oscillatori e degli
   *  effetti cambiano significato col tipo, quindi la chiave include il tipo. */
  function rangeKey(name, typeOf) {
    let m = name.match(/^([ab])_osc(\d+)_param(\d+)$/);
    if (m) return 'osc' + typeOf(`${m[1]}_osc${m[2]}_type`) + '_param' + m[3];
    m = name.match(/^fx(\d+)_p(\d+)$/);
    if (m) return 'fx' + typeOf(`fx${m[1]}_type`) + '_p' + m[2];
    return name.replace(/^[ab]_/, '').replace(/\d+/g, '#');
  }

  const GROUPS = [
    ['osc', 'Oscillatori', (n) => /^[ab]_osc\d/.test(n)],
    ['mix', 'Mixer', (n) => /^[ab]_(level|mute|solo|route)_/.test(n)],
    ['filter', 'Filtri e waveshaper', (n) => /^[ab]_(filter|f\d|f_balance|feedback|fb_config|ws_|lowcut)/.test(n)],
    ['env', 'Inviluppi', (n) => /^[ab]_env\d/.test(n)],
    ['lfo', 'LFO e modulatori', (n) => /^[ab]_lfo\d/.test(n)],
    ['scene', 'Scena (pitch, glide, volume, pan…)', (n) => /^[ab]_/.test(n)],
    ['fx', 'Effetti', (n) => /^fx\d+_/.test(n) || /^volume_FX/.test(n)],
    ['global', 'Globali', () => true],
  ];
  function groupOf(name) {
    for (const g of GROUPS) if (g[2](name)) return g[0];
    return 'global';
  }

  // Mai toccati dai generatori: cambierebbero struttura, polifonia o livello generale.
  const NEVER = /^(volume|[ab]_volume|scene_active|scenemode|splitkey|polylimit|fx_disable|fx_bypass|[ab]_polymode|[ab]_octave)$|_type$|_mute_|_solo_|_route_|_deform$|_unipolar$|_sync$|_temposync$|_keytrack$|_mode$|_trigmode$|_retrigger$|^[ab]_pbrange_|^[ab]_ktrkroot$/;

  function makeTypeOf(s, values) {
    return (name) => {
      if (values && name in values) return Math.round(values[name]);
      const i = s.index[name];
      return i == null ? 'x' : Math.round(s.params[i].num);
    };
  }

  /**
   * Genera nuovi valori. ranges: tabella {chiave: {t, min, max, lo, hi, vals?}}.
   * opts: { mode:'mutate'|'random', amount:0..1, groups:Set, switches:boolean, locked:Set }
   * Restituisce {nome: valore} dei soli parametri cambiati.
   */
  function generate(s, ranges, opts, rng) {
    const out = {};
    const amount = opts.amount == null ? 0.15 : opts.amount;
    const pick = (p) => !(opts.locked && opts.locked.has(p.name)) && (!opts.groups || opts.groups.has(groupOf(p.name)));

    // 1) selettori (tipi di oscillatore/filtro/FX inclusi) solo se richiesto
    if (opts.switches) {
      for (const p of s.params) {
        if (p.type !== 0 || !pick(p)) continue;
        if (/^(volume|scene_active|scenemode|splitkey|polylimit|fx_disable|fx_bypass)$/.test(p.name)) continue;
        const r = ranges[rangeKey(p.name, makeTypeOf(s, out))];
        if (!r || !r.vals || r.vals.length < 2) continue;
        if (opts.mode === 'random' || rng() < amount) {
          const v = r.vals[Math.floor(rng() * r.vals.length)];
          if (v !== Math.round(p.num)) out[p.name] = v;
        }
      }
    }
    // 2) parametri continui
    const typeOf = makeTypeOf(s, out);
    for (const p of s.params) {
      if (p.type !== 2 || !pick(p) || NEVER.test(p.name)) continue;
      const r = ranges[rangeKey(p.name, typeOf)];
      if (!r || !(r.max > r.min)) continue;
      // intervalli spuri (interi letti come float in alcune patch): darebbero valori assurdi e silenzio
      if (Math.max(Math.abs(r.min), Math.abs(r.max)) > 1e6) continue;
      const span = (r.hi > r.lo ? r.hi - r.lo : r.max - r.min);
      let v;
      if (opts.mode === 'random') v = r.lo + rng() * (r.hi - r.lo || r.max - r.min);
      else {
        const base = Number.isFinite(p.num) ? p.num : r.lo;
        v = base + (rng() * 2 - 1) * amount * span;
      }
      v = Math.min(r.max, Math.max(r.min, v));
      if (Math.abs(v - p.num) > 1e-9) out[p.name] = v;
    }
    return out;
  }

  /** Morph tra due patch Surge: solo i float con lo stesso nome; t 0..1 */
  function morph(a, b, t, opts) {
    const out = {};
    for (const p of a.params) {
      if (p.type !== 2 || NEVER.test(p.name)) continue;
      if (opts && opts.locked && opts.locked.has(p.name)) continue;
      if (opts && opts.groups && !opts.groups.has(groupOf(p.name))) continue;
      const i = b.index[p.name];
      if (i == null) continue;
      const q = b.params[i];
      if (q.type !== 2 || !Number.isFinite(q.num) || !Number.isFinite(p.num)) continue;
      // non mescolare parametri di oscillatori/effetti di tipo diverso
      const ka = rangeKey(p.name, makeTypeOf(a)), kb = rangeKey(p.name, makeTypeOf(b));
      if (ka !== kb) continue;
      const v = p.num + (q.num - p.num) * t;
      if (Math.abs(v - p.num) > 1e-9) out[p.name] = v;
    }
    return out;
  }

  /** Accumula statistiche per costruire la tabella degli intervalli. */
  function collect(stats, s) {
    const typeOf = makeTypeOf(s);
    for (const p of s.params) {
      if (!Number.isFinite(p.num)) continue;
      const k = rangeKey(p.name, typeOf);
      let st = stats[k];
      if (!st) st = stats[k] = { t: p.type, nums: [], vals: new Set() };
      st.nums.push(p.num);
      if (p.type === 0 && st.vals.size <= 64) st.vals.add(Math.round(p.num));
    }
  }

  function finalize(stats) {
    const out = {};
    for (const k of Object.keys(stats).sort()) {
      const st = stats[k];
      const a = st.nums.slice().sort((x, y) => x - y);
      const q = (f) => a[Math.min(a.length - 1, Math.max(0, Math.round(f * (a.length - 1))))];
      const r = { t: st.t, n: a.length, min: a[0], max: a[a.length - 1], lo: q(0.05), hi: q(0.95) };
      if (st.t === 0 && st.vals.size <= 64) r.vals = Array.from(st.vals).sort((x, y) => x - y);
      for (const f of ['min', 'max', 'lo', 'hi']) r[f] = +r[f].toPrecision(7);
      out[k] = r;
    }
    return out;
  }

  const api = { HEADER, isSurgeChunk, parse, build, rangeKey, groupOf, GROUPS: GROUPS.map(([id, label]) => ({ id, label })), NEVER, generate, morph, collect, finalize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SURGE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
