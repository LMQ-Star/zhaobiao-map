/* 找表地图 — 零依赖 Canvas+瓦片地图 / 2500 户极速检索 / AES-GCM 加密 */
(function () {
  'use strict';
  const C = window.MMCore, VK = 'metmap.v2', PK = 'metmap.plain', PI = Math.PI, LIST_CAP = 150;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const open = id => $(id).classList.add('on'), close = id => $(id).classList.remove('on');
  const val = id => ($(id) ? $(id).value.trim() : '');

  const S = { cs: [], tile: 'tdt', tileSet: false, sel: null, q: '', me: null, bind: null, key: null, salt: null, filter: 'all', village: '', hidePins: false, autoNext: true, locked: true, setupMode: false, popId: null, tab: 'map', batch: false, picked: new Set(), openBoxes: new Set(), demoMode: false };
  let idMap = new Map(), houses = [], doneCnt = 0, demoCnt = 0, jobCnt = 0, M = null, DB = null, watchId = null, realSnap = null;
  let fbTimer = 0, pTimer = 0, fails = 0, lockUntil = 0, editId = null, editDraft = null, logId = null, logFinishMode = false, jobEditId = null, parsed = null, parsedAll = null, xlsxBuf = null, kmlPts = null, kmlRes = null, undoSnap = null, phUrls = [], tileUrls = [];
  const DEF_TDT = '68dcb13a157b4056724672180b8b21ea';
  const DEF_JTAGS = ['跳闸合不上', '家里停电', '表箱故障', '电压偏低', '换表/装表', '进户线隐患'];
  const DEF_LTAGS = ['换63A空开', '紧固表尾线', '更换电能表', '处理进户线', '已恢复供电'];
  let TDT_TK = DEF_TDT; try { TDT_TK = localStorage.getItem('metmap.tdt') || DEF_TDT; } catch (e) {}
  let USE_WM = true; try { USE_WM = localStorage.getItem('metmap.wm') !== '0'; } catch (e) {}
  const loadTags = (k, def) => { try { const a = JSON.parse(localStorage.getItem(k) || 'null'); return Array.isArray(a) ? a : def.slice(); } catch (e) { return def.slice(); } };
  const saveTags = (k, arr) => { try { localStorage.setItem(k, JSON.stringify(arr)); } catch (e) {} };
  const telOf = c => {
    const raw = (c && c.p || '').replace(/[^\d\-]/g, '');
    if (raw.replace(/\D/g, '').length >= 7) return raw;
    const m = ((c && c.a) + ' ' + (c && c.nt)).match(/1[3-9]\d{9}/);
    return m ? m[0] : '';
  };
  function renderTags(boxId, storeKey, defArr, inpId) {
    const box = $(boxId); if (!box) return;
    const arr = loadTags(storeKey, defArr);
    box.innerHTML = arr.map((t, i) => '<span class="qtag-wrap"><button type="button" class="qtag" data-v="' + esc(t) + '">' + esc(t) + '</button><button type="button" class="qtag-x" data-del="' + i + '" aria-label="删除">×</button></span>').join('') +
      '<button type="button" class="qtag-add" data-add="1">＋ 加标签</button>';
    box.onclick = e => {
      const del = e.target.closest && e.target.closest('[data-del]');
      if (del) {
        const idx = +del.getAttribute('data-del');
        if (!confirm('确定删除常用标签「' + arr[idx] + '」吗？')) return;
        arr.splice(idx, 1); saveTags(storeKey, arr); return renderTags(boxId, storeKey, defArr, inpId);
      }
      if (e.target.closest && e.target.closest('[data-add]')) {
        const nv = prompt('输入新的常用标签（如：农排抽水、换漏保、树障清理）：');
        if (nv && nv.trim()) { const s = nv.trim().slice(0, 18); if (!arr.includes(s)) { arr.push(s); saveTags(storeKey, arr); } renderTags(boxId, storeKey, defArr, inpId); }
        return;
      }
      const tag = e.target.closest && e.target.closest('.qtag');
      if (tag) {
        const inp = $(inpId); if (!inp) return;
        const v = tag.getAttribute('data-v');
        inp.value = inp.value ? (inp.value.replace(/[，, ]+$/, '') + '，' + v) : v;
        inp.focus();
      }
    };
  }

  function toast(msg, ms) {
    const el = $('fb'); if (!el) return;
    el.textContent = msg; el.classList.add('on');
    clearTimeout(fbTimer); fbTimer = setTimeout(() => el.classList.remove('on'), ms || 2400);
  }

  /* ================= 数据模型 & O(1) 索引 ================= */
  const uid = () => 'u' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  const lng2x = lng => (lng + 180) / 360;
  const lat2y = lat => { const s = Math.sin(lat * PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * PI); };
  const x2lng = x => x * 360 - 180;
  const y2lat = y => Math.atan(Math.sinh(PI * (1 - 2 * y))) * 180 / PI;
  /* 数据统一存 GCJ-02（兼容旧存档与高德路线导航），天地图底图是 CGCS2000/WGS-84，显示与拾取自动互转消除 500m 偏移 */
  const gcj2disp = (lat, lng) => { const w = C.gcj2wgs(lat, lng); return [lng2x(w[1]), lat2y(w[0])]; };
  const norm = c => ({
    id: c.id || uid(), o: c.o || '', c: c.c || '', n: c.n || '', u: c.u || '', p: c.p || '', h: c.h || '', box: c.box || '', a: c.a || '', nt: c.nt || '', v: c.v || '',
    d: c.d ? 1 : 0, td: c.td ? 1 : 0, tdm: c.tdm || '', tdt: c.tdt || '', photos: c.photos || 0,
    log: Array.isArray(c.log) ? c.log : [],
    lat: (typeof c.lat === 'number' && isFinite(c.lat)) ? c.lat : null,
    lng: (typeof c.lng === 'number' && isFinite(c.lng)) ? c.lng : null
  });
  const byId = id => idMap.get(id) || null;
  const cleanCs = () => S.cs.map(({ id, o, c, n, u, p, h, box, a, nt, v, d, td, tdm, tdt, photos, log, lat, lng }) => ({ id, o: o || '', c, n, u, p, h, box: box || '', a, nt, v: v || '', d, td: td || 0, tdm: tdm || '', tdt: tdt || '', photos: photos || 0, log: log || [], lat, lng }));
  function villageOf(c) {
    if (c.v) return c.v;
    const m = (c.a || '').match(/([\u4e00-\u9fa5]{1,5}(?:村|社区|居委会))/);
    if (m) return m[1];
    if (c.h) return c.h;
    return '未分组';
  }
  function kindOf(c) {
    const t = (c.n || '') + ' ' + (c.nt || '') + ' ' + (c.a || '');
    return {
      dev: /(变压器|公变|专变|拉线|电杆|台区|变$|动力|铁塔|移动|联通|电信)/.test(c.n || ''),
      ev: /充电桩/.test(t),
      pv: /光伏/.test(t),
      warn: /(狗|犬|梯|危险|独居|高血压|注意|小心|防|恶)/.test(t)
    };
  }

  function rebuildIndex() {
    idMap.clear(); doneCnt = 0; demoCnt = 0; jobCnt = 0;
    const g = new Map(), vMap = new Map();
    for (let i = 0; i < S.cs.length; i++) {
      const c = S.cs[i];
      idMap.set(c.id, c);
      c._k = kindOf(c);
      c._v = villageOf(c);
      c._rep = (c.log || []).length;
      vMap.set(c._v, (vMap.get(c._v) || 0) + 1);
      c._s = (c.n + c.c + c.u + c.p + c.h + (c.box || '') + c.a + c.nt + c._v + (c.o || '') + (c.log || []).map(x => x.m).join('')).toLowerCase().replace(/\s/g, '');
      if (c.lat != null && c.lng != null) {
        [c._mx, c._my] = gcj2disp(c.lat, c.lng); doneCnt++;
        if (c.h) { let a = g.get(c.h); if (!a) g.set(c.h, a = []); a.push(c); }
      } else c._mx = c._my = null;
      c._d = (S.me && c.lat != null) ? C.dist(S.me, c) : Infinity;
      if (c.d) demoCnt++;
      if (c.td) jobCnt++;
    }
    const cj = $('chipJob'); if (cj) cj.textContent = jobCnt ? ('待办(' + jobCnt + ')') : '待办';
    const jb = $('tabJobBadge'); if (jb) { jb.textContent = jobCnt > 99 ? '99+' : String(jobCnt); jb.classList.toggle('on', jobCnt > 0); }
    const sv = $('selVillage');
    if (sv) {
      const vs = [...vMap.entries()].sort((a, b) => b[1] - a[1]);
      if (S.village && !vMap.has(S.village)) S.village = '';
      sv.innerHTML = '<option value="">全部台区(' + S.cs.length + ')</option>' +
        vs.map(([k, n]) => '<option value="' + esc(k) + '"' + (S.village === k ? ' selected' : '') + '>' + esc(k) + '(' + n + ')</option>').join('');
    }
    const vb = $('vbar');
    if (vb) {
      if (S.village) {
        vb.innerHTML = '<span>当前只看：<b>' + esc(S.village) + '</b>（' + (vMap.get(S.village) || 0) + ' 户）</span><button id="vbarClr">看全部村</button>';
        vb.classList.add('on');
        $('vbarClr').onclick = () => { S.village = ''; if ($('selVillage')) $('selVillage').value = ''; rebuildIndex(); renderList(); M && M.draw(); };
      } else vb.classList.remove('on');
    }
    houses = [];
    g.forEach((arr, h) => {
      if (arr.length < 2) return;
      let lat = 0, lng = 0, r = 0;
      for (const c of arr) { lat += c.lat; lng += c.lng; }
      lat /= arr.length; lng /= arr.length;
      for (const c of arr) r = Math.max(r, C.dist({ lat, lng }, c) || 0);
      const [mx, my] = gcj2disp(lat, lng);
      houses.push({ h, n: arr.length, mx, my, r: Math.max(r + 28, 42) });
    });
    if (S.me) S.cs.sort((a, b) => a._d !== b._d ? a._d - b._d : (a.n || '').localeCompare(b.n || '', 'zh'));
  }
  function updateDistances() {
    for (let i = 0; i < S.cs.length; i++) { const c = S.cs[i]; c._d = (S.me && c.lat != null) ? C.dist(S.me, c) : Infinity; }
    if (S.me) S.cs.sort((a, b) => a._d !== b._d ? a._d - b._d : (a.n || '').localeCompare(b.n || '', 'zh'));
  }
  function demoData() {
    const B = [26.6570, 112.4730];
    return [
      ['4304210002345671', '张春生', '1002345678', '138****0001', '富贵塘', '硫市镇富贵塘组', .00021, .00032],
      ['4304210002345682', '刘桂英', '1002345679', '138****0002', '富贵塘', '硫市镇富贵塘组', .00028, .00041],
      ['4304210002345693', '王德贵', '1002345680', '138****0003', '富贵塘', '硫市镇富贵塘组', .00015, .00048],
      ['4304210002345704', '李梅秀', '1002345681', '138****0004', '下堰里', '硫市镇下堰里组', .00112, .00155],
      ['4304210002345715', '周志刚', '1002345682', '138****0005', '下堰里', '硫市镇下堰里组', .00120, .00163],
      ['4304210002345726', '陈小平', '1002345683', '', '东冲', '硫市镇东冲组', null, null],
      ['4304210002345737', '阳玉兰', '1002345684', '', '东冲', '硫市镇东冲组', null, null],
      ['4304210002345748', '罗厚德', '1002345685', '138****0008', '南冲', '硫市镇南冲组', -.00138, -.00109],
      ['4304210002345759', '谭秋香', '1002345686', '', '南冲', '硫市镇南冲组', null, null],
      ['4304210002345760', '谢长庚', '1002345687', '', '曲南坳', '硫市镇曲南坳组', null, null],
      ['4304210002345771', '唐美华', '1002345688', '', '古山', '硫市镇古山村部旁', -.00205, .00172],
      ['4304210002345782', '贺立军', '1002345689', '', '古山', '硫市镇古山村', null, null]
    ].map(r => norm({ c: r[0], n: r[1], u: r[2], p: r[3], h: r[4], a: r[5], d: 1, lat: r[6] == null ? null : +(B[0] + r[6]).toFixed(6), lng: r[7] == null ? null : +(B[1] + r[7]).toFixed(6) }));
  }

  /* ================= 加密 / 免密存储 ================= */
  const hasVault = () => { try { return !!localStorage.getItem(VK); } catch (e) { return false; } };
  const readVault = () => { try { return JSON.parse(localStorage.getItem(VK) || 'null'); } catch (e) { return null; } };
  const readPlain = () => { try { return JSON.parse(localStorage.getItem(PK) || 'null'); } catch (e) { return null; } };
  const snapData = () => ({ cs: cleanCs(), tile: S.tile, tileSet: S.tileSet, filter: S.filter, autoNext: S.autoNext });
  function makeDemoSuite() {
    const groups = [
      ['硫市居委会', '富民路片区', 26.7068, 112.4632],
      ['东冲村', '东冲屋场', 26.7095, 112.4675],
      ['富贵塘村', '富贵塘组', 26.7042, 112.4601],
      ['古山村', '古山屋场', 26.7118, 112.4610]
    ];
    const names = ['张建国', '刘美华', '王云江', '李桂英', '周长庚', '陈锦清', '罗德贵', '唐立军', '谢先良', '贺玉兰', '龙志刚(有光伏)', '阳春生'];
    const out = [];
    groups.forEach(([v, h, la0, ln0], gi) => {
      out.push(norm({ n: v.replace(/村|居委会/, '') + '公变', v, h, a: '硫市镇' + v + h + '台区', lat: +(la0 + 0.0002).toFixed(6), lng: +(ln0 + 0.0002).toFixed(6), nt: '200kVA公变，检修先断跌落保险', d: 1 }));
      for (let i = 0; i < 11; i++) {
        const idx = gi * 11 + i, ang = i * 1.15, rad = 0.0004 + (i % 4) * 0.00035;
        const noLoc = i === 10;
        const c = norm({
          c: '4304210000' + String(1001 + idx).padStart(6, '0'),
          u: '100234' + String(1001 + idx),
          n: names[(idx) % names.length] + (gi && i === 0 ? (gi + 1) : ''),
          p: i % 3 === 2 ? '' : ('1387340' + String(1001 + idx)),
          v, h, a: '硫市镇' + v + h + (i + 1) + '号', d: 1,
          lat: noLoc ? null : +(la0 + Math.sin(ang) * rad).toFixed(6),
          lng: noLoc ? null : +(ln0 + Math.cos(ang) * rad).toFixed(6)
        });
        if (idx === 0) { c.td = 1; c.tdm = '总开关合不上，家里跳闸'; c.tdt = '今天 08:20'; }
        if (idx === 12) { c.td = 1; c.tdm = '电表黑屏，排查进户线'; c.tdt = '今天 09:10'; }
        if (idx === 1) c.log = [{ id: 'dl1', t: '12-10 14:20', m: '紧固表尾线', ph: 0 }, { id: 'dl2', t: '11-22 09:15', m: '更换63A空开', ph: 0 }, { id: 'dl3', t: '10-08 16:40', m: '表箱进水处理', ph: 0 }];
        if (idx === 10) c.nt = '屋顶光伏，作业前注意防反送电';
        if (idx === 3) c.nt = '院里有恶犬，进门先喊人';
        out.push(c);
      }
    });
    return out;
  }
  function toggleDemoMode(on) {
    if (!!on === S.demoMode) return;
    closePop(); closeBind(); setBatch(false);
    if (on) {
      realSnap = { cs: cleanCs(), sel: S.sel, village: S.village, filter: S.filter };
      S.demoMode = true; S.cs = makeDemoSuite(); S.sel = null; S.village = ''; S.filter = 'all';
      $('dmbar') && $('dmbar').classList.add('on');
      rebuildIndex(); syncChips(); renderList(); renderMore();
      const lls = S.cs.filter(c => c.lat != null).map(c => [c.lat, c.lng]);
      if (M && lls.length) M.fitBounds(lls);
      switchTab('map');
      toast('已进入「演示模式」（48户模拟数据），随便操作不会影响真实数据', 3200);
    } else {
      S.demoMode = false;
      $('dmbar') && $('dmbar').classList.remove('on');
      if (realSnap) {
        S.cs = realSnap.cs.map(norm); S.sel = realSnap.sel; S.village = realSnap.village; S.filter = realSnap.filter;
        realSnap = null;
      }
      rebuildIndex(); syncChips(); renderList(); renderMore(); M && M.draw();
      toast('已退出演示模式，恢复你的真实数据', 2600);
    }
  }
  function persistNow() {
    if (S.demoMode) return Promise.resolve();
    if (S.key) {
      return C.seal(S.key, snapData()).then(box => {
        localStorage.setItem(VK, JSON.stringify({ v: 2, salt: S.salt, box }));
        localStorage.removeItem(PK);
      });
    }
    try { localStorage.setItem(PK, JSON.stringify({ v: 2, data: snapData() })); localStorage.removeItem(VK); } catch (e) { return Promise.reject(e); }
    return Promise.resolve();
  }
  function persist() { clearTimeout(pTimer); pTimer = setTimeout(() => persistNow().catch(() => toast('保存失败：手机空间不足？', 4000)), 300); }
  const lockMsg = t => { $('lockMsg').textContent = t || ''; };
  function applyLoaded(data) {
    let fixed = false;
    S.cs = (data && Array.isArray(data.cs) ? data.cs : demoData()).map(raw => {
      const c = norm(raw);
      // 自动清洗旧版导入时堆在地址栏里的结构化字段，不覆盖已手填的栏位
      if (!c.c && !c.p && /(资产编号|用户编号|电话|大屋)\s*[:：]/.test(c.a)) {
        const f = C.parseDesc(c.a);
        if (f.c || f.u || f.p || f.h) {
          c.c = f.c || c.c; c.u = f.u || c.u; c.p = f.p || c.p; c.h = f.h || c.h; c.v = f.v || c.v;
          c.a = f.a || c.a; c.nt = c.nt || f.nt; fixed = true;
        }
      }
      return c;
    });
    if (data && data.tileSet && data.tile) S.tile = data.tile;
    if (data && typeof data.tileSet === 'boolean') S.tileSet = data.tileSet;
    if (data && data.filter) S.filter = data.filter;
    if (data && typeof data.autoNext === 'boolean') S.autoNext = data.autoNext;
    rebuildIndex();
    if (fixed) persist();
  }

  async function setup(pin, pin2) {
    if (!/^\d{6,16}$/.test(pin)) return lockMsg('请用 6~16 位数字做密码');
    if (pin !== pin2) return lockMsg('两次输入不一样');
    lockMsg(''); $('lockBtn').disabled = true;
    try {
      S.salt = C.newSalt(); S.key = await C.deriveKey(pin, S.salt); S.cs = demoData();
      rebuildIndex(); await persistNow(); enterApp();
    } catch (e) { lockMsg('这个浏览器不支持加密，换 Chrome / 系统浏览器打开'); $('lockBtn').disabled = false; }
  }
  async function unlock(pin) {
    if (Date.now() < lockUntil) return lockMsg('错太多次，等 ' + Math.ceil((lockUntil - Date.now()) / 1000) + ' 秒再试');
    const v = readVault(); if (!v || !v.salt || !v.box) return lockMsg('数据不见了，可能被浏览器清理过');
    $('lockBtn').disabled = true; lockMsg('正在解密…');
    try {
      const key = await C.deriveKey(pin, v.salt), data = await C.unseal(key, v.box);
      fails = 0; S.key = key; S.salt = v.salt; applyLoaded(data); lockMsg(''); enterApp();
    } catch (e) {
      fails++; $('lockBtn').disabled = false;
      if (fails >= 3) { lockUntil = Date.now() + Math.min(300000, 30000 * Math.pow(2, fails - 3)); lockMsg('密码不对。连错 3 次，先等一下'); }
      else lockMsg('密码不对（还能试 ' + (3 - fails) + ' 次）');
      $('pin').value = ''; $('pin').focus();
    }
  }
  async function lockNow() {
    if (!S.key) return;
    clearTimeout(pTimer); try { await persistNow(); } catch (e) {}
    Object.assign(S, { key: null, cs: [], sel: null, me: null, bind: null, locked: true, setupMode: false });
    rebuildIndex(); closeBind(); closePop(); if (M) M.draw();
    $('app').classList.add('hidden'); $('lock').style.display = 'flex';
    $('pin').value = $('pin2').value = ''; $('pin2').style.display = 'none';
    $('lockTitle').textContent = '找表地图'; $('lockSub').textContent = '输入密码打开';
    $('lockBtn').textContent = '打开'; $('lockBtn').disabled = false; lockMsg('');
  }

  /* ================= 零依赖极速原生地图引擎（Canvas + Tile） ================= */
  function tileDefs() {
    const tk = encodeURIComponent(TDT_TK || DEF_TDT), base = 'https://t{s}.tianditu.gov.cn/';
    const u = l => [base + l + '_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=' + l + '&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=' + tk, '01234567'];
    return { tdt: [u('img'), u('cia')], vec: [u('vec'), u('cva')] };
  }

  function initMap() {
    if (M) return;
    const el = $('map'), tileWrap = document.createElement('div'), cv = document.createElement('canvas');
    tileWrap.className = 'tile-layer'; el.append(tileWrap, cv);
    const ctx = cv.getContext('2d'), tileCache = new Map();
    let cx = lng2x(112.45784), cy = lat2y(26.7100), z = 16, W = 390, H = 780, dpr = 1, sources = [], raf = 0, animId = 0, busy = false;

    const wsFn = () => 256 * Math.pow(2, z);
    const toScr = (mx, my) => { const ws = wsFn(); return [W / 2 + (mx - cx) * ws, H / 2 + (my - cy) * ws]; };
    const toLL = (sx, sy) => {
      const ws = wsFn(), wLat = y2lat(Math.max(0.001, Math.min(0.999, cy + (sy - H / 2) / ws))), wLng = x2lng(cx + (sx - W / 2) / ws);
      const g = C.wgs2gcj(wLat, wLng); return { lat: g[0], lng: g[1] };
    };
    const mpp = () => 156543.03392 * Math.cos(y2lat(cy) * PI / 180) / Math.pow(2, z);
    function resize() {
      W = el.clientWidth || window.innerWidth || 390; H = el.clientHeight || window.innerHeight || 780;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); sched();
    }
    let tileSeq = 0;
    function placeTile(t, zIdx) {
      const n = 1 << t.z, sc = Math.pow(2, z - t.z), ts = 256 * sc, wx = cx * n * ts, wy = cy * n * ts;
      const left = W / 2 + t.tx * ts - wx, top = H / 2 + t.ty * ts - wy;
      if (left + ts < -32 || left > W + 32 || top + ts < -32 || top > H + 32) { t.img.style.display = 'none'; return false; }
      t.img.style.display = '';
      t.img.style.zIndex = zIdx;
      t.img.style.opacity = t.ready ? '1' : '0';
      t.img.style.transform = 'translate3d(' + left.toFixed(1) + 'px,' + top.toFixed(1) + 'px,0) scale(' + (sc + 0.004).toFixed(4) + ')';
      t.used = ++tileSeq;
      return true;
    }
    function drawTiles() {
      const iz = Math.max(3, Math.min(18, Math.round(z))), n = 1 << iz, ts = 256 * Math.pow(2, z - iz);
      const wx = cx * n * ts, wy = cy * n * ts, active = new Set();
      // 只加载顶部栏以下、底部列表以上真正可见的区域，砍掉 60%+ 无效瓦片请求
      const visTop = 64, visBot = Math.max(200, H - 56);
      const x0 = Math.floor((wx - W / 2) / ts), x1 = Math.floor((wx + W / 2) / ts);
      const y0 = Math.max(0, Math.floor((wy - H / 2 + visTop) / ts)), y1 = Math.min(n - 1, Math.floor((wy - H / 2 + visBot) / ts));
      let baseReady = true;
      const toLoad = [];
      const midX = (x0 + x1) / 2, midY = (y0 + y1) / 2;
      for (let li = 0; li < sources.length; li++) {
        for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
          const wxT = ((tx % n) + n) % n, key = li + '/' + iz + '/' + wxT + '/' + ty;
          active.add(key);
          const t = tileCache.get(key);
          if (t) {
            t.tx = tx; t.ty = ty;
            if (li === 0 && !t.ready) baseReady = false;
            placeTile(t, 10 + li);
          } else {
            if (li === 0) baseReady = false;
            if (!busy) toLoad.push({ li, tx, ty, wxT, key, d: (tx - midX) * (tx - midX) + (ty - midY) * (ty - midY) });
          }
        }
      }
      // 抢占式取消旧层级还没下完的过时请求，立刻释放 HTTP 并发连接给当前视野
      for (const [k, t] of tileCache) {
        if (active.has(k)) continue;
        if (!t.ready && !busy) { t.img.onload = null; t.img.src = ''; t.img.remove(); tileCache.delete(k); continue; }
        if (!baseReady && t.ready && t.li === 0 && Math.abs(t.z - iz) <= 3) placeTile(t, 1 + (3 - Math.abs(t.z - iz)));
        else t.img.style.display = 'none';
      }
      // 从屏幕中心向外优先发起加载，眼睛盯着的地方最先变清晰
      if (toLoad.length) {
        toLoad.sort((a, b) => a.li !== b.li ? a.li - b.li : a.d - b.d);
        for (const item of toLoad) {
          const [tpl, subs] = sources[item.li], img = document.createElement('img');
          img.decoding = 'async'; img.style.opacity = '0';
          const t = { img, li: item.li, z: iz, tx: item.tx, ty: item.ty, ready: false, used: 0 };
          img.onload = () => { t.ready = true; sched(); };
          const netUrl = tpl.replace('{s}', subs[(item.wxT + item.ty) % subs.length]).replace('{z}', iz).replace('{x}', item.wxT).replace('{y}', item.ty);
          const offKey = S.tile + '/' + item.li + '/' + iz + '/' + item.wxT + '/' + item.ty;
          tileCache.set(item.key, t); tileWrap.appendChild(img);
          placeTile(t, 10 + item.li);
          // 优先读取本地离线瓦片缓存，无网山沟照样秒出图
          tileGet(offKey).then(blob => {
            if (!tileCache.has(item.key)) return;
            if (blob) { const bu = URL.createObjectURL(blob); tileUrls.push(bu); img.src = bu; }
            else img.src = netUrl;
          }).catch(() => { if (tileCache.has(item.key)) img.src = netUrl; });
        }
      }
      if (tileCache.size > 180) {
        const drop = [...tileCache.entries()].filter(([k]) => !active.has(k)).sort((a, b) => a[1].used - b[1].used);
        for (let i = 0; i < drop.length && tileCache.size > 140; i++) { drop[i][1].img.remove(); tileCache.delete(drop[i][0]); }
      }
    }
    function draw() {
      raf = 0; drawTiles(); if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      const ws = wsFn(), hw = W / 2, hh = H / 2, mp = mpp(), zoomed = z >= 15;
      if (!S.hidePins) for (let i = 0; i < houses.length; i++) {
        const h = houses[i];
        if (S.village && h.h !== S.village) continue;
        const sx = hw + (h.mx - cx) * ws, sy = hh + (h.my - cy) * ws, pr = h.r / mp;
        if (sx + pr < -40 || sx - pr > W + 40 || sy + pr < -40 || sy - pr > H + 40) continue;
        ctx.save(); ctx.beginPath(); ctx.arc(sx, sy, pr, 0, PI * 2);
        ctx.fillStyle = 'rgba(13,110,253,.05)'; ctx.fill(); ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(13,110,253,.45)'; ctx.lineWidth = 1; ctx.stroke(); ctx.restore();
        if (zoomed) {
          const txt = h.h + ' · ' + h.n + '户'; ctx.font = '11px sans-serif';
          const tw = ctx.measureText(txt).width + 10, lx = sx - tw / 2, ly = sy - pr - 20;
          ctx.fillStyle = 'rgba(255,255,255,.86)'; ctx.strokeStyle = '#d7dbe0'; ctx.lineWidth = 1;
          ctx.fillRect(lx, ly, tw, 17); ctx.strokeRect(lx, ly, tw, 17);
          ctx.fillStyle = '#374151'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, sx, ly + 8.5);
        }
      }
      /* 图标按缩放级数自适应缩小，远看精巧不挡图，近看好点按；小眼睛关闭时只留当前选中户 */
      let selC = null;
      const pinR = z < 15 ? 3.2 : 4.5, pinW = z < 15 ? 1.2 : 1.6;
      const specials = [], labels = [], showNames = !S.hidePins && z >= 16.5;
      if (!S.hidePins) {
        ctx.fillStyle = '#0d6efd'; ctx.strokeStyle = '#fff'; ctx.lineWidth = pinW;
        ctx.beginPath();
        for (let i = 0; i < S.cs.length; i++) {
          const c = S.cs[i]; if (c._mx == null) continue;
          if (c.id === S.sel) { selC = c; continue; }
          if (S.village && c._v !== S.village) continue;
          const sx = hw + (c._mx - cx) * ws, sy = hh + (c._my - cy) * ws;
          if (sx < -14 || sx > W + 14 || sy < -14 || sy > H + 14) continue;
          const k = c._k || {};
          if (c.td || k.dev || k.pv || (c._rep >= 3)) { specials.push([c, sx, sy, k]); continue; }
          ctx.moveTo(sx + pinR, sy); ctx.arc(sx, sy, pinR, 0, PI * 2);
          if (showNames && c.n) labels.push([c.n, sx, sy, 0]);
        }
        ctx.fill(); ctx.stroke();
      } else if (S.sel) selC = byId(S.sel);
      /* 特殊点位醒目标色：高频故障(修>=3次)红圈预警 / 待办橙点 / 变压器紫方块 / 光伏黄点 */
      for (let i = 0; i < specials.length; i++) {
        const [c, sx, sy, k] = specials[i];
        if (c._rep >= 3) {
          ctx.beginPath(); ctx.arc(sx, sy, pinR + 4, 0, PI * 2);
          ctx.strokeStyle = 'rgba(220,38,38,.85)'; ctx.lineWidth = 2; ctx.stroke();
        }
        ctx.beginPath();
        if (k.dev) {
          const s = pinR + 1;
          ctx.fillStyle = '#9333ea'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
          ctx.fillRect(sx - s, sy - s, s * 2, s * 2); ctx.strokeRect(sx - s, sy - s, s * 2, s * 2);
        } else if (c.td) {
          ctx.arc(sx, sy, pinR + 1.8, 0, PI * 2); ctx.fillStyle = '#f97316'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
        } else if (k.pv) {
          ctx.arc(sx, sy, pinR + 1, 0, PI * 2); ctx.fillStyle = '#facc15'; ctx.fill(); ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 1.6; ctx.stroke();
        } else {
          ctx.arc(sx, sy, pinR + 1, 0, PI * 2); ctx.fillStyle = '#dc2626'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.stroke();
        }
        if (showNames && c.n) labels.push([c.n, sx, sy, (c.td || c._rep >= 3) ? 2 : 1]);
      }
      /* 放大到 16.5 级以上自动在点旁显示户名（防碰撞抽稀，待办/特殊户优先） */
      if (showNames && labels.length) {
        labels.sort((a, b) => b[3] - a[3]);
        const placed = [];
        ctx.font = '600 11px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        for (let i = 0; i < labels.length && placed.length < 40; i++) {
          const [nm, sx, sy, pri] = labels[i], txt = nm.length > 6 ? nm.slice(0, 6) : nm;
          const tw = ctx.measureText(txt).width + 6, x1 = sx + 9, y1 = sy - 8, x2 = x1 + tw, y2 = y1 + 16;
          let clash = false;
          for (let j = 0; j < placed.length; j++) { const b = placed[j]; if (x1 < b[2] && x2 > b[0] && y1 < b[3] && y2 > b[1]) { clash = true; break; } }
          if (clash) continue;
          placed.push([x1, y1, x2, y2]);
          ctx.fillStyle = pri === 2 ? 'rgba(249,115,22,.92)' : 'rgba(255,255,255,.88)';
          ctx.fillRect(x1, y1, tw, 16);
          ctx.fillStyle = pri === 2 ? '#fff' : '#111827';
          ctx.fillText(txt, x1 + 3, sy);
        }
      }
      if (selC && selC._mx != null) {
        const sx = hw + (selC._mx - cx) * ws, sy = hh + (selC._my - cy) * ws;
        ctx.beginPath(); ctx.arc(sx, sy, 8, 0, PI * 2); ctx.fillStyle = '#dc2626'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
        const txt = selC.n || '用户'; ctx.font = '600 11.5px sans-serif';
        const tw = ctx.measureText(txt).width + 12;
        ctx.fillStyle = '#dc2626'; ctx.fillRect(sx - tw / 2, sy - 30, tw, 19);
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, sx, sy - 20.5);
      }
      if (S.me) {
        const [mx, my] = gcj2disp(S.me.lat, S.me.lng), [sx, sy] = toScr(mx, my), pr = Math.max(S.me.acc || 20, 8) / mp;
        ctx.beginPath(); ctx.arc(sx, sy, pr, 0, PI * 2); ctx.fillStyle = 'rgba(13,110,253,.12)'; ctx.fill(); ctx.strokeStyle = 'rgba(13,110,253,.45)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, 7, 0, PI * 2); ctx.fillStyle = '#0d6efd'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      }
      if (S.popId) posPop();
    }
    const sched = () => { if (!raf) raf = (window.requestAnimationFrame || (f => setTimeout(f, 16)))(draw); };
    function setView(lat, lng, nz) { cancelAnimationFrame(animId); if (isFinite(lat) && isFinite(lng)) [cx, cy] = gcj2disp(lat, lng); if (nz != null && isFinite(nz)) z = Math.max(3, Math.min(18, nz)); sched(); }
    function flyTo(lat, lng, nz, ms) {
      if (!isFinite(lat) || !isFinite(lng)) return;
      const sx = cx, sy = cy, sz = z, [ex, ey] = gcj2disp(lat, lng), ez = Math.max(3, Math.min(18, nz == null ? z : nz)), t0 = performance.now(), dur = ms || 350;
      cancelAnimationFrame(animId); busy = true;
      const step = now => {
        const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
        cx = sx + (ex - sx) * e; cy = sy + (ey - sy) * e; z = sz + (ez - sz) * e;
        if (p < 1) { draw(); animId = requestAnimationFrame(step); } else { busy = false; draw(); }
      };
      animId = requestAnimationFrame(step);
    }
    function fitBounds(pts) {
      if (!pts.length) return;
      let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
      for (const [la, ln] of pts) { const [x, y] = gcj2disp(la, ln); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
      z = Math.max(3, Math.min(18, Math.log2(Math.min((W - 60) / (256 * Math.max(x1 - x0, 1e-6)), (H * 0.5) / (256 * Math.max(y1 - y0, 1e-6))))));
      sched();
    }
    function zoomAt(sx, sy, nz) {
      nz = Math.max(3, Math.min(19, nz));
      const ws0 = wsFn(), ax = cx + (sx - W / 2) / ws0, ay = cy + (sy - H / 2) / ws0;
      z = nz; const ws1 = wsFn(); cx = ax - (sx - W / 2) / ws1; cy = ay - (sy - H / 2) / ws1; sched();
    }
    function hitTest(sx, sy) {
      const ws = wsFn(), hw = W / 2, hh = H / 2; let best = null, bd = 400;
      for (let i = 0; i < S.cs.length; i++) {
        const c = S.cs[i]; if (c._mx == null) continue;
        const dx = hw + (c._mx - cx) * ws - sx, dy = hh + (c._my - cy) * ws - sy, d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = c; }
      }
      return best;
    }

    const ptrs = new Map(); let drag = null, pinch = null, lpT = 0, lastTap = 0;
    const clearLP = () => { clearTimeout(lpT); lpT = 0; };
    const getPos = e => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    el.addEventListener('pointerdown', e => {
      if (e.button && e.button !== 0) return;
      el.setPointerCapture && el.setPointerCapture(e.pointerId);
      const p = getPos(e); ptrs.set(e.pointerId, p); cancelAnimationFrame(animId);
      if (ptrs.size === 1) {
        drag = { sx: p.x, sy: p.y, lx: p.x, ly: p.y, vx: 0, vy: 0, t: performance.now(), moved: false };
        lpT = setTimeout(() => { lpT = 0; if (drag && !drag.moved) { drag.moved = true; onLongPress(toLL(p.x, p.y)); } }, 500);
      } else if (ptrs.size === 2) {
        clearLP(); drag = null; const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(b.x - a.x, b.y - a.y) || 1, z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      }
    });
    el.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return;
      const p = getPos(e); ptrs.set(e.pointerId, p);
      if (ptrs.size === 2 && pinch) {
        busy = true;
        const [a, b] = [...ptrs.values()], d = Math.hypot(b.x - a.x, b.y - a.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ws = wsFn();
        cx -= (mx - pinch.mx) / ws; cy -= (my - pinch.my) / ws; pinch.mx = mx; pinch.my = my;
        zoomAt(mx, my, pinch.z + Math.log2(d / pinch.d));
      } else if (drag) {
        const dx = p.x - drag.lx, dy = p.y - drag.ly, now = performance.now(), dt = Math.max(8, now - drag.t);
        if (Math.hypot(p.x - drag.sx, p.y - drag.sy) > 6) { drag.moved = true; clearLP(); }
        if (drag.moved) { const ws = wsFn(); cx -= dx / ws; cy -= dy / ws; drag.vx = dx / dt; drag.vy = dy / dt; drag.t = now; if (S.bind) { S.bind.moved = true; S.bind.from = null; } sched(); }
        drag.lx = p.x; drag.ly = p.y;
      }
    });
    function onUp(e) {
      clearLP(); const p = ptrs.get(e.pointerId); ptrs.delete(e.pointerId);
      if (ptrs.size < 2 && pinch) { pinch = null; busy = false; sched(); }
      if (drag && !drag.moved && p) {
        const now = Date.now();
        if (now - lastTap < 280) { zoomAt(p.x, p.y, z + 1); lastTap = 0; }
        else { lastTap = now; const hit = hitTest(p.x, p.y); if (hit) { selectRow(hit.id); sched(); openPop(hit.id); } else closePop(); }
      } else if (drag && drag.moved && Math.hypot(drag.vx, drag.vy) > 0.15) {
        let vx = drag.vx * 16, vy = drag.vy * 16;
        const glide = () => {
          vx *= 0.9; vy *= 0.9; const ws = wsFn(); cx -= vx / ws; cy -= vy / ws; draw();
          if (Math.hypot(vx, vy) > 0.5) animId = requestAnimationFrame(glide);
        };
        animId = requestAnimationFrame(glide);
      }
      drag = null;
    }
    el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onUp);
    el.addEventListener('wheel', e => { e.preventDefault(); const p = getPos(e); zoomAt(p.x, p.y, z + (e.deltaY < 0 ? 0.6 : -0.6)); }, { passive: false });
    el.addEventListener('contextmenu', e => { e.preventDefault(); const p = getPos(e); onLongPress(toLL(p.x, p.y)); });
    window.addEventListener('resize', resize);

    M = {
      resize, draw: sched, setView, flyTo, fitBounds, zoomBy: dz => zoomAt(W / 2, H / 2, z + dz),
      getZoom: () => z, getCenter: () => toLL(W / 2, H / 2), getCross: () => toLL(W / 2, H / 2),
      getViewBounds: () => ({ a: toLL(0, 64), b: toLL(W, Math.max(200, H - 56)) }),
      toScrLL: (lat, lng) => { const [mx, my] = gcj2disp(lat, lng); return toScr(mx, my); },
      setSources: srcs => { sources = srcs; tileCache.forEach(t => t.img.remove()); tileCache.clear(); tileUrls.forEach(u => URL.revokeObjectURL(u)); tileUrls = []; draw(); }
    };
    resize();
  }

  function buildTiles() {
    const defs = tileDefs(); if (!defs[S.tile]) S.tile = 'tdt';
    M.setSources(defs[S.tile]);
    const b = $('btnLayer'); if (b) b.textContent = S.tile === 'vec' ? '路网' : '影像';
  }
  function cycleTile() {
    S.tile = S.tile === 'tdt' ? 'vec' : 'tdt'; S.tileSet = true; buildTiles(); persist();
    toast('底图：' + (S.tile === 'tdt' ? '天地图影像' : '天地图矢量路网'), 1800);
  }

  /* ================= 浮层 Popup & 列表 ================= */
  function openPop(id) {
    const c = byId(id); if (!c || c.lat == null) return;
    S.popId = id;
    const k = c._k || kindOf(c), rep = (c.log || []).length;
    const alerts = (rep >= 3 ? '<div class="warnbar">🔴 重点关注：已维修 ' + rep + ' 次，建议重点排查进户线/空开/表箱！</div>' : (rep === 2 ? '<div class="pvbar">🟠 着重注意：已维修 2 次，留心重复故障</div>' : '')) +
      (k.warn ? '<div class="warnbar">⚠️ 安全提醒：' + esc(c.nt || c.n) + '</div>' : '') +
      (k.pv ? '<div class="pvbar">☀️ 光伏用户：作业前注意防反送电</div>' : '');
    const rows = [
      c.v && '<b>台区/村</b> ' + esc(c.v),
      c.c && '<b>电能表号</b> ' + esc(c.c), c.u && '<b>用户编号</b> ' + esc(c.u),
      c.p && '<b>电话</b> <a href="tel:' + esc(c.p.replace(/\D/g, '')) + '">' + esc(c.p) + '</a>',
      c.h && '<b>大屋</b> ' + esc(c.h), c.a && esc(c.a), c.nt && '<b>备注</b> ' + esc(c.nt),
      S.me && isFinite(c._d) && '<b>离你</b> ' + C.fmtDist(c._d)
    ].filter(Boolean).map(r => '<div class="pop-row">' + r + '</div>').join('');
    const pop = $('pop'), tel = telOf(c);
    pop.innerHTML = '<button class="pop-x" onclick="MM.closePop()">✕</button><div class="pop-name">' + esc(c.n || '(未命名)') + '</div>' + alerts + rows +
      (c.td && c.tdm ? '<div class="pvbar" style="margin-top:4px">📋 待办问题：' + esc(c.tdm) + '</div>' : '') +
      (c.photos ? '<div class="pop-ph">📷 ' + c.photos + ' 张照片</div>' : '') +
      (c.log && c.log.length ? '<div class="pop-ph">🛠️ 最近维修：' + esc(c.log[0].t + ' ' + c.log[0].m) + '</div>' : '') +
      '<div class="pop-acts"><button class="primary" onclick="MM.go(\'' + c.id + '\')">导航</button>' +
      '<button class="' + (tel ? 'p-call' : '') + '" onclick="MM.call(\'' + c.id + '\')">' + (tel ? '📞 电话' : '📞 填电话') + '</button>' +
      '<button onclick="MM.toggleJob(\'' + c.id + '\')">' + (c.td ? '✓修完结单' : '+待办') + '</button>' +
      '<button onclick="MM.logs(\'' + c.id + '\')">维修账' + (rep ? '(' + rep + ')' : '') + '</button>' +
      '<button onclick="MM.edit(\'' + c.id + '\')">✏️ 改资料</button>' +
      '<button onclick="MM.share(\'' + c.id + '\')">发同事</button><button onclick="MM.move(\'' + c.id + '\')">挪位</button></div>';
    pop.classList.add('on'); posPop();
  }
  function posPop() {
    const c = byId(S.popId), pop = $('pop'); if (!c || c.lat == null || !M) return closePop();
    const [sx, sy] = M.toScrLL(c.lat, c.lng), pw = pop.offsetWidth || 230, ph = pop.offsetHeight || 130;
    pop.style.left = Math.round(Math.max(10, Math.min((window.innerWidth || 390) - pw - 10, sx - pw / 2))) + 'px';
    pop.style.top = Math.round(Math.max(96, Math.min((window.innerHeight || 780) - ph - 120, sy - ph - 18))) + 'px';
  }
  function closePop() { S.popId = null; $('pop') && $('pop').classList.remove('on'); }

  function filtered() {
    const nq = S.q.toLowerCase().replace(/\s/g, ''), f = S.filter, v = S.village, out = [];
    for (let i = 0; i < S.cs.length; i++) {
      const c = S.cs[i];
      if ((v && c._v !== v) || (f === 'todo' && c.lat != null) || (f === 'done' && c.lat == null) || (f === 'job' && !c.td) || (nq && !c._s.includes(nq))) continue;
      out.push(c);
    }
    if (f !== 'job' && jobCnt) out.sort((a, b) => (b.td || 0) - (a.td || 0));
    return out;
  }
  function selectRow(id) {
    S.sel = id;
    const prev = $('list').querySelector('.row.sel'); if (prev) prev.classList.remove('sel');
    const cur = id && $('list').querySelector('.row[data-id="' + id + '"]'); if (cur) cur.classList.add('sel');
  }
  function renderList() {
    const arr = filtered(), total = S.cs.length;
    $('listTitle').textContent = S.q ? '搜索结果' : (S.filter === 'job' ? '今日待办' : S.filter === 'todo' ? '待定位' : (S.filter === 'done' ? '已定位' : '我的用户'));
    $('listCount').textContent = S.q ? (arr.length + ' 户') : (S.filter === 'job' ? (jobCnt + ' 户待修') : (doneCnt + ' / ' + total + ' 户已定位' + (demoCnt ? '（含示例）' : '')));
    if (!arr.length) {
      $('list').innerHTML = '<div class="empty">' + (S.q ? ('没找到「' + esc(S.q) + '」<br><button class="primary" id="emptyAdd" style="margin-top:10px">＋ 立即新建「' + esc(S.q) + '」档案</button>') : (S.filter === 'job' ? '今天还没有待办报修。<br>搜到用户后点「+待办」就能串成路线。' : (total ? '没有符合的用户。<br>换个关键字，或点上面的「全部」。' : '当前名单为空，已准备好正式使用！<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px"><button class="primary" id="emptyKml">📥 从奥维导入(KML)</button><button id="emptyImp">📄 导入表格</button><button id="emptyNew">＋ 手工新建</button><button id="emptyDemo">🎬 开演示看效果</button></div>'))) + '</div>';
      return;
    }
    let html = demoCnt ? '<div class="demobar"><span>这是<b>示例数据</b>（衡南县硫市镇，人名虚构、位置示意）</span><button id="demoClear">一键清掉</button></div>' : '';
    const renderUserRow = c => {
      const k = c._k || {}, near = S.me && isFinite(c._d) && c._d <= 50;
      const d = (S.me && isFinite(c._d)) ? C.fmtDist(c._d) : '';
      const tags = (c.td ? ' <span class="badge job">待办</span>' : '') +
        (c._rep >= 3 ? ' <span class="badge hot">重点·修' + c._rep + '次</span>' : (c._rep === 2 ? ' <span class="badge job">修2次</span>' : '')) +
        (near ? ' <span class="badge near">就在身边</span>' : '') +
        (k.pv ? ' <span class="badge pv">光伏</span>' : '') + (k.ev ? ' <span class="badge ev">充电桩</span>' : '') + (k.dev ? ' <span class="badge dev">设备</span>' : '') +
        (c.d ? ' <span class="badge">示例</span>' : '');
      const tel = telOf(c), rep = (c.log || []).length, pk = S.batch && S.picked.has(c.id);
      return '<div class="row' + (S.sel === c.id || pk ? ' sel' : '') + '" data-id="' + c.id + '">' +
        '<div class="row-top" ' + (S.batch ? 'data-pick="' + c.id + '"' : 'data-info="' + c.id + '"') + '>' +
        (S.batch ? '<span class="bchk' + (pk ? ' on' : '') + '">' + (pk ? '✓' : '') + '</span>' : '') +
        '<div style="min-width:0;flex:1"><div class="nm">' +
        esc(c.n || '(未命名 · 点此改名)') + tags + '</div><div class="sub">' + esc([c.v, c.h, c.a].filter(Boolean).join(' · ') || '未填地址') +
        '</div>' + ((c.c || c.u) ? '<div class="sub">' + esc([c.c && ('表号 ' + c.c), c.u && ('户号 ' + c.u)].filter(Boolean).join(' · ')) + '</div>' : '') + '</div>' + (d ? '<div class="dist">' + d + '</div>' : '') + '</div>' +
        (S.batch ? '' : '<div class="row-acts">' +
        (c.lat != null ? '<button class="rbtn nav" data-go="' + c.id + '">🧭 导航</button><button class="rbtn" data-jump="' + c.id + '">🗺️ 地图</button>' : '<button class="rbtn todo" data-bind="' + c.id + '">📍 选位置</button>') +
        '<button class="rbtn call' + (tel ? '' : ' empty') + '" data-call="' + c.id + '">' + (tel ? '📞 电话' : '📞 填电话') + '</button>' +
        '<button class="rbtn job' + (c.td ? ' on' : '') + '" data-job="' + c.id + '">' + (c.td ? '待办中' : '+待办') + '</button>' +
        '<button class="rbtn" data-log="' + c.id + '">🛠️ 维修账' + (rep ? '(' + rep + ')' : '') + '</button>' +
        '</div>') + '</div>';
    };
    if (S.tab === 'jobs') {
      for (let i = 0, cap = Math.min(arr.length, LIST_CAP); i < cap; i++) {
        const c = arr[i], k = c._k || {}, near = S.me && isFinite(c._d) && c._d <= 50;
        const d = (S.me && isFinite(c._d)) ? C.fmtDist(c._d) : '';
        const tags = (c.td ? ' <span class="badge job">待办</span>' : '') +
          (c._rep >= 3 ? ' <span class="badge hot">重点·修' + c._rep + '次</span>' : (c._rep === 2 ? ' <span class="badge job">修2次</span>' : '')) +
          (near ? ' <span class="badge near">就在身边</span>' : '') +
          (k.pv ? ' <span class="badge pv">光伏</span>' : '') + (k.ev ? ' <span class="badge ev">充电桩</span>' : '') + (k.dev ? ' <span class="badge dev">设备</span>' : '') +
          (c.d ? ' <span class="badge">示例</span>' : '');
        const tel = telOf(c), rep = (c.log || []).length;
        html += '<div class="jcard" data-id="' + c.id + '"><div class="jcard-top"><div style="min-width:0;flex:1" data-jump="' + c.id + '"><div class="nm">' +
          esc(c.n || '(未命名)') + tags + '</div><div class="sub">' + esc([c.h, c.a].filter(Boolean).join(' · ') || '未填地址') +
          (c.tdt ? ' · 接单 ' + esc(c.tdt) : '') + '</div></div>' + (d ? '<div class="dist">' + d + '</div>' : '') + '</div>' +
          '<div class="jcard-prob" data-jedit="' + c.id + '"><b>报修问题：</b>' + (c.tdm ? esc(c.tdm) : '<span style="color:#9ca3af">点击补充报修原因/故障现象…</span>') + '</div>' +
          '<div class="jcard-acts">' +
          (c.lat != null ? '<button class="jb-nav" data-go="' + c.id + '">🧭 导航</button>' : '<button class="rbtn todo" data-bind="' + c.id + '">📍 先定位</button>') +
          '<button class="' + (tel ? 'jb-call' : '') + '" data-call="' + c.id + '">' + (tel ? '📞 电话' : '📞 填电话') + '</button>' +
          '<button data-jedit="' + c.id + '">✏️ 改问题</button>' +
          '<button data-log="' + c.id + '">🛠️ 维修账' + (rep ? '(' + rep + ')' : '') + '</button>' +
          '<button data-info="' + c.id + '">👤 资料</button>' +
          '<button class="jb-done" data-done="' + c.id + '">✓ 修完结单</button></div></div>';
      }
    } else if (!S.q && !S.batch) {
      // 用户主动合并的表箱文件夹（c.box）：默认折叠成文件夹卡片，点开才展开
      const boxMap = new Map();
      for (const c of arr) if (c.box) { let a = boxMap.get(c.box); if (!a) boxMap.set(c.box, a = []); a.push(c); }
      const shownBox = new Set(); let shown = 0;
      for (let i = 0; i < arr.length && shown < LIST_CAP; i++) {
        const c = arr[i], grp = c.box ? boxMap.get(c.box) : null;
        if (grp && grp.length >= 1) {
          if (shownBox.has(c.box)) continue;
          shownBox.add(c.box); shown++;
          const isOpen = S.openBoxes.has(c.box), firstLoc = grp.find(x => x.lat != null), phCnt = grp.reduce((s, x) => Math.max(s, x.photos || 0), 0);
          const preview = grp.slice(0, 4).map(x => x.n || '未命名').join('、') + (grp.length > 4 ? ' 等' : '');
          html += '<div class="gbox"><div class="gbox-head" data-gbox="' + esc(c.box) + '"><span>📁</span><div class="gt">' + esc(c.box) +
            '<small>' + grp.length + ' 户' + (firstLoc ? ' · 已定位' : ' · 待定位') + (phCnt ? ' · 📷' : '') + '</small>' +
            '<div style="font-size:11.5px;font-weight:400;color:#6b7280;margin-top:2px">' + esc(preview) + '</div></div><span>' + (isOpen ? '▴ 收起' : '▾ 展开') + '</span></div>' +
            '<div class="gbox-acts">' +
            (firstLoc ? '<button class="rbtn nav" data-go="' + firstLoc.id + '">🧭 导航到此箱</button><button class="rbtn" data-jump="' + firstLoc.id + '">🗺️ 看地图</button>' : '') +
            '<button class="rbtn todo" data-gloc="' + esc(c.box) + '">📍 整箱定位</button>' +
            '<button class="rbtn" data-gcam="' + esc(c.box) + '">📷 拍整箱照</button>' +
            '<button class="rbtn" data-gunbox="' + esc(c.box) + '">解散</button></div>' +
            (isOpen ? '<div class="gbox-body">' + grp.map(renderUserRow).join('') + '</div>' : '') + '</div>';
        } else { html += renderUserRow(c); shown++; }
      }
    } else {
      for (let i = 0, cap = Math.min(arr.length, LIST_CAP); i < cap; i++) html += renderUserRow(arr[i]);
    }
    if (arr.length > LIST_CAP) html += '<div class="empty" style="padding:14px">还有 ' + (arr.length - LIST_CAP) + ' 户没显示。<br>用上面的搜索框缩小范围。</div>';
    $('list').innerHTML = html;
    if (S.batch) syncBatchBar();
  }
  function clearDemo() {
    if (!demoCnt || !confirm('清掉 ' + demoCnt + ' 户示例数据？\n你自己导入的用户和定位不会动。')) return;
    S.cs = S.cs.filter(c => !c.d); S.sel = null; rebuildIndex(); persist(); renderList(); M.draw();
    toast('示例已清掉，现在可以导入你自己的名单了', 2800);
  }
  function onRowClick(id) {
    const c = byId(id); if (!c) return;
    if (c.lat != null) {
      selectRow(id); switchTab('map');
      M.flyTo(c.lat, c.lng, Math.max(M.getZoom(), 17), 350); setTimeout(() => openPop(id), 360);
    } else openDetail(id);
  }

  /* ================= 绑定位置 & GPS ================= */
  function bindFor(id, latlng) {
    const c = byId(id); if (!c) return;
    closePop(); switchTab('map'); S.sel = id; S.bind = { id, from: latlng || null, moved: false };
    if (latlng) M.setView(latlng.lat, latlng.lng, Math.max(M.getZoom(), 18));
    else if (c.lat != null) M.setView(c.lat, c.lng, Math.max(M.getZoom(), 18));
    else if (S.me) M.setView(S.me.lat, S.me.lng, Math.max(M.getZoom(), 18));
    $('bindtxt').innerHTML = '给 <b>' + esc(c.n || '这一户') + '</b> 定位置<br><em>' + (latlng ? '已按你长按的地方标记' : (c.lat == null && S.me ? '已自动对准你当前位置，微调后点「就这里」' : '把地图挪一挪，让十字对准他家电表/门口')) + '</em>';
    $('btnUseMe').style.display = 'block';
    const peers = c.h ? S.cs.filter(x => x.h === c.h && x.lat == null && x.id !== c.id) : [];
    const bh = $('btnBindHouse');
    if (bh) { bh.style.display = peers.length ? 'block' : 'none'; bh.textContent = '同大屋(' + (peers.length + 1) + '户)'; }
    $('crosshair').classList.add('on'); $('bindbar').classList.add('on');
    // 选位置微调时保留 +/- 放大缩小按钮，方便看清屋顶电表箱
    if ($('btnLayer')) $('btnLayer').style.display = $('btnEye').style.display = $('btnLoc').style.display = 'none';
    if ($('zoomctl')) $('zoomctl').style.bottom = 'calc(var(--tab-h) + 92px)';
    renderList(); M.draw();
    // 未定位户点「选位置」时，自动获取一次当前高精度 GPS 并把红十字对准你所站位置，再由你手动微调
    if (!latlng && c.lat == null && navigator.geolocation) {
      if (!S.me) toast('正在自动定位到你当前位置…', 1800);
      navigator.geolocation.getCurrentPosition(pos => {
        const g = C.wgs2gcj(pos.coords.latitude, pos.coords.longitude);
        S.me = { lat: g[0], lng: g[1], acc: pos.coords.accuracy };
        updateDistances();
        if (S.bind && S.bind.id === id) {
          $('btnUseMe').style.display = 'block';
          if (!S.bind.moved) {
            M.setView(S.me.lat, S.me.lng, Math.max(M.getZoom(), 18));
            $('bindtxt').innerHTML = '给 <b>' + esc(c.n || '这一户') + '</b> 定位置<br><em>已自动对准你当前位置（约 ' + Math.round(S.me.acc || 10) + ' 米），可微调后点「就这里」</em>';
          }
        }
      }, () => {}, { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 });
    }
  }
  const closeBind = () => {
    S.bind = null;
    $('crosshair') && $('crosshair').classList.remove('on');
    $('bindbar') && $('bindbar').classList.remove('on');
    if ($('btnLayer')) $('btnLayer').style.display = $('btnEye').style.display = $('btnLoc').style.display = '';
    if ($('zoomctl')) $('zoomctl').style.bottom = '';
  };
  async function fillAddrByLL(c, inpEl) {
    if (!c || c.lat == null || c.a) return;
    try {
      const w = C.gcj2wgs(c.lat, c.lng);
      const u = 'https://api.tianditu.gov.cn/geocoder?postStr=' + encodeURIComponent(JSON.stringify({ lon: +w[1].toFixed(6), lat: +w[0].toFixed(6), ver: 1 })) + '&type=geocode&tk=' + encodeURIComponent(TDT_TK);
      const r = await fetch(u); if (!r.ok) return;
      const j = await r.json(), fa = j && j.result && j.result.formatted_address;
      if (!fa) return;
      const clean = fa.replace(/^湖南省衡阳市/, '');
      if (inpEl && !inpEl.value.trim()) inpEl.value = clean;
      else if (!c.a) { c.a = clean; rebuildIndex(); persist(); renderList(); }
    } catch (e) {}
  }
  function onLongPress(ll) {
    if (S.bind) return;
    const c = S.sel ? byId(S.sel) : null;
    if (c && c.lat == null) return bindFor(c.id, ll);
    openDetail(null, { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) });
    toast('已拾取长按位置，填完户名点保存即可落点', 2600);
  }
  function confirmBind(withHouse) {
    if (!S.bind) return;
    const c = byId(S.bind.id); if (!c) return closeBind();
    const p = S.bind.from || M.getCross();
    if (!p || !isFinite(p.lat) || !isFinite(p.lng)) return toast('地图还没准备好，稍等一下再点', 2800);
    c.lat = +p.lat.toFixed(6); c.lng = +p.lng.toFixed(6);
    if (!c.a) fillAddrByLL(c, null);
    let extra = 0;
    if (S.bind.boxName) {
      const members = S.cs.filter(x => x.box === S.bind.boxName);
      members.forEach(x => { x.lat = c.lat; x.lng = c.lng; if (!x.a) fillAddrByLL(x, null); });
      extra = Math.max(0, members.length - 1);
    } else if (withHouse && c.h) {
      const peers = S.cs.filter(x => x.h === c.h && x.lat == null && x.id !== c.id);
      peers.forEach((x, i) => {
        const ang = (2 * PI * i) / peers.length, rad = 0.00003;
        x.lat = +(c.lat + Math.sin(ang) * rad).toFixed(6);
        x.lng = +(c.lng + Math.cos(ang) * rad).toFixed(6);
        extra++;
      });
    }
    const cid = c.id; closeBind(); rebuildIndex(); persist(); M.setView(c.lat, c.lng, Math.max(M.getZoom(), 17));
    S.sel = S.autoNext ? ((filtered().find(x => x.lat == null) || {}).id || cid) : cid;
    renderList(); M.draw(); setTimeout(() => openPop(cid), 180);
    const n = byId(S.sel);
    toast((extra ? '已批量定位「' + c.h + '」共 ' + (extra + 1) + ' 户' : '已定位：' + (c.n || '用户')) + (n && n.lat == null ? '　下一个：' + (n.n || '') : ''), 2800);
  }
  function locateMe() {
    if (!navigator.geolocation) return toast('这个浏览器不支持定位');
    const b = $('btnLoc');
    // 已在「跟着我」实时雷达模式 → 点击关闭省电
    if (watchId != null) {
      navigator.geolocation.clearWatch(watchId); watchId = null;
      if (b) { b.classList.remove('watch'); b.textContent = '定位'; }
      return toast('已关闭实时跟随');
    }
    // 已定位过一次 → 点击开启「跟着我」实时雷达（身边 50 米置顶）
    if (S.me && navigator.geolocation.watchPosition) {
      if (b) { b.classList.add('watch'); b.textContent = '跟随中'; }
      toast('已开启「跟着我」：走到谁家门口自动置顶提醒', 2600);
      watchId = navigator.geolocation.watchPosition(pos => {
        const g = C.wgs2gcj(pos.coords.latitude, pos.coords.longitude);
        S.me = { lat: g[0], lng: g[1], acc: pos.coords.accuracy };
        updateDistances(); M.setView(S.me.lat, S.me.lng); renderList();
      }, () => {}, { enableHighAccuracy: true, maximumAge: 3000 });
      return;
    }
    toast('正在定位…');
    navigator.geolocation.getCurrentPosition(pos => {
      const g = C.wgs2gcj(pos.coords.latitude, pos.coords.longitude);
      S.me = { lat: g[0], lng: g[1], acc: pos.coords.accuracy };
      updateDistances(); M.flyTo(S.me.lat, S.me.lng, Math.max(M.getZoom(), 17), 350); renderList();
      if (b) b.textContent = '跟着我';
      toast('定位好了，列表已按远近排序（再点可开启实时跟随）', 2600);
    }, err => toast(err.code === 1 ? '没给定位权限：用「准星」也能标位置' : '信号不好，到空旷处再点一次', 3200), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  }

  /* ================= 照片 & 离线卫星图缓存（IndexedDB v2） ================= */
  const idb = () => DB ? Promise.resolve(DB) : new Promise((res, rej) => {
    const r = indexedDB.open('metmap', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('ph')) db.createObjectStore('ph');
      if (!db.objectStoreNames.contains('tiles')) db.createObjectStore('tiles');
    };
    r.onsuccess = () => res(DB = r.result); r.onerror = () => rej(r.error);
  });
  const tileGet = k => idb().then(db => new Promise(res => { const q = db.transaction('tiles', 'readonly').objectStore('tiles').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); })).catch(() => null);
  const tilePut = (k, blob) => idb().then(db => new Promise(res => { const q = db.transaction('tiles', 'readwrite').objectStore('tiles').put(blob, k); q.onsuccess = q.onerror = () => res(); })).catch(() => {});
  const tileClear = () => idb().then(db => new Promise(res => { const q = db.transaction('tiles', 'readwrite').objectStore('tiles').clear(); q.onsuccess = q.onerror = () => res(); })).catch(() => {});
  const phClear = () => idb().then(db => new Promise(res => { const q = db.transaction('ph', 'readwrite').objectStore('ph').clear(); q.onsuccess = q.onerror = () => res(); })).catch(() => {});
  const phLoad = id => idb().then(db => new Promise(res => { const q = db.transaction('ph', 'readonly').objectStore('ph').get(id); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); })).catch(() => []);
  const phPut = (id, arr) => idb().then(db => new Promise((res, rej) => { const q = db.transaction('ph', 'readwrite').objectStore('ph').put(arr, id); q.onsuccess = () => res(); q.onerror = () => rej(q.error); }));
  const revokePh = () => { phUrls.forEach(u => URL.revokeObjectURL(u)); phUrls = []; };
  const compress = (file, wmLines) => new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const sc = Math.min(1, 900 / Math.max(img.width, img.height)), cv = document.createElement('canvas');
      cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
      if (wmLines && wmLines.length) {
        const fs = Math.max(13, Math.round(cv.width * 0.028)), lh = fs + 5, pad = 8, bh = wmLines.length * lh + pad * 2;
        ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, cv.height - bh, cv.width, bh);
        ctx.fillStyle = '#fff'; ctx.font = '600 ' + fs + 'px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        wmLines.forEach((ln, i) => ctx.fillText(ln, 10, cv.height - bh + pad + i * lh));
      }
      cv.toBlob(b => b ? res(b) : rej(new Error('转换失败')), 'image/jpeg', .72);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('图片读不了')); }; img.src = url;
  });
  async function onPicked(file) {
    const id = $('camPick').dataset.for, logKey = $('camPick').dataset.log || '', boxName = $('camPick').dataset.box || '';
    if ((!id && !boxName) || !file) return;
    try {
      toast('正在处理照片…');
      const c = id ? byId(id) : null;
      let wm = null;
      if (USE_WM) {
        const d = new Date(), p = n => ('0' + n).slice(-2);
        const ts = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        if (boxName) wm = ['📁 ' + boxName + '（集中表箱）', ts];
        else if (c) wm = [(c.n || '未命名') + (c.c ? ' · ' + c.c : ''), ts + (c.lat != null ? (' · ' + c.lat.toFixed(5) + ',' + c.lng.toFixed(5)) : '')];
      }
      const buf = await (await compress(file, wm)).arrayBuffer();
      if (boxName) {
        const members = S.cs.filter(x => x.box === boxName);
        for (const m of members) {
          const list = await phLoad(m.id);
          if (S.key) {
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, S.key, buf);
            list.push({ iv: C.b64(iv), ct: C.b64(ct), t: Date.now() });
          } else list.push({ raw: C.b64(buf), t: Date.now() });
          await phPut(m.id, list);
          m.photos = list.length;
        }
        persist(); renderList();
        return toast('已拍好表箱照，并同步到「' + boxName + '」全部 ' + members.length + ' 户！', 3200);
      }
      const storeKey = logKey || id;
      const list = await phLoad(storeKey);
      if (S.key) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, S.key, buf);
        list.push({ iv: C.b64(iv), ct: C.b64(ct), t: Date.now() });
      } else list.push({ raw: C.b64(buf), t: Date.now() });
      await phPut(storeKey, list);
      if (logKey && c && c.log) {
        const item = c.log.find(x => x.id === logKey);
        if (item) { item.ph = list.length; persist(); }
        if ($('mLog').classList.contains('on')) renderLogs(c);
      } else {
        if (c) { c.photos = list.length; persist(); }
        if ($('mDetail').classList.contains('on')) renderPhotos(id);
      }
      toast(S.key ? '照片已加密保存' : '照片已保存');
    } catch (e) { toast('照片没存上：' + ((e && e.message) || '未知错误'), 3200); }
  }
  async function renderPhotos(id) {
    const box = $('phBox'); if (!box) return;
    revokePh(); const list = await phLoad(id); let html = '';
    for (let i = 0; i < list.length; i++) {
      try {
        const ph = list[i];
        const pt = ph.raw ? C.ub64(ph.raw) : (S.key ? await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.ub64(ph.iv) }, S.key, C.ub64(ph.ct)) : null);
        if (!pt) continue;
        const url = URL.createObjectURL(new Blob([pt], { type: 'image/jpeg' })); phUrls.push(url);
        html += '<div class="ph"><img src="' + url + '" onclick="MM.zoomPh(this.src)"><button class="del" data-i="' + i + '">✕</button></div>';
      } catch (e) {}
    }
    box.innerHTML = html + '<div class="phadd" id="phAdd"><b>+</b>拍照</div>';
    $('phAdd').onclick = () => { $('camPick').value = ''; $('camPick').dataset.for = id; $('camPick').dataset.log = ''; $('camPick').click(); };
    box.querySelectorAll('.del').forEach(b => b.onclick = async ev => {
      ev.stopPropagation(); if (!confirm('删掉这张照片？')) return;
      const arr = await phLoad(id); arr.splice(+b.dataset.i, 1); await phPut(id, arr);
      const c = byId(id); if (c) { c.photos = arr.length; persist(); } renderPhotos(id);
    });
  }
  async function migratePhotos(oldKey, newKey) {
    const db = await idb();
    const keys = await new Promise(res => { const q = db.transaction('ph', 'readonly').objectStore('ph').getAllKeys(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); });
    let n = 0;
    for (const k of keys) {
      const list = await phLoad(k); if (!list.length) continue;
      const out = [];
      for (const ph of list) {
        const pt = ph.raw ? C.ub64(ph.raw) : await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.ub64(ph.iv) }, oldKey, C.ub64(ph.ct));
        if (newKey) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          out.push({ iv: C.b64(iv), ct: C.b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, newKey, pt)), t: ph.t });
        } else out.push({ raw: C.b64(pt), t: ph.t });
      }
      await phPut(k, out); n++;
    }
    return n;
  }

  /* ================= 详情 / 导入 / 奥维 / 导出 / 更多 ================= */
  const fld = (l, id, v, t) => '<div class="field"><label>' + l + '</label><input type="' + (t || 'text') + '" id="' + id + '" value="' + esc(v) + '"></div>';
  async function renderLogs(c) {
    const box = $('logBox'); if (!box) return;
    const arr = c.log || [];
    if (!arr.length) { box.innerHTML = '<div style="font-size:12px;color:#9ca3af;padding:3px 0">暂无维修记录</div>'; return; }
    let html = '';
    for (let i = 0; i < arr.length; i++) {
      const x = arr[i]; if (!x.id) x.id = 'l_' + uid();
      let phHtml = '';
      if (x.ph) {
        const list = await phLoad(x.id);
        for (const ph of list) {
          try {
            const pt = ph.raw ? C.ub64(ph.raw) : (S.key ? await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.ub64(ph.iv) }, S.key, C.ub64(ph.ct)) : null);
            if (!pt) continue;
            const url = URL.createObjectURL(new Blob([pt], { type: 'image/jpeg' })); phUrls.push(url);
            phHtml += '<img src="' + url + '" onclick="MM.zoomPh(this.src)">';
          } catch (e) {}
        }
      }
      html += '<div class="logrow"><b>' + esc(x.t) + '</b><span>' + esc(x.m) + '</span>' +
        '<button data-lp="' + esc(x.id) + '" title="给这条记录拍照">📷</button><button data-li="' + i + '">删</button>' +
        (phHtml ? '<div class="logphs">' + phHtml + '</div>' : '') + '</div>';
    }
    box.innerHTML = html;
    box.querySelectorAll('button[data-lp]').forEach(b => b.onclick = () => {
      $('camPick').value = ''; $('camPick').dataset.for = c.id; $('camPick').dataset.log = b.dataset.lp; $('camPick').click();
    });
    box.querySelectorAll('button[data-li]').forEach(b => b.onclick = () => {
      const idx = +b.dataset.li, it = c.log[idx];
      if (!confirm('确定删除这条维修记录？\n' + (it ? (it.t + ' ' + it.m) : ''))) return;
      c.log.splice(idx, 1); rebuildIndex(); persist(); renderLogs(c);
    });
  }
  function nowParts() {
    const td = new Date(), p = n => ('0' + n).slice(-2);
    return {
      date: td.getFullYear() + '-' + p(td.getMonth() + 1) + '-' + p(td.getDate()),
      time: p(td.getHours()) + ':' + p(td.getMinutes()),
      short: p(td.getMonth() + 1) + '-' + p(td.getDate()) + ' ' + p(td.getHours()) + ':' + p(td.getMinutes()),
      year: String(td.getFullYear())
    };
  }
  function openJobModal(id, editOnly) {
    const c = byId(id); if (!c) return;
    jobEditId = id;
    $('jTitle').textContent = (c.td && editOnly ? '修改报修问题：' : '加入今日待办：') + (c.n || '用户');
    $('jNote').value = c.tdm || '';
    $('jOk').textContent = (c.td && editOnly) ? '保存问题' : '确定加入待办';
    renderTags('jTags', 'metmap.jtags', DEF_JTAGS, 'jNote');
    open('mJob');
    setTimeout(() => $('jNote').focus(), 60);
  }
  function saveJobModal() {
    const c = byId(jobEditId); if (!c) return close('mJob');
    const was = !!c.td;
    c.td = 1; c.tdm = val('jNote');
    if (!c.tdt) c.tdt = nowParts().short;
    rebuildIndex(); persist(); renderList(); M.draw(); close('mJob');
    if (S.popId === c.id) openPop(c.id);
    toast(was ? '报修问题已更新' : '已加入「今日待办」');
  }
  function openLog(id, finishJob) {
    const c = byId(id); if (!c) return;
    logId = id; logFinishMode = !!finishJob;
    const rep = (c.log || []).length, nw = nowParts();
    $('lTitle').textContent = (finishJob ? '修完结单 · ' : '维修流水账 · ') + (c.n || '用户');
    $('lSave').textContent = finishJob ? '记入维修账并结单' : '记一笔';
    $('lDoneOnly').style.display = finishJob ? 'block' : 'none';
    $('lBody').innerHTML = (rep >= 3 ? '<div class="warnbar">🔴 重点关注：历史已维修 ' + rep + ' 次，建议重点排查进户线/空开/表箱！</div>' : (rep === 2 ? '<div class="pvbar">🟠 着重注意：历史已维修 2 次</div>' : '')) +
      (c.td && c.tdm ? '<div class="pvbar">📋 本次报修问题：' + esc(c.tdm) + (c.tdt ? '（' + esc(c.tdt) + '）' : '') + '</div>' : '') +
      '<div class="field"><label>工作日期与时间（默认此刻，可修改）</label>' +
      '<div class="logadd"><input type="date" id="logDate" value="' + nw.date + '"><input type="time" id="logTime" value="' + nw.time + '"></div></div>' +
      '<div class="field"><label>本次故障原因与处理总结（点标签填入，点 × 删除，点 ＋ 自己加）</label>' +
      '<div class="qtags" id="lTags"></div>' +
      '<textarea id="logInp" style="min-height:66px;font-family:inherit;font-size:14px" placeholder="写明问题与处理结果，如：表尾线烧蚀松动，已剪线重接并紧固">' + esc(finishJob && c.tdm ? (c.tdm + '，已处理：') : '') + '</textarea></div>' +
      '<div class="field"><label>历史维修记录（共 ' + rep + ' 次 · 点每条右侧 📷 可补拍现场照）</label><div class="logbox" id="logBox"></div></div>';
    renderTags('lTags', 'metmap.ltags', DEF_LTAGS, 'logInp');
    open('mLog'); renderLogs(c);
  }
  function openAllLogs() {
    const rows = [];
    for (const c of S.cs) for (const x of (c.log || [])) rows.push({ c, t: x.t || '', m: x.m || '' });
    rows.sort((a, b) => (b.t || '').localeCompare(a.t || ''));
    const uCnt = new Set(rows.map(r => r.c.id)).size;
    logId = null; logFinishMode = false;
    $('lTitle').textContent = '维修账汇总（共 ' + rows.length + ' 条）';
    $('lSave').textContent = '导出维修账 CSV';
    $('lDoneOnly').style.display = 'none';
    $('lBody').innerHTML = '<div class="tip">累计记录 <b>' + rows.length + '</b> 次维修，涉及 <b>' + uCnt + '</b> 户。点任意一条可进入该户维修账补拍照或修改。</div>' +
      (rows.length ? '<div class="logbox">' + rows.slice(0, 120).map(r =>
        '<div class="logrow" style="cursor:pointer" data-olog="' + r.c.id + '"><b>' + esc(r.t) + '</b><b style="color:#111">' + esc(r.c.n || '未命名') + '</b><span>' + esc(r.m) + '</span></div>'
      ).join('') + '</div>' : '<div class="empty">还没有维修记录。<br>修完一户点「修完结单」或「维修账」记一笔，这里就会自动汇总。</div>');
    $('lBody').onclick = e => {
      const it = e.target.closest && e.target.closest('[data-olog]');
      if (it) openLog(it.getAttribute('data-olog'), false);
    };
    open('mLog');
  }
  function saveLogEntry() {
    if (!logId) {
      const lines = ['日期时间,户名,所属村,大屋,电话,资产编号,故障与处理总结'];
      const escCsv = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      for (const c of S.cs) for (const x of (c.log || [])) lines.push([x.t, c.n, c._v, c.h, c.p, c.c, x.m].map(escCsv).join(','));
      if (lines.length <= 1) return toast('还没有维修记录可导出');
      download('维修流水账汇总_' + stamp() + '.csv', '\ufeff' + lines.join('\r\n'), 'text/csv');
      return toast('已导出 ' + (lines.length - 1) + ' 条维修记录（CSV）', 2600);
    }
    const c = byId(logId); if (!c) return;
    const m = val('logInp');
    if (!m) { toast('请先写一下这次修了什么'); $('logInp').focus(); return; }
    const nw = nowParts(), ds = val('logDate') || nw.date, tm = val('logTime') || nw.time;
    const dLab = ds.startsWith(nw.year + '-') ? ds.slice(5) : ds;
    c.log = c.log || [];
    c.log.unshift({ id: 'l_' + uid(), t: dLab + ' ' + tm, m, ph: 0 });
    $('logInp').value = '';
    if (logFinishMode) {
      c.td = 0; c.tdm = ''; c.tdt = '';
      rebuildIndex(); persist(); renderList(); M.draw(); close('mLog');
      if (S.popId === c.id) openPop(c.id);
      const next = S.cs.find(x => x.td);
      toast(next ? ('已记账并结单！下一个待办：' + next.n) : '已记入维修账，今日待办全部修完啦！', 3000);
    } else {
      rebuildIndex(); persist(); renderLogs(c); renderList(); M.draw();
      toast('已记入维修流水账，可点 📷 补拍现场照');
    }
  }
  function openDetail(id, init) {
    const isNew = !id;
    const c = isNew ? norm(init || {}) : byId(id);
    if (!c) return;
    editId = isNew ? null : id; editDraft = isNew ? c : null;
    $('dTitle').textContent = isNew ? '新建用户资料' : ((c.n || '未命名用户') + ' · 个人资料');
    $('dLocate').textContent = c.lat == null ? '去地图选位置' : '在地图查看';
    const k = c._k || kindOf(c), rep = (c.log || []).length;
    const telNum = telOf(c);
    $('dBody').innerHTML = (k.warn ? '<div class="warnbar">⚠️ 安全提醒：' + esc(c.nt || c.n) + '</div>' : '') +
      (k.pv ? '<div class="pvbar">☀️ 光伏用户：作业前注意防反送电</div>' : '') +
      (isNew ? '' : '<div class="dquick"><button type="button" id="dqCall" class="' + (telNum ? 'dq-call' : '') + '">' + (telNum ? '📞 拨打电话' : '📞 补填电话') + '</button><button type="button" id="dqCam">📷 拍表箱照</button><button type="button" id="dqLog">🛠️ 维修账' + (rep ? '(' + rep + ')' : '') + '</button></div>') +
      '<div class="fgrid">' + fld('用户名称（必填）', 'e_n', c.n) + fld('台区名称 / 所属村', 'e_v', c.v) + '</div>' +
      '<div class="fgrid">' + fld('联系电话', 'e_p', c.p, 'tel') + fld('大屋 / 院子', 'e_h', c.h) + '</div>' +
      '<div class="fgrid">' + fld('电能表号 / 资产编号', 'e_c', c.c) + fld('用户编号', 'e_u', c.u) + '</div>' +
      fld('地址（选完位置自动填）', 'e_a', c.a) +
      '<div class="field"><label>长期备注（表箱在哪儿、几楼、狗凶、有光伏、老人独居…）</label><textarea id="e_nt" style="min-height:58px;font-family:inherit;font-size:14px">' + esc(c.nt) + '</textarea></div>' +
      (isNew ? '' : '<div class="field"><label>表箱 / 房屋照片 <span style="float:right;color:#374151"><input type="checkbox" id="chkWm" style="width:auto;vertical-align:middle"' + (USE_WM ? ' checked' : '') + '> 拍照加工作水印</span></label><div class="phs" id="phBox"></div></div>') +
      '<div class="locpick" id="dLocPick"><div><span id="dCoord">' + (c.lat == null ? '📍 地图位置：还没选' : '📍 地图位置：已选好（' + c.lat.toFixed(5) + ', ' + c.lng.toFixed(5) + '）') + '</span><small>' + (c.lat == null ? '点这里直接去地图上选位置 ›' : '点这里去地图调整位置 ›') + '</small></div>' +
      '<div style="display:flex;gap:4px;flex:none">' +
      (S.me ? '<button type="button" id="dUseMe" style="height:28px;font-size:12px;padding:0 7px;background:#fff;border-color:#93c5fd;color:#1d4ed8">当前位置</button>' : '') +
      (c.lat != null ? '<button type="button" id="dUnloc" style="height:28px;font-size:12px;padding:0 7px;background:#fffbeb;border-color:#fde68a;color:#b45309">清除定位</button>' : '') + '</div></div>' +
      (isNew ? '' : '<button type="button" id="dDel" class="btn-del">彻底删除这一户（连档案一起删）</button>');
    $('dLocPick').onclick = e => {
      if (e.target && (e.target.id === 'dUseMe' || e.target.id === 'dUnloc')) return;
      const saved = saveDetail(true); if (!saved) return;
      revokePh(); close('mDetail'); bindFor(saved.id, null);
    };
    if ($('dUnloc')) $('dUnloc').onclick = e => {
      e.stopPropagation();
      if (!confirm('只清除「' + (c.n || '这一户') + '」的地图定位并退回「待定位」？（姓名、表号、电话、维修账都保留）')) return;
      c.lat = null; c.lng = null;
      if (S.popId === c.id) closePop();
      rebuildIndex(); persist(); renderList(); M.draw();
      $('dCoord').textContent = '📍 地图位置：还没选';
      $('dLocate').textContent = '去地图选位置';
      $('dUnloc').style.display = 'none';
      toast('已清除定位，退回「待定位」列表');
    };
    if ($('dUseMe')) $('dUseMe').onclick = e => {
      e.stopPropagation();
      if (!S.me) return;
      c.lat = +S.me.lat.toFixed(6); c.lng = +S.me.lng.toFixed(6);
      $('dCoord').textContent = '📍 地图位置：已选好（' + c.lat.toFixed(5) + ', ' + c.lng.toFixed(5) + '）';
      $('dLocate').textContent = '在地图查看';
      fillAddrByLL(c, $('e_a'));
      toast('已填入你当前站的位置');
    };
    if (c.lat != null && !c.a) fillAddrByLL(c, $('e_a'));
    if (!isNew) {
      $('dqCall').onclick = () => {
        const cur = (val('e_p') || telNum || '').replace(/[^\d\-]/g, '');
        if (cur.replace(/\D/g, '').length >= 7) { location.href = 'tel:' + cur; return; }
        const inp = $('e_p'); if (inp) { inp.focus(); toast('请直接输入电话号码后点保存'); }
      };
      $('dqCam').onclick = () => { $('camPick').value = ''; $('camPick').dataset.for = id; $('camPick').dataset.log = ''; $('camPick').click(); };
      $('dqLog').onclick = () => { const saved = saveDetail(true); revokePh(); close('mDetail'); if (saved) openLog(saved.id, false); };
      $('chkWm').onchange = e => { USE_WM = !!e.target.checked; try { localStorage.setItem('metmap.wm', USE_WM ? '1' : '0'); } catch (er) {} };
      $('dDel').onclick = () => {
        if (!confirm('确定彻底删除「' + (c.n || '这一户') + '」？\n（如果只是点错位置，请点上面的「清除定位」退回待定位）')) return;
        undoSnap = JSON.stringify(cleanCs());
        S.cs = S.cs.filter(x => x.id !== c.id);
        if (S.sel === c.id) S.sel = null;
        if (S.popId === c.id) closePop();
        rebuildIndex(); persist(); renderList(); M.draw(); revokePh(); close('mDetail');
        toast('已删除（删错了可去「更多 → 撤销上次操作」找回）', 3600);
      };
    }
    open('mDetail'); if (!isNew) renderPhotos(id); else setTimeout(() => $('e_n') && $('e_n').focus(), 60);
  }
  function saveDetail(keepOpen) {
    let c = editId ? byId(editId) : editDraft;
    if (!c) return null;
    const nm = val('e_n');
    if (!editId && !nm && !val('e_p') && !val('e_c') && !val('e_a')) { toast('至少填一下户名或电话'); return null; }
    Object.assign(c, { n: nm, v: val('e_v'), p: val('e_p'), c: val('e_c'), u: val('e_u'), h: val('e_h'), a: val('e_a'), nt: val('e_nt') });
    if (!editId) { S.cs.unshift(c); editId = c.id; editDraft = null; }
    rebuildIndex(); persist(); renderList(); M.draw();
    if (!keepOpen) { revokePh(); close('mDetail'); toast('已保存'); }
    return c;
  }
  function renderImportPreview() {
    const own = $('impOwner') ? $('impOwner').value : '';
    const src = (parsedAll && parsedAll.rows) ? parsedAll.rows : [];
    const rows = own ? src.filter(r => r.o === own) : src;
    parsed = { rows };
    const box = $('impPrev');
    if (rows.length) {
      box.innerHTML = '<table><tr><th>用户名称</th><th>台区名称</th><th>用户编号</th><th>电能表号</th><th>联系电话</th><th>责任人</th></tr>' +
        rows.slice(0, 15).map(r => '<tr><td>' + esc(r.n || '—') + '</td><td>' + esc(r.v || '—') + '</td><td>' + esc(r.u || '—') + '</td><td>' + esc(r.c || '—') + '</td><td>' + esc(r.p || '—') + '</td><td>' + esc(r.o || '—') + '</td></tr>').join('') + '</table>';
      box.style.display = 'block';
    } else box.style.display = 'none';
    toast('当前待导入 ' + rows.length + ' 户' + (own ? ('（仅 ' + own + '）') : '') + '，点右下角「导入」即可', 2800);
    return parsed;
  }
  function showParsedPreview(res) {
    parsedAll = res;
    const ow = $('impOwnerWrap'), os = $('impOwner');
    if (ow && os) {
      const cnt = new Map();
      for (const r of ((res && res.rows) || [])) if (r.o) cnt.set(r.o, (cnt.get(r.o) || 0) + 1);
      if (cnt.size > 1) {
        const list = [...cnt.entries()].sort((a, b) => b[1] - a[1]);
        os.innerHTML = '<option value="">全部责任人（' + res.rows.length + ' 户）</option>' +
          list.map(([k, n]) => '<option value="' + esc(k) + '">' + esc(k) + '（' + n + ' 户）</option>').join('');
        ow.style.display = 'block';
      } else { os.innerHTML = ''; ow.style.display = 'none'; }
    }
    return renderImportPreview();
  }
  function doParse() {
    const t = $('impText').value; if (!t.trim()) { if (parsed && parsed.rows.length) return showParsedPreview(parsed); toast('先选 Excel/CSV 文件，或把表粘进来'); return null; }
    if (/<(kml|Placemark|gpx)\b/i.test(t.slice(0, 2000))) {
      toast('检测到这是奥维 KML/GPX 标注文件，已自动帮你转到奥维导入！', 3200);
      close('mImport'); kmlPts = C.parseAny(t); kmlRes = null; $('kmlFile').value = '';
      open('mKml'); doKmlPreview(true); return null;
    }
    return showParsedPreview(C.parseText(t));
  }
  function doImport() {
    const p = (parsed && parsed.rows) ? parsed : doParse();
    if (!p || !p.rows.length) return toast('没认出数据，检查一下格式');
    if ($('impClr') && $('impClr').checked) {
      if (S.cs.length && !confirm('你勾选了「导入前先清空」，将清空当前全部 ' + S.cs.length + ' 户后再导入，确定继续？')) return;
      S.cs = []; S.sel = null; $('impClr').checked = false;
    }
    const byC = new Map(), byU = new Map(), byNA = new Map(), byNameLoc = new Map();
    const addNameLoc = (nm, c) => {
      for (const seg of String(nm || '').split(/[、，,\/;；]+/)) {
        const clean = seg.replace(/[（(][^）)]*[）)]/g, '').trim();
        if (clean.length >= 2) {
          const arr = byNameLoc.get(clean);
          if (arr) arr.push(c); else byNameLoc.set(clean, [c]);
        }
      }
    };
    for (const c of S.cs) {
      if (c.c) byC.set(c.c, c);
      if (c.u) byU.set(c.u, c);
      if (c.n) byNA.set(c.n + '\0' + c.a, c);
      if (c.lat != null && c.n) addNameLoc(c.n, c);
    }
    let added = 0, updated = 0, inherited = 0;
    for (const r of p.rows) {
      let hit = (r.c && byC.get(r.c)) || (r.u && byU.get(r.u)) || (!r.c && r.n && byNA.get(r.n + '\0' + (r.a || ''))) || null;
      if (!hit && r.n) {
        const clean = r.n.replace(/[（(][^）)]*[）)]/g, '').trim();
        const cands = byNameLoc.get(clean);
        if (cands && cands.length) {
          // 优先复用还没有电能表号的带坐标旧户（奥维导进来的）
          const free = cands.find(x => !x.c && !x.u);
          if (free) hit = free;
          else {
            // 多人合标点（如「罗元明、罗元东」）第2人起继承该点精准坐标并独立建档
            const multi = cands.find(x => /[、，,\/;；]/.test(x.n || ''));
            if (multi) {
              const nc = norm({ ...r, lat: multi.lat, lng: multi.lng });
              S.cs.push(nc); if (nc.c) byC.set(nc.c, nc); if (nc.u) byU.set(nc.u, nc);
              added++; inherited++; continue;
            }
          }
        }
      }
      if (hit) {
        // 优先以已有旧户（含坐标与已填资料）为准，只补齐旧户缺失的字段
        hit.n = hit.n || r.n; hit.v = hit.v || r.v; hit.o = hit.o || r.o; hit.u = hit.u || r.u;
        hit.p = hit.p || r.p; hit.h = hit.h || r.h; hit.a = hit.a || r.a; hit.nt = hit.nt || r.nt;
        if (!hit.c && r.c) { hit.c = r.c; byC.set(r.c, hit); }
        if (hit.u) byU.set(hit.u, hit);
        hit.d = 0; updated++;
      } else {
        const nc = norm(r); S.cs.push(nc); if (nc.c) byC.set(nc.c, nc); if (nc.u) byU.set(nc.u, nc); if (nc.n) byNA.set(nc.n + '\0' + nc.a, nc); added++;
      }
    }
    rebuildIndex(); persist(); close('mImport'); parsed = null;
    S.filter = 'all'; syncChips(); switchTab('users'); renderList(); M.draw();
    toast('导入完成：合并补全 ' + updated + ' 户' + (inherited ? ('（合标继承坐标 ' + inherited + ' 户）') : '') + '，新增 ' + added + ' 户', 4200);
  }
  async function doKmlPreview(quiet) {
    const f = $('kmlFile').files && $('kmlFile').files[0];
    if (!kmlPts && !f) { if (!quiet) toast('先选一个 KML/KMZ/GPX 文件'); return null; }
    try {
      if (!kmlPts) {
        toast('正在读文件…', 1200);
        if (/\.(kmz|kmzm|ovkmz)$/i.test(f.name || '')) kmlPts = C.parseAny(await C.unzipKmz(await f.arrayBuffer()));
        else { const txt = await f.text(); kmlPts = C.parseAny(txt); if (!kmlPts.length && /<html/i.test(txt.slice(0, 400))) throw new Error('请确认选的是导出的 OVKML/KML'); }
        if (!kmlPts.length) { toast('文件里没找到带坐标的标注', 3200); return null; }
      }
      const r = kmlRes = C.matchPoints(kmlPts, S.cs, { fromWgs: $('kmlSys').value === 'wgs', overwrite: !!$('kmlOver').checked });
      $('kmlPrev').innerHTML = '<table><tr><th>户名</th><th>情况</th><th>方式</th></tr>' +
        r.updates.slice(0, 12).map(u => '<tr><td>' + esc(u.n || '') + (u.pn && u.n && u.pn !== u.n ? '<br><span style="color:#b45309;font-size:11px">点名是「' + esc(u.pn) + '」</span>' : '') + '</td><td style="color:#15803d">补上位置</td><td>' + esc(u.how) + '</td></tr>').join('') +
        r.adds.slice(0, 8).map(a => '<tr><td>' + esc(a.n) + '</td><td style="color:#b45309">新增（名单里没有）</td><td>—</td></tr>').join('') +
        r.skips.slice(0, 6).map(k => '<tr><td>' + esc(k.c ? k.c.n : (k.p && k.p.name) || '') + '</td><td style="color:#6b7280">' + esc(k.why) + '</td><td>—</td></tr>').join('') + '</table>';
      $('kmlPrev').style.display = 'block';
      $('kmlHint').innerHTML = '对上 <b>' + r.updates.length + '</b> 户，新增 <b>' + r.adds.length + '</b> 个点，跳过 <b>' + r.skips.length + '</b> 个。';
      $('kmlHint').style.display = 'block'; if (!quiet) toast('读到 ' + kmlPts.length + ' 个点', 1800); return r;
    } catch (e) { toast((e && e.message) || '文件读不了', 3600); return null; }
  }
  async function applyKml() {
    const res = kmlRes || await doKmlPreview(true);
    if (!res || (!res.updates.length && !res.adds.length)) return toast('没有可导入的内容');
    undoSnap = JSON.stringify(cleanCs());
    if ($('kmlClr') && $('kmlClr').checked) {
      if (S.cs.length && !confirm('你勾选了「导入前先清空」，将清空当前全部 ' + S.cs.length + ' 户后再导入，确定继续？')) return;
      S.cs = []; S.sel = null; $('kmlClr').checked = false;
      const fresh = C.matchPoints(kmlPts, [], { fromWgs: $('kmlSys').value === 'wgs', overwrite: true });
      for (const a of fresh.adds) S.cs.push(norm({ n: a.n, o: a.o, c: a.c, u: a.u, p: a.p, h: a.h, a: a.a, v: a.v, nt: a.nt, lat: a.lat, lng: a.lng }));
      rebuildIndex(); persist(); close('mKml'); S.filter = 'all'; syncChips(); renderList();
      const lls = S.cs.filter(c => c.lat != null).map(c => [c.lat, c.lng]);
      if (lls.length) M.fitBounds(lls); else M.draw();
      return toast('已清空旧数据并导入 ' + fresh.adds.length + ' 户正式数据！', 4000);
    }
    for (const u of res.updates) { const c = byId(u.id); if (c) { c.lat = u.lat; c.lng = u.lng; } }
    for (const a of res.adds) S.cs.push(norm({ n: a.n, o: a.o, c: a.c, u: a.u, p: a.p, h: a.h, a: a.a, v: a.v, nt: a.nt, lat: a.lat, lng: a.lng }));
    rebuildIndex(); persist(); close('mKml'); S.filter = 'all'; syncChips(); renderList();
    const lls = S.cs.filter(c => c.lat != null).map(c => [c.lat, c.lng]);
    if (lls.length) M.fitBounds(lls); else M.draw();
    toast('导入完成：补上 ' + res.updates.length + ' 户，新增 ' + res.adds.length + ' 个点。偏了 500 米可「更多 → 撤销上次导入」', 5000);
  }
  const download = (name, text, mime) => {
    if (window.AndroidBridge && window.AndroidBridge.saveFile) { window.AndroidBridge.saveFile(name, text, mime || 'text/plain'); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  };
  const stamp = () => { const d = new Date(), p = n => ('0' + n).slice(-2); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()); };

  /* ================= 离线卫星图缓存 & 每日早安天气 ================= */
  async function cacheAreaTiles() {
    if (!M) return;
    const { a, b } = M.getViewBounds(), [la1, ln1] = C.gcj2wgs(a.lat, a.lng), [la2, ln2] = C.gcj2wgs(b.lat, b.lng);
    const minLat = Math.min(la1, la2), maxLat = Math.max(la1, la2), minLng = Math.min(ln1, ln2), maxLng = Math.max(ln1, ln2);
    const srcs = tileDefs().tdt, tasks = [];
    for (let z = 15; z <= 17; z++) {
      const n = 1 << z, x0 = Math.floor(lng2x(minLng) * n), x1 = Math.floor(lng2x(maxLng) * n);
      const y0 = Math.floor(lat2y(maxLat) * n), y1 = Math.floor(lat2y(minLat) * n);
      for (let li = 0; li < srcs.length; li++) for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
        if (tasks.length >= 240) break;
        const [tpl, subs] = srcs[li];
        tasks.push({ key: 'tdt/' + li + '/' + z + '/' + tx + '/' + ty, url: tpl.replace('{s}', subs[(tx + ty) % subs.length]).replace('{z}', z).replace('{x}', tx).replace('{y}', ty) });
      }
    }
    if (!confirm('将缓存当前屏幕范围的离线卫星图（共 ' + tasks.length + ' 张瓦片），山沟没信号也能看清屋顶。\n建议连 Wi-Fi 时点确定开始？')) return;
    let ok = 0;
    for (let i = 0; i < tasks.length; i += 6) {
      await Promise.all(tasks.slice(i, i + 6).map(async it => {
        try {
          if (await tileGet(it.key)) { ok++; return; }
          const r = await fetch(it.url); if (r.ok) { await tilePut(it.key, await r.blob()); ok++; }
        } catch (e) {}
      }));
      toast('正在缓存离线卫星图：' + ok + ' / ' + tasks.length, 4000);
    }
    toast('离线卫星图已缓存 ' + ok + ' 张！没信号也能看清这片屋顶', 3600);
  }

  async function checkMorningWeather(force) {
    const d = new Date(), day = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    if (!force) {
      try { if (localStorage.getItem('metmap.wDay') === day) return; } catch (e) {}
    }
    const la = S.me ? S.me.lat.toFixed(2) : '26.71', ln = S.me ? S.me.lng.toFixed(2) : '112.46';
    try {
      const r = await fetch('https://wttr.in/' + la + ',' + ln + '?format=j1&lang=zh-cn');
      if (!r.ok) return;
      const j = await r.json(), cur = j.current_condition && j.current_condition[0], w0 = j.weather && j.weather[0];
      if (!cur || !w0) return;
      const desc = (cur['lang_zh-cn'] && cur['lang_zh-cn'][0] && cur['lang_zh-cn'][0].value) || (cur.weatherDesc && cur.weatherDesc[0] && cur.weatherDesc[0].value) || '多云';
      const minT = +w0.mintempC, maxT = +w0.maxtempC, nowT = +cur.temp_C, wind = +cur.windspeedKmph || 0;
      let tip = '出门干活顺利！', ico = '🌤️';
      if (/雷|暴/.test(desc)) { ico = '⛈️'; tip = '有雷雨，带好雨衣绝缘靴，注意防雷！'; }
      else if (/雨|阵雨|雪/.test(desc)) { ico = '🌧️'; tip = '今天有雨，带好雨具，攀登表箱注意防滑！'; }
      else if (wind >= 30) { ico = '💨'; tip = '风力较大，高空/拉线作业注意安全！'; }
      else if (maxT >= 35) { ico = '🔥'; tip = '今天高温，带足饮用水注意防暑！'; }
      else if (minT <= 5) { ico = '❄️'; tip = '早晚较冷，注意添衣防冻手！'; }
      else if (/晴/.test(desc)) ico = '☀️';
      const bar = $('wbar');
      if (bar) {
        bar.innerHTML = '<span>' + ico + ' <b>硫市今日天气</b>：' + esc(desc) + '，现 ' + nowT + '°C（' + minT + '~' + maxT + '°C）· ' + tip + '</span><button id="wClose">✕</button>';
        bar.classList.add('on');
        $('wClose').onclick = () => bar.classList.remove('on');
      }
      try { localStorage.setItem('metmap.wDay', day); } catch (e) {}
    } catch (e) { if (force) toast('暂时没查到天气，稍后再试'); }
  }

  function runUpdateCheck(silent) {
    const ab = window.AndroidBridge; if (!ab || !ab.checkUpdate) return;
    const info = JSON.parse(ab.getAppInfo() || '{}');
    const u = info.updUrl || '';
    if (!u) {
      if (silent) return;
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.html,text/html';
      inp.onchange = async () => {
        const f = inp.files && inp.files[0]; if (!f) return;
        toast('正在校验并更新…');
        ab.applyLocalHtml(await f.text(), stamp().slice(0, 8));
      };
      return inp.click();
    }
    if (!silent) {
      $('updTitle').textContent = '正在检查更新…';
      $('updBody').innerHTML = '<div class="tip">正在连接更新服务器，请稍等几秒…</div>';
      $('updGo').style.display = $('updSkip').style.display = 'none';
      open('mUpd');
    }
    window.__onUpd = raw => {
      try {
        const r = JSON.parse(raw);
        if (r.error) {
          if (silent) return;
          $('updTitle').textContent = '没连上更新服务器';
          $('updBody').innerHTML = '<div class="tip">网络有点慢或没信号，过一会儿再点一次就行。<br><small style="color:#6b7280">原因：' + esc(r.error) + '</small></div>';
          return;
        }
        const lines = (Array.isArray(r.notes) ? r.notes : String(r.notes || '优化了使用体验，修了一些小问题').split(/\n|；|;/)).map(s => s.trim()).filter(Boolean);
        const listHtml = '<div style="margin-top:8px;font-weight:600;color:#111">这次改了什么：</div><ul style="margin:6px 0 0;padding-left:18px;line-height:1.8">' +
          lines.map(l => '<li>' + esc(l.replace(/^[•·\-]\s*/, '')) + '</li>').join('') + '</ul>';
        const needApk = !!(r.apkCode && r.apkCode > (info.apkCode || 0) && r.apkUrl);
        const needHtml = !needApk && !!(r.webVer && r.webVer !== info.webVer && r.htmlUrl);
        const newVer = needApk ? String(r.apkName || r.apkCode) : String(r.webVer || '');
        if (needApk || needHtml) {
          let skipped = ''; try { skipped = localStorage.getItem('metmap.skipVer') || ''; } catch (e) {}
          if (silent && skipped === newVer) return;
          $('updTitle').textContent = '发现新版本 v' + newVer;
          $('updBody').innerHTML = '<div class="tip">当前版本：<b>v' + esc(info.webVer || info.apkName || '1.5.3') + '</b> → 最新版本：<b>v' +
            esc(newVer) + '</b><br>' +
            (needApk ? '需要下载新安装包覆盖安装，你的名单和照片都不会丢。' : '不用重新安装软件，点一下几秒就更新好，数据不会丢。') + '</div>' + listHtml;
          const go = $('updGo'), sk = $('updSkip');
          go.textContent = needApk ? '下载并安装新版' : '立即更新';
          go.style.display = 'block';
          sk.style.display = 'block';
          sk.onclick = () => { try { localStorage.setItem('metmap.skipVer', newVer); } catch (e) {} close('mUpd'); toast('已跳过 v' + newVer + '，下次出更新的版本再提醒你', 2400); };
          go.onclick = () => {
            close('mUpd');
            if (needApk) ab.doUpdate('apk', r.apkUrl, r.apkSha256 || '', r.webVer || r.apkName || '');
            else ab.doUpdate('html', r.htmlUrl, r.htmlSha256 || r.sha256 || '', r.webVer);
          };
          if (silent) open('mUpd');
        } else if (!silent) {
          $('updTitle').textContent = '已经是最新版啦';
          $('updBody').innerHTML = '<div class="tip">你现在用的就是最新版 <b>v' + esc(info.webVer || info.apkName || '1.5.3') + '</b>，不用更新。</div>' + listHtml;
        }
      } catch (err) {
        if (!silent) { $('updTitle').textContent = '检查更新失败'; $('updBody').innerHTML = '<div class="tip">更新文件格式不太对，稍后再试。</div>'; }
      }
    };
    ab.checkUpdate(u);
  }
  function renderMore() {
    const mi = (id, t, s) => '<div class="menu-item" data-act="' + id + '"><div>' + t + '<small>' + s + '</small></div><div>›</div></div>';
    const hasApp = !!(window.AndroidBridge && window.AndroidBridge.setSecure);
    const secOn = hasApp && window.AndroidBridge.getSecure();
    const appInfo = (hasApp && window.AndroidBridge.getAppInfo) ? JSON.parse(window.AndroidBridge.getAppInfo() || '{}') : null;
    const mg = t => '<div class="mgrp">' + t + '</div>';
    const lastBak = (() => { try { return localStorage.getItem('metmap.bakAt') || ''; } catch (e) { return ''; } })();
    $('moreBody').innerHTML = '<div class="tip">共 <b>' + S.cs.length + '</b> 户，已定位 <b>' + doneCnt + '</b> 户，待定位 <b>' + (S.cs.length - doneCnt) + '</b> 户。' +
      (lastBak ? ('<br>上次加密备份：<b>' + esc(lastBak) + '</b>') : '<br><span style="color:#b45309">还没备份过，导完正式数据建议点下方「加密备份」存一份到微信收藏</span>') + '</div>' +
      mg('常用工具') + '<div class="mcard">' +
      mi('demoMode', '🎬 演示模式（实时切换）', S.demoMode ? '已开启 · 点此立刻切回你的真实数据' : '已关闭 · 点此加载48户模拟数据演示，不动真实数据') +
      mi('allLogs', '维修流水账汇总', '按时间看全部维修记录，支持导出 Excel/CSV') +
      mi('inkml', '从奥维导入标注（KML）', '把奥维里标好的点搬过来，自动分栏归村') +
      mi('impTbl', '导入用户名单（表格/CSV）', '把内网导出的表格批量导进来') +
      (undoSnap ? mi('undo', '撤销上次导入/删除', '后悔药：回到上次导入或删除之前的样子') : '') +
      mi('weather', '查看今日天气', '硫市镇实时温度与出门作业提醒') +
      mi('cacheMap', '缓存当前区域卫星图（离线用）', '进山沟没信号也能看清这片屋顶') +
      (demoCnt ? mi('demo', '只清掉内置示例数据', demoCnt + ' 户假数据') : '') +
      mi('clr', '一键清空全部演示数据', '清掉全部测试户/待办/维修账与照片，准备导入正式数据') + '</div>' +
      mg('备份与导出') + '<div class="mcard">' +
      mi('bak', '加密备份', '密文，不含照片') + mi('rst', '恢复备份', '会替换当前全部数据') +
      mi('kml', '导出 KML（给奥维用）', '只有已定位的点') + mi('csv', '导出 CSV（明文，慎用）', '能拿 Excel 打开') + '</div>' +
      mg('软件与安全') + '<div class="mcard">' +
      (appInfo ? mi('upd', '一键更新', '当前 v' + (appInfo.webVer || appInfo.apkName || '1.3') + (appInfo.updUrl ? ' · 点此在线检查新版' : ' · 选新版找表地图.html 秒更')) : '') +
      mi('pinToggle', '密码锁保护', S.key ? '已开启（点此关闭）' : '已关闭（点此开启加密锁屏）') +
      (S.key ? mi('lock', '立即上锁', '手机借别人前点一下') + mi('pin', '改密码', '改完记得重新备份') : '') +
      (hasApp ? mi('secure', '防截屏保护', secOn ? '已开启（禁止截屏/录屏）' : '已关闭（允许截屏）') : '') +
      mi('autonext', '绑完自动挑下一个待定位', S.autoNext ? '已开' : '已关') +
      mi('tdt', '天地图影像 key', '已内置默认 key，点此可更换') +
      (appInfo ? mi('updUrl', '设置在线更新网址', appInfo.updUrl ? appInfo.updUrl.slice(0, 32) + (appInfo.updUrl.length > 32 ? '…' : '') : '可选：配好网址后免选文件直接联网更') : '') +
      (appInfo && appInfo.hot ? mi('updReset', '恢复内置版本', '回到安装包自带版本') : '') +
      mi('clrCache', '清理离线卫星图缓存', '释放手机存储空间') +
      mi('clr', '清空全部数据', '不可撤销') + '</div>' +
      '<div class="tip" style="margin-top:8px">数据只存在你这台手机本地，不上传任何服务器。</div>';
  }
  function openMore() { switchTab('more'); }
  async function onMoreClick(e) {
    const it = e.target.closest && e.target.closest('.menu-item'); if (!it) return;
    const act = it.getAttribute('data-act');
    if (act === 'lock') return lockNow();
    if (act === 'demoMode') return toggleDemoMode(!S.demoMode);
    if (act === 'allLogs') return openAllLogs();
    if (act === 'impTbl') { $('impPrev').style.display = 'none'; $('impText').value = ''; parsed = null; return open('mImport'); }
    if (act === 'secure') {
      if (!window.AndroidBridge || !window.AndroidBridge.setSecure) return;
      const next = !window.AndroidBridge.getSecure();
      window.AndroidBridge.setSecure(next); renderMore();
      return toast(next ? '已开启防截屏保护' : '已关闭防截屏，现在可以截屏了', 2200);
    }
    if (act === 'upd') return runUpdateCheck(false);
    if (act === 'updUrl') {
      const ab = window.AndroidBridge; if (!ab || !ab.setUpdUrl) return;
      const info = JSON.parse(ab.getAppInfo() || '{}');
      const inp = prompt('填在线更新网址（version.json 完整链接；留空则点「一键更新」时选本地新版 HTML 更新）', info.updUrl || '');
      if (inp === null) return;
      ab.setUpdUrl(inp.trim()); renderMore();
      return toast(inp.trim() ? '在线更新网址已保存' : '已切回本地文件一键更新');
    }
    if (act === 'updReset') {
      if (confirm('恢复为安装包内置版本？（用户数据不会丢）')) window.AndroidBridge.resetWeb();
      return;
    }
    if (act === 'pinToggle') {
      if (S.key) {
        if (!confirm('关闭密码锁后，打开软件不再需要输密码。\n确定关闭？')) return;
        try { await migratePhotos(S.key, null); } catch (err) { return toast('照片转换失败，未关闭密码锁', 3200); }
        S.key = null; S.salt = null; await persistNow(); renderMore();
        return toast('密码锁已关闭，下次打开免输密码', 2600);
      } else {
        const a = prompt('设置密码（6~16 位数字，请记牢）'); if (a == null) return;
        if (!/^\d{6,16}$/.test(a)) return toast('要 6~16 位数字');
        if (a !== prompt('再输一遍密码')) return toast('两次输入不一样');
        const salt = C.newSalt(), key = await C.deriveKey(a, salt);
        try { await migratePhotos(null, key); } catch (err) { return toast('照片加密失败，未开启密码锁', 3200); }
        S.key = key; S.salt = salt; await persistNow(); renderMore();
        return toast('密码锁已开启，数据已全部加密', 2800);
      }
    }
    if (act === 'autonext') { S.autoNext = !S.autoNext; persist(); return renderMore(); }
    if (act === 'weather') { switchTab('map'); toast('正在查询今日天气…', 1500); return checkMorningWeather(true); }
    if (act === 'cacheMap') { switchTab('map'); return cacheAreaTiles(); }
    if (act === 'clrCache') { if (!confirm('确定清理已缓存的离线卫星图吗？')) return; await tileClear(); return toast('已清理离线地图缓存'); }
    if (act === 'bak') {
      let key = S.key, salt = S.salt;
      if (!key) {
        const pw = prompt('给这份备份设一个密码（6~16 位数字，恢复时要用）');
        if (pw == null) return;
        if (!/^\d{6,16}$/.test(pw)) return toast('要 6~16 位数字');
        salt = C.newSalt(); key = await C.deriveKey(pw, salt);
      }
      const box = await C.seal(key, { cs: cleanCs(), tile: S.tile, jtags: loadTags('metmap.jtags', DEF_JTAGS), ltags: loadTags('metmap.ltags', DEF_LTAGS) });
      download('找表地图_备份_' + stamp() + '.json', JSON.stringify({ app: 'metmap', v: 2, salt, box }), 'application/json');
      try { localStorage.setItem('metmap.bakAt', nowParts().short); } catch (e) {}
      renderMore();
      return toast('已加密备份。恢复到任何手机都要同一个密码', 3600);
    }
    if (act === 'csv') { if (confirm('CSV 是明文（含姓名、电话、地址）。\n确认导出？导完记得删掉。')) { download('台区用户_' + stamp() + '.csv', C.toCsv(S.cs), 'text/csv'); toast('已导出 CSV'); } return; }
    if (act === 'kml') { if (!doneCnt) return toast('还没有定位的户，导出来是空的'); download('台区用户_' + stamp() + '.kml', C.toKml(S.cs, { name: '台区用户' }), 'application/vnd.google-earth.kml+xml'); return toast('已导出 KML（' + doneCnt + ' 个点），可以导进奥维', 3200); }
    if (act === 'inkml') { kmlPts = kmlRes = null; $('kmlPrev').style.display = $('kmlHint').style.display = 'none'; $('kmlFile').value = ''; return open('mKml'); }
    if (act === 'undo') { if (!undoSnap || !confirm('回到上次导入之前的样子？')) return; S.cs = JSON.parse(undoSnap).map(norm); undoSnap = null; S.sel = null; rebuildIndex(); persist(); renderMore(); renderList(); M.draw(); return toast('已撤销'); }
    if (act === 'demo') { clearDemo(); return renderMore(); }
    if (act === 'clr') { if (!confirm('确定清空当前全部 ' + S.cs.length + ' 户（含待办、维修账和照片）？\n清完后即可直接导入你自己的正式数据。')) return; S.cs = []; S.sel = null; undoSnap = null; closePop(); await phClear(); rebuildIndex(); persist(); renderMore(); renderList(); M.draw(); switchTab('users'); return toast('已全部清空，现在可直接导入你的正式数据', 3200); }
    if (act === 'tdt') {
      const k = prompt('更换天地图 key（留空则恢复内置默认 key）', TDT_TK);
      if (k === null) return; TDT_TK = k.trim() || DEF_TDT;
      try { k.trim() ? localStorage.setItem('metmap.tdt', TDT_TK) : localStorage.removeItem('metmap.tdt'); } catch (e) {}
      buildTiles(); return toast('天地图 key 已更新', 2000);
    }
    if (act === 'rst') {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
      inp.onchange = async () => {
        const f = inp.files && inp.files[0]; if (!f) return;
        try {
          const d = JSON.parse(await f.text()); if (!d || !d.box || !d.salt) throw 0;
          const data = await C.unseal(await C.deriveKey(prompt('输入这份备份的密码') || '', d.salt), d.box);
          if (!data || !Array.isArray(data.cs)) throw 0;
          if (!confirm('恢复会替换当前的 ' + S.cs.length + ' 户，继续？')) return;
          if (Array.isArray(data.jtags)) saveTags('metmap.jtags', data.jtags);
          if (Array.isArray(data.ltags)) saveTags('metmap.ltags', data.ltags);
          S.cs = data.cs.map(norm); S.sel = null; rebuildIndex(); persist(); renderMore(); renderList(); M.draw(); toast('恢复了 ' + S.cs.length + ' 户');
        } catch (err) { toast('恢复失败：密码不对或文件不对', 3200); }
      };
      return inp.click();
    }
    if (act === 'pin') {
      const a = prompt('输入新密码（6~16 位数字）'); if (a == null) return;
      if (!/^\d{6,16}$/.test(a)) return toast('要 6~16 位数字');
      if (a !== prompt('再输一遍新密码')) return toast('两次不一样');
      const salt = C.newSalt(), key = await C.deriveKey(a, salt);
      let n = 0;
      try { n = await migratePhotos(S.key, key); } catch (err) { return toast('有照片没能转移，密码没改。先备份再试', 4000); }
      S.key = key; S.salt = salt; await persistNow(); toast('密码已改' + (n ? '，' + n + ' 户照片已换钥匙' : '') + '。建议重新备份', 3600);
    }
  }

  /* ================= 底部导航栏分页 & 启动接线 ================= */
  function syncBatchBar() {
    const bb = $('batchbar'), btn = $('btnBatch');
    if (btn) { btn.textContent = S.batch ? '取消' : '多选'; btn.classList.toggle('on', S.batch); }
    if (!bb) return;
    bb.classList.toggle('on', S.batch && S.tab === 'users');
    const arr = filtered(), allSel = arr.length > 0 && arr.every(c => S.picked.has(c.id));
    if ($('bAll')) $('bAll').textContent = allSel ? '全不选' : '全选(' + arr.length + ')';
    if ($('bCnt')) $('bCnt').textContent = '已选 ' + S.picked.size + ' 户';
    const ls = $('list'); if (ls) ls.style.paddingBottom = (S.batch && S.tab === 'users') ? '108px' : '14px';
  }
  function setBatch(on) {
    S.batch = !!on;
    if (!S.batch) S.picked.clear();
    syncBatchBar(); renderList();
    if (S.batch) toast('已开启多选：点任意用户卡片勾选（可搜索不同人连续多选）', 2600);
  }
  function switchTab(tab) {
    if (S.batch && tab !== 'users') { S.batch = false; S.picked.clear(); }
    S.tab = tab || 'map';
    const app = $('app');
    app.classList.remove('tab-map', 'tab-users', 'tab-jobs', 'tab-more');
    app.classList.add('tab-' + S.tab);
    document.querySelectorAll('#tabbar .tab').forEach(b => b.classList.toggle('on', b.getAttribute('data-tab') === S.tab));
    if (S.tab === 'jobs') { S.filter = 'job'; syncChips(); renderList(); }
    else if (S.tab === 'users') { if (S.filter === 'job') S.filter = 'all'; syncChips(); renderList(); }
    else if (S.tab === 'more') renderMore();
    else if (S.tab === 'map' && M) M.resize();
    syncBatchBar();
  }
  const syncChips = () => document.querySelectorAll('.chip[data-f]').forEach(b => b.classList.toggle('on', b.getAttribute('data-f') === S.filter));
  function enterApp() {
    S.locked = false; $('lock').style.display = 'none'; $('app').classList.remove('hidden');
    if (S.filter === 'job' && !jobCnt) S.filter = 'all';
    initMap(); buildTiles(); syncChips(); switchTab('map'); renderList(); M.resize();
    if (demoCnt) setTimeout(() => toast('示例数据：点底部「用户 → 导入」换成你的名单', 3200), 800);
    // 每天第一次打开自动提醒今日天气
    setTimeout(() => checkMorningWeather(false), 900);
    // 每次打开 App 静默查一次更新：有新版且未被跳过才弹窗，没新版或没网不打扰
    if (!S._updChecked && window.AndroidBridge && window.AndroidBridge.checkUpdate) {
      S._updChecked = true;
      setTimeout(() => runUpdateCheck(true), 1200);
    }
  }
  function bindUI() {
    const q = $('q'); let qt = 0;
    q.oninput = () => {
      S.q = q.value.trim(); $('btnClear').style.display = S.q ? 'block' : 'none';
      if (S.q && S.tab === 'map') switchTab('users');
      clearTimeout(qt); qt = setTimeout(renderList, 60);
    };
    q.onkeydown = e => {
      if (e.key !== 'Enter') return; e.preventDefault(); const arr = filtered();
      if (arr.length === 1) onRowClick(arr[0].id); else if (arr.length > 1) switchTab('users'); else toast('没找到这个人'); q.blur();
    };
    $('btnClear').onclick = () => { q.value = ''; S.q = ''; $('btnClear').style.display = 'none'; renderList(); q.focus(); };
    $('list').onclick = e => {
      if (e.target && e.target.id === 'demoClear') return clearDemo();
      if (e.target && e.target.id === 'emptyAdd') return openDetail(null, { n: S.q });
      if (e.target && e.target.id === 'emptyKml') { kmlPts = kmlRes = null; $('kmlPrev').style.display = $('kmlHint').style.display = 'none'; $('kmlFile').value = ''; return open('mKml'); }
      if (e.target && e.target.id === 'emptyImp') { $('impPrev').style.display = 'none'; $('impText').value = ''; parsed = null; return open('mImport'); }
      if (e.target && e.target.id === 'emptyNew') return openDetail(null, null);
      if (e.target && e.target.id === 'emptyDemo') return toggleDemoMode(true);
      const dnBtn = e.target.closest && e.target.closest('button[data-done]');
      if (dnBtn) { e.stopPropagation(); return openLog(dnBtn.getAttribute('data-done'), true); }
      const jeBtn = e.target.closest && e.target.closest('[data-jedit]');
      if (jeBtn) { e.stopPropagation(); return openJobModal(jeBtn.getAttribute('data-jedit'), true); }
      const lgBtn = e.target.closest && e.target.closest('button[data-log]');
      if (lgBtn) { e.stopPropagation(); return openLog(lgBtn.getAttribute('data-log'), false); }
      const gb = e.target.closest && e.target.closest('[data-gbox]');
      if (gb) {
        const bn = gb.getAttribute('data-gbox');
        if (S.openBoxes.has(bn)) S.openBoxes.delete(bn); else S.openBoxes.add(bn);
        return renderList();
      }
      const gl = e.target.closest && e.target.closest('button[data-gloc]');
      if (gl) {
        e.stopPropagation();
        const bn = gl.getAttribute('data-gloc'), m0 = S.cs.find(x => x.box === bn);
        if (m0) { bindFor(m0.id, null); if (S.bind) S.bind.boxName = bn; $('bindtxt').innerHTML = '给整箱 <b>' + esc(bn) + '</b> 定位置<br><em>已自动对准当前位置，微调后点「就这里」整箱一起落点</em>'; }
        return;
      }
      const gu = e.target.closest && e.target.closest('button[data-gunbox]');
      if (gu) {
        e.stopPropagation();
        const bn = gu.getAttribute('data-gunbox');
        if (!confirm('解散文件夹「' + bn + '」？（只是取消折叠分组，里面的用户、坐标和照片全部保留）')) return;
        for (const x of S.cs) if (x.box === bn) x.box = '';
        S.openBoxes.delete(bn); rebuildIndex(); persist(); renderList();
        return toast('已解散文件夹「' + bn + '」');
      }
      const gc = e.target.closest && e.target.closest('button[data-gcam]');
      if (gc) {
        e.stopPropagation();
        $('camPick').value = ''; $('camPick').dataset.for = ''; $('camPick').dataset.log = ''; $('camPick').dataset.box = gc.getAttribute('data-gcam');
        $('camPick').click(); return;
      }
      if (S.batch) {
        const pr = e.target.closest && e.target.closest('.row[data-id]');
        if (pr) {
          const pid = pr.getAttribute('data-id');
          if (S.picked.has(pid)) S.picked.delete(pid); else S.picked.add(pid);
          syncBatchBar(); renderList();
        }
        return;
      }
      const inBtn = e.target.closest && e.target.closest('[data-info]');
      if (inBtn) { e.stopPropagation(); return openDetail(inBtn.getAttribute('data-info')); }
      const callBtn = e.target.closest && e.target.closest('button[data-call]');
      if (callBtn) { e.stopPropagation(); return window.MM.call(callBtn.getAttribute('data-call')); }
      const jobBtn = e.target.closest && e.target.closest('button[data-job]');
      if (jobBtn) { e.stopPropagation(); return window.MM.toggleJob(jobBtn.getAttribute('data-job')); }
      const goBtn = e.target.closest && e.target.closest('button[data-go]');
      if (goBtn) { e.stopPropagation(); return window.MM.go(goBtn.getAttribute('data-go')); }
      const bdBtn = e.target.closest && e.target.closest('button[data-bind]');
      if (bdBtn) { e.stopPropagation(); return bindFor(bdBtn.getAttribute('data-bind'), null); }
      const jp = e.target.closest && e.target.closest('[data-jump]');
      if (jp) return onRowClick(jp.getAttribute('data-jump'));
      const row = e.target.closest && e.target.closest('.row'); if (row) onRowClick(row.getAttribute('data-id'));
    };
    document.querySelectorAll('#tabbar .tab').forEach(b => b.onclick = () => switchTab(b.getAttribute('data-tab')));
    document.querySelectorAll('.chip[data-f]').forEach(b => b.onclick = () => {
      S.filter = b.getAttribute('data-f');
      if (S.filter === 'job' && S.tab !== 'jobs') return switchTab('jobs');
      syncChips(); persist(); renderList();
    });
    $('btnLayer').onclick = cycleTile; $('btnLoc').onclick = locateMe;
    $('btnBatch').onclick = () => setBatch(!S.batch);
    $('dmExit').onclick = () => toggleDemoMode(false);
    $('bAll').onclick = () => {
      const arr = filtered(), allSel = arr.length > 0 && arr.every(c => S.picked.has(c.id));
      if (allSel) arr.forEach(c => S.picked.delete(c.id)); else arr.forEach(c => S.picked.add(c.id));
      syncBatchBar(); renderList();
    };
    $('bBox').onclick = () => {
      if (S.picked.size < 2) return toast('请至少勾选 2 户合并成表箱文件夹');
      const bn = prompt('给这 ' + S.picked.size + ' 户的集中表箱 / 文件夹起个名字（如：大唐组3号表箱）：', '');
      if (!bn || !bn.trim()) return;
      const name = bn.trim();
      const members = S.cs.filter(c => S.picked.has(c.id));
      for (const c of members) c.box = name;
      S.openBoxes.delete(name);
      rebuildIndex(); persist(); setBatch(false); M.draw();
      if (confirm('已合并成文件夹「' + name + '」（' + members.length + ' 户，默认折叠，点开即可展开）。\n现在立刻去地图给整箱定 1 个统一位置吗？')) {
        bindFor(members[0].id, null);
        if (S.bind) S.bind.boxName = name;
        $('bindtxt').innerHTML = '给整箱 <b>' + esc(name) + '</b> 定位置<br><em>已自动对准当前位置，微调后点「就这里」整箱一起落点</em>';
      } else toast('已合并成「' + name + '」，可点卡片「整箱定位 / 拍整箱照」', 3200);
    };
    $('bHere').onclick = () => {
      if (!S.picked.size) return toast('请先勾选同一表箱/同一栋楼的用户');
      const applyHere = pos => {
        const list = S.cs.filter(c => S.picked.has(c.id));
        if (!confirm('把已选的 ' + list.length + ' 户（同一表箱/屋场）一次性全部定位到你当前所在位置？')) return;
        list.forEach((c, i) => {
          const ang = list.length > 1 ? (2 * PI * i) / list.length : 0, rad = list.length > 1 ? 0.00002 : 0;
          c.lat = +(pos.lat + Math.sin(ang) * rad).toFixed(6);
          c.lng = +(pos.lng + Math.cos(ang) * rad).toFixed(6);
        });
        rebuildIndex(); persist(); setBatch(false); switchTab('map');
        M.setView(pos.lat, pos.lng, Math.max(M.getZoom(), 18)); M.draw();
        toast('已将 ' + list.length + ' 户全部定位到当前表箱位置！', 3200);
      };
      if (S.me) return applyHere(S.me);
      if (!navigator.geolocation) return toast('当前设备不支持定位');
      toast('正在获取你当前位置…', 2000);
      navigator.geolocation.getCurrentPosition(p => {
        const g = C.wgs2gcj(p.coords.latitude, p.coords.longitude);
        S.me = { lat: g[0], lng: g[1], acc: p.coords.accuracy };
        applyHere(S.me);
      }, () => toast('定位失败，请到空旷处再试', 2600), { enableHighAccuracy: true, timeout: 10000 });
    };
    $('bVil').onclick = () => {
      if (!S.picked.size) return toast('请先勾选用户');
      const v = prompt('把已选 ' + S.picked.size + ' 户统一归到哪个台区 / 村？（留空则清空手动分组）', '');
      if (v === null) return;
      for (const c of S.cs) if (S.picked.has(c.id)) c.v = v.trim();
      rebuildIndex(); persist(); setBatch(false); M.draw();
      toast('已修改 ' + (v.trim() ? '台区/村为「' + v.trim() + '」' : '清空手动分组'));
    };
    $('bJob').onclick = () => {
      if (!S.picked.size) return toast('请先勾选用户');
      const m = prompt('把已选 ' + S.picked.size + ' 户批量加入今日待办，可填共同原因（如：片区检修停电，可留空）：', '');
      if (m === null) return;
      const t = nowParts().short;
      for (const c of S.cs) if (S.picked.has(c.id)) { c.td = 1; if (m.trim()) c.tdm = m.trim(); if (!c.tdt) c.tdt = t; }
      rebuildIndex(); persist(); setBatch(false); M.draw();
      toast('已批量加入今日待办');
    };
    $('bUnloc').onclick = () => {
      if (!S.picked.size) return toast('请先勾选用户');
      const n = S.picked.size;
      if (!confirm('只清除已选 ' + n + ' 户的定位坐标，退回「待定位」？（户主档案全部保留）')) return;
      for (const c of S.cs) if (S.picked.has(c.id)) { c.lat = null; c.lng = null; }
      if (S.popId && S.picked.has(S.popId)) closePop();
      rebuildIndex(); persist(); setBatch(false); M.draw();
      toast('已把 ' + n + ' 户退回「待定位」');
    };
    $('bDel').onclick = () => {
      if (!S.picked.size) return toast('请先勾选要删除的用户');
      const n = S.picked.size;
      if (!confirm('确定批量删除已选的 ' + n + ' 户？\n（如果只是点错位置，请点「清定位」退回待定位）')) return;
      undoSnap = JSON.stringify(cleanCs());
      S.cs = S.cs.filter(c => !S.picked.has(c.id));
      if (S.sel && S.picked.has(S.sel)) S.sel = null;
      if (S.popId && S.picked.has(S.popId)) closePop();
      rebuildIndex(); persist(); setBatch(false); M.draw();
      toast('已批量删除 ' + n + ' 户（删错了可去「更多 → 撤销上次导入/删除」找回）', 3800);
    };
    $('btnAdd').onclick = () => openDetail(null, null);
    $('btnImport').onclick = () => { $('impPrev').style.display = $('impSheetWrap').style.display = $('impOwnerWrap').style.display = 'none'; $('impText').value = ''; $('impFile').value = ''; parsed = parsedAll = xlsxBuf = null; open('mImport'); };
    $('impCancel').onclick = () => close('mImport'); $('impParse').onclick = doParse; $('impOk').onclick = doImport;
    $('impOwner').onchange = renderImportPreview;
    $('impSheet').onchange = async () => {
      if (!xlsxBuf) return;
      toast('正在切换工作表…', 1500);
      try { showParsedPreview(await C.parseXlsx(xlsxBuf, $('impSheet').value)); } catch (err) { toast('切换失败'); }
    };
    $('impGoKml').onclick = () => { close('mImport'); kmlPts = kmlRes = null; $('kmlPrev').style.display = $('kmlHint').style.display = 'none'; $('kmlFile').value = ''; open('mKml'); };
    $('impFile').onchange = async e => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      if (/\.xlsx$/i.test(f.name || '')) {
        toast('正在解析 Excel…', 3000);
        try {
          $('impText').value = '';
          xlsxBuf = await f.arrayBuffer();
          let res = await C.parseXlsx(xlsxBuf);
          const sw = $('impSheetWrap'), ss = $('impSheet');
          if (res.sheets && res.sheets.length > 1) {
            // 若文件名包含某个工作表名（如 唐先良.xlsx 里有「唐先良」表），自动切到该工作表
            const base = (f.name || '').replace(/\.xlsx$/i, '');
            const best = res.sheets.find(s => s.name && (base.includes(s.name) || s.name.includes(base)));
            if (best && best.path !== res.sheetPath) res = await C.parseXlsx(xlsxBuf, best.path);
            ss.innerHTML = res.sheets.map(s => '<option value="' + esc(s.path) + '"' + (s.path === res.sheetPath ? ' selected' : '') + '>' + esc(s.name) + '</option>').join('');
            sw.style.display = 'block';
          } else sw.style.display = 'none';
          showParsedPreview(res);
        } catch (err) { toast((err && err.message) || 'Excel 解析失败', 4000); }
        return;
      }
      if (/\.xls$/i.test(f.name || '')) {
        return toast('这是老版 .xls，请用 WPS/Excel 另存为 .xlsx 或 .csv 再导入', 4200);
      }
      if (/\.(kml|kmz|kmzm|ovkml|ovkmz|gpx)$/i.test(f.name || '')) {
        close('mImport');
        try {
          kmlPts = /\.(kmz|kmzm|ovkmz)$/i.test(f.name) ? C.parseAny(await C.unzipKmz(await f.arrayBuffer())) : C.parseAny(await f.text());
          kmlRes = null; $('kmlFile').value = ''; open('mKml'); doKmlPreview(true);
          toast('已自动识别为奥维标注文件', 2200);
        } catch (err) { toast((err && err.message) || '文件读不了', 3200); }
        return;
      }
      f.text().then(t => { $('impText').value = t; doParse(); });
    };
    $('btnBindCancel').onclick = () => { closeBind(); M.draw(); }; $('btnBindOk').onclick = () => confirmBind(false);
    $('btnBindHouse').onclick = () => confirmBind(true);
    $('btnZoomIn').onclick = () => M && M.zoomBy(1); $('btnZoomOut').onclick = () => M && M.zoomBy(-1);
    $('btnEye').onclick = () => {
      S.hidePins = !S.hidePins; $('btnEye').classList.toggle('off', S.hidePins);
      if (S.hidePins) closePop();
      M && M.draw(); toast(S.hidePins ? '已隐藏地图图标，方便看清卫星图' : '已恢复显示全部图标', 1800);
    };
    $('selVillage').onchange = () => { S.village = $('selVillage').value; rebuildIndex(); renderList(); M && M.draw(); };
    $('btnUseMe').onclick = () => {
      if (!S.bind) return;
      const moveHere = () => {
        S.bind.from = null; S.bind.moved = false;
        M.setView(S.me.lat, S.me.lng, Math.max(M.getZoom(), 18));
        const c = byId(S.bind.id);
        $('bindtxt').innerHTML = '给 <b>' + esc(c ? (c.n || '这一户') : '这一户') + '</b> 定位置<br><em>已回到你当前位置（约 ' + Math.round(S.me.acc || 10) + ' 米），可微调后点「就这里」</em>';
        toast('已对准你当前位置，微调后点「就这里」');
      };
      if (S.me) return moveHere();
      if (!navigator.geolocation) return toast('不支持定位');
      toast('正在定位…', 1500);
      navigator.geolocation.getCurrentPosition(p => {
        const g = C.wgs2gcj(p.coords.latitude, p.coords.longitude);
        S.me = { lat: g[0], lng: g[1], acc: p.coords.accuracy };
        moveHere();
      }, () => toast('没拿到定位信号，请直接拖动地图对准'), { enableHighAccuracy: true, timeout: 10000 });
    };
    $('dSave').onclick = () => saveDetail(false); $('dClose').onclick = () => { editDraft = null; revokePh(); close('mDetail'); };
    $('lSave').onclick = saveLogEntry; $('lClose').onclick = () => close('mLog');
    $('lDoneOnly').onclick = () => {
      const c = byId(logId); if (!c) return close('mLog');
      c.td = 0; c.tdm = ''; c.tdt = ''; rebuildIndex(); persist(); renderList(); M.draw(); close('mLog');
      if (S.popId === c.id) openPop(c.id);
      toast('已移出今日待办');
    };
    $('jCancel').onclick = () => close('mJob'); $('jOk').onclick = saveJobModal;
    $('dLocate').onclick = () => {
      const c = saveDetail(true); if (!c) return;
      revokePh(); close('mDetail');
      if (c.lat != null) { S.sel = c.id; switchTab('map'); renderList(); M.flyTo(c.lat, c.lng, Math.max(M.getZoom(), 17), 350); setTimeout(() => openPop(c.id), 360); } else bindFor(c.id, null);
    };
    $('moreBody').onclick = onMoreClick;
    $('updClose').onclick = () => close('mUpd');
    $('kmlCancel').onclick = () => close('mKml'); $('kmlPreview').onclick = () => doKmlPreview(false); $('kmlOk').onclick = applyKml;
    $('kmlFile').onchange = () => { kmlPts = kmlRes = null; doKmlPreview(true); };
    $('kmlSys').onchange = $('kmlOver').onchange = () => { kmlRes = null; if (kmlPts) doKmlPreview(true); };
    $('camPick').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) onPicked(f); };
    $('mZoom').onclick = e => { if (e.target === $('mZoom') || e.target === $('zoomImg')) close('mZoom'); };
    $('zoomSave').onclick = e => {
      e.stopPropagation();
      const src = $('zoomImg').src; if (!src) return;
      const a = document.createElement('a'); a.href = src; a.download = '找表地图_照片_' + stamp() + '.jpg';
      document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 500);
      toast('已保存水印照片');
    };
    document.querySelectorAll('.mask').forEach(m => m.addEventListener('click', e => { if (e.target === m) { if (m.id === 'mUpd') return; if (m.id === 'mDetail') { editDraft = null; revokePh(); } m.classList.remove('on'); } }));
    $('lockBtn').onclick = () => S.setupMode ? setup($('pin').value, $('pin2').value) : unlock($('pin').value);
    $('pin').onkeydown = $('pin2').onkeydown = e => { if (e.key === 'Enter') $('lockBtn').click(); };
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else if (!S.locked && S.key && hiddenAt && Date.now() - hiddenAt > 180000) lockNow(); });
    window.addEventListener('offline', () => toast('没网了：底图会空白，但搜索、记录、定位都还能用', 3600));
  }

  window.MM = {
    call: id => {
      const c = byId(id); if (!c) return;
      const t = telOf(c);
      if (t) { location.href = 'tel:' + t; return; }
      const nv = prompt('给「' + (c.n || '用户') + '」补填联系电话（保存后以后点一下直接拨打）：', '');
      if (!nv || !nv.trim()) return;
      c.p = nv.trim(); rebuildIndex(); persist(); renderList();
      if (S.popId === c.id) openPop(c.id);
      const nt = telOf(c);
      if (nt && confirm('已保存电话 ' + c.p + '，现在立即拨打？')) location.href = 'tel:' + nt;
      else toast('已保存电话：' + c.p);
    },
    go: id => {
      const c = byId(id); if (!c || c.lat == null) return toast('还没定位');
      if (window.AndroidBridge && window.AndroidBridge.openAmap) { window.AndroidBridge.openAmap(c.lat, c.lng, c.n || '用户'); return; }
      window.open('https://uri.amap.com/navigation?to=' + c.lng.toFixed(6) + ',' + c.lat.toFixed(6) + ',' + encodeURIComponent(c.n || '用户') + '&mode=car&policy=1&src=metmap&coordinate=gaode&callnative=1', '_blank');
    },
    toggleJob: id => {
      const c = byId(id); if (!c) return;
      if (c.td) openLog(id, true);
      else openJobModal(id, false);
    },
    logs: id => { closePop(); openLog(id, false); },
    share: id => {
      const c = byId(id); if (!c || c.lat == null) return toast('还没定位');
      const link = 'https://uri.amap.com/navigation?to=' + c.lng.toFixed(6) + ',' + c.lat.toFixed(6) + ',' + encodeURIComponent(c.n || '用户') + '&mode=car&coordinate=gaode&callnative=1';
      const txt = '【找表定位】' + (c.n || '用户') + (c.h ? '（' + c.h + '）' : '') + (c.c ? '\n资产编号：' + c.c : '') + (c.a ? '\n地址：' + c.a : '') + '\n点开直接高德导航：' + link;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => toast('已复制定位，去微信粘贴发同事即可', 2600)).catch(() => prompt('长按全选复制发同事：', txt));
      } else prompt('长按全选复制发同事：', txt);
    },
    edit: id => { closePop(); openDetail(id); }, move: id => { closePop(); bindFor(id, null); }, closePop,
    zoomPh: url => { $('zoomImg').src = url; open('mZoom'); }
  };
  bindUI();
  if (hasVault()) { S.setupMode = false; $('pin').focus(); }
  else {
    const pl = readPlain(); applyLoaded(pl ? pl.data : null);
    if (!pl) persistNow().catch(() => {});
    enterApp();
  }
})();
