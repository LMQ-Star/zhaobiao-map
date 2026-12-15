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

  /* 名单解析：有表头按列精准映射（完美适配国网导出表），无表头按内容猜列 */
  function splitRaw(ln, sep) {
    if (sep === '\t') return ln.split('\t').map(s => s.trim());
    if (sep === ',') {
      const out = []; let cur = '', q = false;
      for (let i = 0; i < ln.length; i++) {
        const ch = ln[i];
        if (ch === '"') { if (q && ln[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
        else if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; }
        else cur += ch;
      }
      out.push(cur.trim()); return out;
    }
    return ln.split(sep).map(s => s.trim());
  }
  function splitLine(ln) {
    let tk = ln.split(/\t|\||,|;|，|；/).map(s => s.trim()).filter(Boolean);
    if (tk.length < 2) tk = ln.split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
    if (tk.length < 2) tk = ln.split(/\s+/).map(s => s.trim()).filter(Boolean);
    return tk;
  }
  function matchHeaderCols(cells) {
    const map = {};
    const rules = [
      ['o', /^(催费责任人|责任人|台区经理|抄表员)$/],
      ['v', /^(台区名称|台区|所属村|村组|文件夹)$/],
      ['u', /^(用户编号|户号|客户编号)$/],
      ['n', /^(用户名称|客户名称|户名|姓名)$/],
      ['c', /^(电能表号|资产编号|表号|表计编号|电表编号)$/],
      ['p', /^(联系电话|电话|手机|手机号|联系方式)$/],
      ['h', /^(大屋|大屋\/院子|院子)$/],
      ['a', /^(用电地址|地址|装表地址)$/],
      ['nt', /^(备注|说明)$/]
    ];
    let hits = 0;
    for (let i = 0; i < cells.length; i++) {
      const h = cells[i].replace(/\s+/g, '');
      for (let r = 0; r < rules.length; r++) {
        if (rules[r][1].test(h) && map[rules[r][0]] == null) { map[rules[r][0]] = i; hits++; break; }
      }
    }
    return hits >= 2 ? map : null;
  }
  function parseText(txt) {
    const lines = String(txt || '').replace(/^\ufeff/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const rows = []; let headerSkipped = 0, colMap = null, colSep = '\t';
    for (let idx = 0; idx < lines.length; idx++) {
      const ln = lines[idx];
      if (!colMap && idx < 3) {
        const sep = ln.includes('\t') ? '\t' : (ln.includes(',') ? ',' : (ln.includes('|') ? '|' : /\s+/));
        const cells = splitRaw(ln, sep);
        const m = matchHeaderCols(cells);
        if (m) { colMap = m; colSep = sep; headerSkipped++; continue; }
        if (/(户名|资产编号|用户编号|用户名称|客户名称|电能表号|用电地址|姓名|台区名称|催费责任人)/.test(ln) && ln.length < 100) { headerSkipped++; continue; }
      }
      if (colMap) {
        const cells = splitRaw(ln, colSep);
        const g = k => (colMap[k] != null && cells[colMap[k]] != null) ? cells[colMap[k]].trim() : '';
        const row = { o: g('o'), v: g('v'), u: g('u'), n: g('n'), c: g('c'), p: g('p'), h: g('h'), a: g('a'), nt: g('nt'), raw: ln };
        if (row.n || row.c || row.u) rows.push(row);
        continue;
      }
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
      const desc = [c.o && '催费责任人: ' + c.o, c.v && '台区名称: ' + c.v, c.u && '用户编号: ' + c.u, c.c && '电能表号: ' + c.c,
        c.p && '电话: ' + c.p, c.h && '大屋: ' + c.h, c.a && '地址: ' + c.a, c.nt && '备注: ' + c.nt].filter(Boolean).join('\n');
      out.push('<Placemark><name>' + xmlEsc(c.n || '未命名') + '</name><description>' + xmlEsc(desc) +
        '</description><styleUrl>#s1</styleUrl><Point><coordinates>' + w[1].toFixed(6) + ',' + w[0].toFixed(6) + ',0</coordinates></Point></Placemark>');
    }
    out.push('</Document></kml>');
    return out.join('\n');
  }
  function toCsv(cs) {
    const lines = ['催费责任人,台区名称,用户编号,用户名称,电能表号,联系电话,大屋,地址,纬度,经度,备注'];
    for (const c of (cs || [])) {
      lines.push([c.o, c.v, c.u, c.n, c.c, c.p, c.h, c.a, c.lat == null ? '' : c.lat, c.lng == null ? '' : c.lng, c.nt]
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
    const res = { o: '', c: '', u: '', p: '', h: '', a: '', v: '', nt: '' }, rest = [];
    const normTxt = String(desc || '')
      .replace(/(?:^|[\s;；]+)(催费责任人|责任人|资产编号|表计编号|电能表编号|电能表号|表号|用户编号|户号|联系电话|手机|电话|大屋\s*\/\s*院子|大屋|院子|用电地址|地址|台区名称|台区|所属村|文件夹|备注|说明)\s*[:：]/g, '\n$1:');
    const map = [
      [/^(催费责任人|责任人)$/, 'o'],
      [/^(资产编号|表计编号|电能表编号|电能表号|表号)$/, 'c'],
      [/^(用户编号|户号)$/, 'u'],
      [/^(联系电话|手机|电话)$/, 'p'],
      [/^(大屋\s*\/\s*院子|大屋|院子)$/, 'h'],
      [/^(用电地址|地址)$/, 'a'],
      [/^(台区名称|台区|所属村|文件夹)$/, 'v'],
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

  async function unzipEntries(buf, matchFn) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf); let eocd = -1;
    for (let i = u8.length - 22; i >= 0 && i > u8.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('不是有效的压缩文件');
    const out = {};
    let off = dv.getUint32(eocd + 16, true);
    for (let k = 0, cnt = dv.getUint16(eocd + 10, true); k < cnt; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nlen));
      if (matchFn(name)) {
        const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true), lho = dv.getUint32(off + 42, true);
        const st = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        const data = u8.subarray(st, st + csize);
        if (method === 0) out[name] = dec.decode(data);
        else if (method === 8) {
          if (typeof DecompressionStream === 'undefined') throw new Error('当前环境不支持解压，请另存为 CSV 后导入');
          const plain = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
          out[name] = dec.decode(plain);
        }
      }
      off += 46 + nlen + elen + clen;
    }
    return out;
  }
  async function unzipKmz(buf) {
    const files = await unzipEntries(buf, n => /\.kml$/i.test(n));
    const k = Object.keys(files)[0];
    if (!k) throw new Error('KMZ 里没有 KML');
    return files[k];
  }
  async function parseXlsx(buf, sheetPath) {
    const files = await unzipEntries(buf, n => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/i.test(n));
    const ssKey = Object.keys(files).find(n => /sharedStrings\.xml$/i.test(n));
    // 读取所有工作表名称与对应 xml 路径
    const relMap = {};
    const relXml = files['xl/_rels/workbook.xml.rels'] || '';
    const rRe = /<Relationship\b[^>]*>/gi; let rMatch;
    while ((rMatch = rRe.exec(relXml))) {
      const id = rMatch[0].match(/\bId="([^"]+)"/i), tg = rMatch[0].match(/\bTarget="([^"]+)"/i);
      if (id && tg) relMap[id[1]] = 'xl/' + tg[1].replace(/^\/?xl\//i, '').replace(/^\//, '');
    }
    const sheets = [];
    const wbXml = files['xl/workbook.xml'] || '';
    const sRe = /<sheet\b[^>]*>/gi; let sMatch;
    while ((sMatch = sRe.exec(wbXml))) {
      const nm = sMatch[0].match(/\bname="([^"]+)"/i), rid = sMatch[0].match(/\br:id="([^"]+)"/i);
      const p = rid && relMap[rid[1]];
      if (nm && p && files[p]) sheets.push({ name: decodeXml(nm[1]), path: p });
    }
    if (!sheets.length) {
      Object.keys(files).filter(n => /worksheets\/sheet\d+\.xml$/i.test(n)).sort()
        .forEach((p, i) => sheets.push({ name: '工作表' + (i + 1), path: p }));
    }
    if (!sheets.length) throw new Error('Excel 文件里没有找到工作表（请确认是 .xlsx 格式，老版 .xls 请先另存为 .xlsx 或 .csv）');
    const shKey = (sheetPath && files[sheetPath]) ? sheetPath : sheets[0].path;
    const sst = [];
    if (ssKey) {
      const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi; let m;
      while ((m = siRe.exec(files[ssKey]))) {
        let s = '', tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi, tm;
        while ((tm = tRe.exec(m[1]))) s += tm[1];
        sst.push(decodeXml(s));
      }
    }
    const colIdx = ref => { let n = 0; for (let i = 0; i < ref.length; i++) { const c = ref.charCodeAt(i); if (c >= 65 && c <= 90) n = n * 26 + (c - 64); else break; } return n - 1; };
    const lines = [], rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi; let rm;
    while ((rm = rowRe.exec(files[shKey]))) {
      const cells = [], cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi; let cm;
      while ((cm = cRe.exec(rm[1]))) {
        const attr = cm[1], body = cm[2] || '';
        const rmRef = attr.match(/\br="([A-Z]+)\d+"/i);
        const ci = rmRef ? colIdx(rmRef[1].toUpperCase()) : cells.length;
        const tm = attr.match(/\bt="([^"]+)"/i), tp = tm ? tm[1] : '';
        let val = '';
        if (tp === 'inlineStr') {
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi; let x;
          while ((x = tRe.exec(body))) val += x[1];
          val = decodeXml(val);
        } else {
          const vm = body.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
          if (vm) val = tp === 's' ? (sst[+vm[1]] || '') : decodeXml(vm[1]);
        }
        cells[ci] = val.replace(/[\r\n\t]+/g, ' ').trim();
      }
      if (cells.some(Boolean)) lines.push(Array.from(cells, x => x || '').join('\t'));
    }
    const parsed = parseText(lines.join('\n'));
    parsed.sheets = sheets; parsed.sheetPath = shKey;
    return parsed;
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
        adds.push({ n: (p.name || '').slice(0, 60) || '未命名标注', o: f.o, c: f.c, u: f.u, p: f.p, h: f.h, a: f.a, v: f.v || p.folder || '', nt: f.nt,
          lat: +ll[0].toFixed(6), lng: +ll[1].toFixed(6), from: 'kml' });
      } else unmatched.push(p);
    }
    return { updates, adds, skips, unmatched };
  }

  return {
    wgs2gcj, gcj2wgs, dist, fmtDist, parseText, parseXlsx, deriveKey, seal, unseal, newSalt,
    b64, ub64, toCsv, toKml, parseKml, parseGpx, parseAny, parseDesc, matchPoints, unzipKmz, ITER
  };
});
