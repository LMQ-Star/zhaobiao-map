/* MMCore — 找表地图纯逻辑：坐标纠偏 / 距离 / 名单解析 / 加密 / KML&GPX&KMZ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MMCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PI = Math.PI, AXIS = 6378245.0, EE = 0.00669342162296594323, ITER = 210000;
  const enc = new TextEncoder(), dec = new TextDecoder();

  const outOfChina = (lat, lng) => !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
  const tLat = (x, y) => -100 + 2 * x + 3 * y + .2 * y * y + .1 * x * y + .2 * Math.sqrt(Math.abs(x))
    + (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3
    + (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3
    + (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  const tLng = (x, y) => 300 + x + 2 * y + .1 * x * x + .1 * x * y + .1 * Math.sqrt(Math.abs(x))
    + (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3
    + (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3
    + (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;

  function wgs2gcj(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    let dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35);
    const rad = lat / 180 * PI, s = Math.sin(rad), m = 1 - EE * s * s, sq = Math.sqrt(m);
    dLat = (dLat * 180) / ((AXIS * (1 - EE)) / (m * sq) * PI);
    dLng = (dLng * 180) / (AXIS / sq * Math.cos(rad) * PI);
    return [lat + dLat, lng + dLng];
  }
  function gcj2wgs(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    let wl = lat, wn = lng;
    for (let i = 0; i < 6; i++) { const g = wgs2gcj(wl, wn); wl += lat - g[0]; wn += lng - g[1]; }
    return [wl, wn];
  }

  function dist(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return null;
    const dLat = (b.lat - a.lat) * PI / 180, dLng = (b.lng - a.lng) * PI / 180;
    const s1 = Math.sin(dLat / 2), s2 = Math.sin(dLng / 2);
    const h = s1 * s1 + Math.cos(a.lat * PI / 180) * Math.cos(b.lat * PI / 180) * s2 * s2;
    return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const fmtDist = m => (m == null || !isFinite(m)) ? '' : (m < 1000 ? Math.round(m) + ' 米' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' 公里');

  /* 名单解析：按内容猜列 */
  function splitLine(ln) {
    let tk = ln.split(/\t|\||,|;|，|；/).map(s => s.trim()).filter(Boolean);
    if (tk.length < 2) tk = ln.split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
    if (tk.length < 2) tk = ln.split(/\s+/).map(s => s.trim()).filter(Boolean);
    return tk;
  }
  function parseText(txt) {
    const lines = String(txt || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const rows = []; let headerSkipped = 0;
    for (let idx = 0; idx < lines.length; idx++) {
      const ln = lines[idx];
      if (idx < 3 && /(户名|资产编号|用户编号|客户名称|用电地址|姓名)/.test(ln) && ln.length < 80) { headerSkipped++; continue; }
      const tk = splitLine(ln);
      if (!tk.length) continue;
      if (tk.length === 1) { if (/^[\u4e00-\u9fa5·]{2,8}$/.test(tk[0])) rows.push({ n: tk[0], raw: ln }); continue; }
      const codes = []; let name = '', phone = '', addr = '', house = '';
      for (let i = 0; i < tk.length; i++) {
        const t = tk[i], ph = t.replace(/[\s\-()]/g, '');
        if (/^1[3-9]\d{9}$/.test(ph)) { if (!phone) phone = ph; continue; }
        const d = t.replace(/[\s\-]/g, '');
        if (/^\d{5,}$/.test(d)) { codes.push(d); continue; }
        if (/(村|组|队|号|路|街|巷|小区)/.test(t) && t.length > 3) { if (!addr) addr = t; continue; }
        if (/(屋|院|场|湾|冲|塘|坳|坪)$/.test(t) && t.length <= 10) { if (!house) house = t; continue; }
        if (/^[\u4e00-\u9fa5·]{2,6}$/.test(t) && !name) name = t;
      }
      if (codes.length > 1) codes.sort((a, b) => b.length - a.length);
      if (name || codes.length) rows.push({ c: codes[0] || '', u: codes[1] || '', n: name, p: phone, h: house, a: addr, raw: ln });
    }
    return { rows, headerSkipped };
  }

  /* 加密：PIN → PBKDF2(210k, SHA-256) → AES-256-GCM */
  const subtle = () => { if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('当前环境不支持 WebCrypto 加密'); return crypto.subtle; };
  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  function b64(buf) {
    const u = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function ub64(s) {
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  async function deriveKey(pin, saltB64) {
    const base = await subtle().importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveKey']);
    return subtle().deriveKey({ name: 'PBKDF2', salt: ub64(saltB64), iterations: ITER, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, obj) {
    const iv = rand(12), ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function unseal(key, box) {
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: ub64(box.iv) }, key, ub64(box.ct));
    return JSON.parse(dec.decode(pt));
  }
  const newSalt = () => b64(rand(16));

  /* KML / CSV 导出 */
  const xmlEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[m]));
  function toKml(cs, opts) {
    const out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
      '<name>' + xmlEsc((opts && opts.name) || '台区用户') + '</name>',
      '<Style id="s1"><IconStyle><scale>0.8</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/blu-blank.png</href></Icon></IconStyle></Style>'];
    for (const c of (cs || [])) {
      if (c.lat == null || c.lng == null) continue;
      const w = gcj2wgs(c.lat, c.lng);
      const desc = [c.c && '资产编号: ' + c.c, c.u && '用户编号: ' + c.u, c.p && '电话: ' + c.p,
        c.v && '所属村: ' + c.v, c.h && '大屋: ' + c.h, c.a && '地址: ' + c.a, c.nt && '备注: ' + c.nt].filter(Boolean).join('\n');
      out.push('<Placemark><name>' + xmlEsc(c.n || '未命名') + '</name><description>' + xmlEsc(desc) +
        '</description><styleUrl>#s1</styleUrl><Point><coordinates>' + w[1].toFixed(6) + ',' + w[0].toFixed(6) + ',0</coordinates></Point></Placemark>');
    }
    out.push('</Document></kml>');
    return out.join('\n');
  }
  function toCsv(cs) {
    const lines = ['资产编号,户名,用户编号,电话,大屋,地址,纬度,经度,备注'];
    for (const c of (cs || [])) {
      lines.push([c.c, c.n, c.u, c.p, c.h, c.a, c.lat == null ? '' : c.lat, c.lng == null ? '' : c.lng, c.nt]
        .map(v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','));
    }
    return '\ufeff' + lines.join('\r\n');
  }

  /* KML / GPX / KMZ 解析与匹配 */
  const decodeXml = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

  function parseDesc(desc) {
    const res = { c: '', u: '', p: '', h: '', a: '', v: '', nt: '' }, rest = [];
    const normTxt = String(desc || '')
      .replace(/(?:^|[\s;；]+)(资产编号|表计编号|电能表编号|表号|用户编号|户号|联系电话|手机|电话|大屋\s*\/\s*院子|大屋|院子|用电地址|地址|所属村|文件夹|备注|说明)\s*[:：]/g, '\n$1:');
    const map = [
      [/^(资产编号|表计编号|电能表编号|表号)$/, 'c'],
      [/^(用户编号|户号)$/, 'u'],
      [/^(联系电话|手机|电话)$/, 'p'],
      [/^(大屋\s*\/\s*院子|大屋|院子)$/, 'h'],
      [/^(用电地址|地址)$/, 'a'],
      [/^(所属村|文件夹)$/, 'v'],
      [/^(备注|说明)$/, 'nt']
    ];
    for (const raw of normTxt.split(/\n+/)) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^([^:：]{1,10})\s*[:：]\s*(.*)$/);
      let hit = '';
      if (m) for (let i = 0; i < map.length; i++) if (map[i][0].test(m[1].trim())) { hit = map[i][1]; break; }
      if (hit) {
        const val = m[2].trim();
        if (val) res[hit] = res[hit] ? (res[hit] + ' ' + val) : val;
      } else rest.push(line);
    }
    if (rest.length) {
      const extra = rest.join(' ');
      if (!res.a) res.a = extra.slice(0, 80);
      else res.nt = res.nt ? (res.nt + ' ' + extra) : extra;
    }
    if (!res.p) {
      const pm = (res.a + ' ' + res.nt).match(/1[3-9]\d{9}/);
      if (pm) res.p = pm[0];
    }
    return res;
  }

  function parseKml(text) {
    const s = String(text || ''), out = [], stack = [];
    const skipDir = /^(我的位置|本地收藏夹|台区用户|未分组|默认文件夹|收藏夹)(\[\d+\])?$/;
    const re = /<Folder\b[^>]*>|<\/Folder>|<Placemark\b[\s\S]*?<\/Placemark>/gi;
    let m;
    while ((m = re.exec(s))) {
      const tok = m[0];
      if (/^<Folder/i.test(tok)) {
        const rest = s.slice(re.lastIndex, re.lastIndex + 400);
        const cut = rest.search(/<(?:Folder|Placemark|\/Folder)\b/i);
        const head = cut >= 0 ? rest.slice(0, cut) : rest;
        const fn = head.match(/<name[^>]*>([\s\S]*?)<\/name>/i);
        stack.push(fn ? decodeXml(fn[1]).replace(/\[\d+\]$/, '').trim() : '');
        continue;
      }
      if (/^<\/Folder/i.test(tok)) { stack.pop(); continue; }
      const co = tok.match(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i);
      const cm = co && co[1].match(/(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)/);
      if (!cm) continue;
      const lng = +cm[1], lat = +cm[2];
      if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      const nm = tok.match(/<name[^>]*>([\s\S]*?)<\/name>/i), ds = tok.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
      let folder = '';
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i] && !skipDir.test(stack[i])) { folder = stack[i]; break; }
      out.push({ name: decodeXml(nm ? nm[1] : ''), desc: decodeXml(ds ? ds[1] : ''), folder, lat, lng });
    }
    return out;
  }
  function parseGpx(text) {
    const out = [], re = /<wpt\b([^>]*)>([\s\S]*?)<\/wpt>/gi; let m;
    while ((m = re.exec(String(text || '')))) {
      const la = m[1].match(/\blat\s*=\s*["'](-?\d+\.?\d*)["']/i), lo = m[1].match(/\blon\s*=\s*["'](-?\d+\.?\d*)["']/i);
      if (!la || !lo) continue;
      const nm = m[2].match(/<name[^>]*>([\s\S]*?)<\/name>/i), ds = m[2].match(/<desc[^>]*>([\s\S]*?)<\/desc>/i);
      out.push({ name: decodeXml(nm ? nm[1] : ''), desc: decodeXml(ds ? ds[1] : ''), lat: +la[1], lng: +lo[1] });
    }
    return out;
  }
  const parseAny = t => /<gpx[\s>]/i.test(t) ? parseGpx(t) : parseKml(t);

  async function unzipKmz(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf); let eocd = -1;
    for (let i = u8.length - 22; i >= 0 && i > u8.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('不是有效的 KMZ');
    let off = dv.getUint32(eocd + 16, true), entry = null;
    for (let k = 0, cnt = dv.getUint16(eocd + 10, true); k < cnt; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      if (/\.kml$/i.test(dec.decode(u8.subarray(off + 46, off + 46 + nlen)))) {
        entry = { method: dv.getUint16(off + 10, true), csize: dv.getUint32(off + 20, true), lho: dv.getUint32(off + 42, true) };
        break;
      }
      off += 46 + nlen + elen + clen;
    }
    if (!entry) throw new Error('KMZ 里没有 KML');
    const st = entry.lho + 30 + dv.getUint16(entry.lho + 26, true) + dv.getUint16(entry.lho + 28, true);
    const data = u8.subarray(st, st + entry.csize);
    if (entry.method === 0) return dec.decode(data);
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('这个浏览器不支持解压 KMZ，请在奥维里导出 KML');
      const plain = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      return dec.decode(plain);
    }
    throw new Error('不支持的压缩方式');
  }

  function matchPoints(points, customers, opts) {
    opts = opts || {};
    const fromWgs = opts.fromWgs !== false, overwrite = !!opts.overwrite;
    const byCode = new Map(), byName = new Map(), named = [];
    for (const c of customers) {
      if (c.c) byCode.set(c.c, c);
      if (c.u) byCode.set(c.u, c);
      if (c.n) {
        const arr = byName.get(c.n);
        if (arr) arr.push(c); else byName.set(c.n, [c]);
        named.push(c);
      }
    }
    const updates = [], adds = [], skips = [], unmatched = [], touched = new Set();
    for (const p of (points || [])) {
      const ll = fromWgs ? wgs2gcj(p.lat, p.lng) : [p.lat, p.lng];
      const nm = (p.name || '').trim();
      const hits = [];
      const addHit = (c, how) => { if (c && !hits.some(x => x.c.id === c.id)) hits.push({ c, how }); };
      // 1) 编号优先
      const cs = (p.name + ' ' + p.desc).match(/\d{6,}/g);
      if (cs) for (let i = 0; i < cs.length; i++) { const c = byCode.get(cs[i]); if (c) { addHit(c, '编号'); break; } }
      // 2) 多人并列（如「罗元明、罗元东、罗元正」「唐先辉(有光伏)、唐盛海」）与括号备注拆解匹配
      if (!hits.length && nm) {
        const parts = nm.split(/[、，,\/;；]+/).map(s => s.trim()).filter(Boolean);
        for (const seg of parts) {
          const clean = seg.replace(/[（(][^）)]*[）)]/g, '').trim();
          const arr = byName.get(seg) || (clean && byName.get(clean));
          if (arr && arr.length === 1) { addHit(arr[0], '姓名'); continue; }
          if (clean.length >= 2) {
            let cand = null, dup = false;
            for (let i = 0; i < named.length; i++) {
              const c = named[i];
              if (clean.includes(c.n) || c.n.includes(clean)) { if (cand) { dup = true; break; } cand = c; }
            }
            if (cand && !dup) addHit(cand, '姓名近似');
          }
        }
      }
      if (hits.length) {
        for (const { c: hit, how } of hits) {
          if (touched.has(hit.id)) { skips.push({ p, why: '同一户重复点' }); continue; }
          if (hit.lat != null && !overwrite) { skips.push({ p, why: '已有位置（未覆盖）', c: hit }); continue; }
          touched.add(hit.id);
          updates.push({ id: hit.id, lat: +ll[0].toFixed(6), lng: +ll[1].toFixed(6), how, n: hit.n, pn: nm });
        }
      } else if (p.name || p.desc) {
        const f = parseDesc(p.desc);
        adds.push({ n: (p.name || '').slice(0, 60) || '未命名标注', c: f.c, u: f.u, p: f.p, h: f.h, a: f.a, v: f.v || p.folder || '', nt: f.nt,
          lat: +ll[0].toFixed(6), lng: +ll[1].toFixed(6), from: 'kml' });
      } else unmatched.push(p);
    }
    return { updates, adds, skips, unmatched };
  }

  return {
    wgs2gcj, gcj2wgs, dist, fmtDist, parseText, deriveKey, seal, unseal, newSalt,
    b64, ub64, toCsv, toKml, parseKml, parseGpx, parseAny, parseDesc, matchPoints, unzipKmz, ITER
  };
});
