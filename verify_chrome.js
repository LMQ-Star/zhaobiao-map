/* 真实 Chrome 手机视口端到端测试 + 2500 户新旧版性能对比压测 (零 npm 依赖) */
const fs = require('fs'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const NEW_HTML = path.join(__dirname, 'dist', '找表地图.html');
const OLD_HTML = String.raw`f:\xwechat_files\wxid_qoa94ocosgo422_35fd\msg\file\2026-12\找表地图.html`;
const CHROME = String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function startServer() {
  return new Promise(res => {
    const srv = http.createServer((req, q) => {
      const f = req.url.startsWith('/old') ? OLD_HTML : NEW_HTML;
      q.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      q.end(fs.readFileSync(f));
    }).listen(0, '127.0.0.1', () => res({ srv, port: srv.address().port }));
  });
}

async function connectCDP(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find(t => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        let seq = 0; const pending = new Map(), listeners = [];
        ws.onmessage = ev => {
          const msg = JSON.parse(ev.data);
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id); pending.delete(msg.id);
            msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
          } else if (msg.method) listeners.forEach(fn => fn(msg));
        };
        const send = (method, params = {}) => new Promise((res, rej) => {
          const id = ++seq; pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
        const ev = async expr => {
          const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description));
          return r.result ? r.result.value : undefined;
        };
        return { ws, send, ev, on: fn => listeners.push(fn) };
      }
    } catch (e) {}
    await sleep(150);
  }
  throw new Error('CDP connect timeout');
}

(async () => {
  const { srv, port } = await startServer();
  const cdpPort = 19222 + Math.floor(Math.random() * 500);
  const userDir = path.join(require('os').tmpdir(), 'mm_chrome_' + Date.now());
  const proc = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDir}`, 'about:blank'
  ], { stdio: 'ignore' });

  const errors = [];
  try {
    const cdp = await connectCDP(cdpPort);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    // 拦截外部瓦片请求避免离线波动，但保留 img src 供断言
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', { urls: ['*://*.is.autonavi.com/*', '*://*.tianditu.gov.cn/*', '*://wttr.in/*'] });
    cdp.on(m => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || ''));
    });

    // 注入 confirm / prompt / geolocation mock
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.confirm = () => true;
        window.prompt = (m) => (m && m.indexOf('天地图') >= 0 ? '' : '123456');
        Object.defineProperty(navigator, 'geolocation', {
          value: { getCurrentPosition(s){ s({ coords:{ latitude:26.9483, longitude:112.3261, accuracy:12 } }); } },
          configurable: true
        });
      `
    });

    /* ========== PART 1: 新版手机视口全流程 E2E ========== */
    console.log('\n=== [A] 真实 Chrome 手机视口 (390x844) 全流程验收 ===');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/new` });
    await sleep(600);

    ok('首次打开免密码直接进入主界面', await cdp.ev(`!app.classList.contains('hidden') && getComputedStyle(lock).display === 'none'`));
    ok('显示 12 户示例数据', await cdp.ev(`list.innerHTML.includes('张春生') && /\\d+ \\/ 12 户已定位/.test(listCount.textContent)`));
    ok('原生 Canvas 地图就绪', await cdp.ev(`!!document.querySelector('#map canvas') && document.querySelector('#map canvas').width > 0`));
    ok('默认天地图影像底图（含内置TK）', await cdp.ev(`btnLayer.textContent.includes('影像') && document.querySelectorAll('#map img[src*="img_w"][src*="68dcb13a157b4056724672180b8b21ea"]').length > 0`));
    // 单手 +/- 缩放 & 小眼睛显隐 & 按村文件夹筛选测试
    const zCheck = await cdp.ev(`(() => { const w0 = document.querySelector('#map img')?.src; btnZoomIn.click(); btnZoomOut.click(); btnEye.click(); const off = btnEye.classList.contains('off'); btnEye.click(); return !!w0 && off && !btnEye.classList.contains('off') && selVillage.options.length > 2; })()`);
    ok('单手缩放、小眼睛显隐与按村文件夹筛选可用', zCheck);

    // 底部 4 Tab 导航栏切换（全屏地图 / 用户 / 待办 / 更多）
    const tabRes = await cdp.ev(`(() => {
      const m0 = app.classList.contains('tab-map') && getComputedStyle(sheet).display === 'none';
      tabUsers.click(); const u1 = app.classList.contains('tab-users') && getComputedStyle(sheet).display === 'flex';
      tabJobs.click(); const j1 = app.classList.contains('tab-jobs') && listTitle.textContent === '今日待办';
      btnMore.click(); const r1 = app.classList.contains('tab-more') && getComputedStyle(pageMore).display === 'flex';
      tabMap.click(); const m1 = app.classList.contains('tab-map') && getComputedStyle(sheet).display === 'none';
      return { m0, u1, j1, r1, m1 };
    })()`);
    ok('底部导航栏 4 大页切换正常且地图全屏无遮挡', tabRes.m0 && tabRes.u1 && tabRes.j1 && tabRes.r1 && tabRes.m1, JSON.stringify(tabRes));

    // 搜索
    await cdp.ev(`q.value='刘'; q.dispatchEvent(new Event('input'));`);
    await sleep(150);
    ok('按姓名搜索命中', await cdp.ev(`list.innerHTML.includes('刘桂英') && /户$/.test(listCount.textContent)`));
    await cdp.ev(`q.value='4304210002345671'; q.dispatchEvent(new Event('input'));`);
    await sleep(150);
    ok('按资产编号搜索命中', await cdp.ev(`list.innerHTML.includes('张春生')`));
    await cdp.ev(`btnClear.click();`);
    await sleep(100);

    // 筛选
    await cdp.ev(`document.querySelector('.chip[data-f="todo"]').click();`);
    await sleep(100);
    ok('待定位筛选生效', await cdp.ev(`listTitle.textContent === '待定位' && document.querySelectorAll('#list .row').length === 5`));
    await cdp.ev(`document.querySelector('.chip[data-f="all"]').click();`);

    // 十字准星绑定位置
    const todoId = await cdp.ev(`document.querySelector('#list .row').getAttribute('data-id')`);
    await cdp.ev(`MM.move(${JSON.stringify(todoId)})`);
    await sleep(150);
    ok('进入绑定模式出现准星与工具条', await cdp.ev(`crosshair.classList.contains('on') && bindbar.classList.contains('on')`));
    await cdp.ev(`btnBindOk.click()`);
    await sleep(300);
    ok('确认绑定后收起并弹出浮层', await cdp.ev(`!bindbar.classList.contains('on') && pop.classList.contains('on')`));

    // GPS 定位 + 排序
    await cdp.ev(`btnLoc.click()`);
    await sleep(450);
    ok('GPS 定位成功且显示距离', await cdp.ev(`list.innerHTML.includes('公里') || list.innerHTML.includes('米')`));

    // 切底图（天地图影像 ↔ 天地图矢量路网）
    await cdp.ev(`btnLayer.click()`);
    await sleep(150);
    ok('底图切换至天地图矢量路网', await cdp.ev(`btnLayer.textContent.includes('路网') && document.querySelectorAll('#map img[src*="vec_w"]').length > 0`));

    // 高德 App 直连 & 防截屏 & 软件内自动更新验证
    const navApp = await cdp.ev(`(() => {
      let hit=null;
      window.AndroidBridge={
        openAmap:(la,ln,nm)=>{hit={la,ln,nm}},
        getSecure:()=>false, setSecure:v=>{window._sec=v},
        getAppInfo:()=>JSON.stringify({apkCode:3,apkName:'1.2',webVer:'1.2',updUrl:'https://example.com/version.json',hot:false}),
        setUpdUrl:()=>{},
        checkUpdate:()=>{ setTimeout(()=>window.__onUpd(JSON.stringify({webVer:'1.3',notes:'测试新版',htmlUrl:'https://example.com/app.html',htmlSha256:'abc'})), 20); },
        doUpdate:(t,u,s,v)=>{ window._upd={t,u,s,v}; }
      };
      MM.go(${JSON.stringify(todoId)}); return hit;
    })()`);
    ok('APK 内点导航直连高德 App 接口', !!(navApp && isFinite(navApp.la) && isFinite(navApp.ln)), JSON.stringify(navApp));

    // 防截屏开关 + 检查更新验证
    await cdp.ev(`btnMore.click();`);
    await sleep(100);
    ok('更多菜单显示防截屏开关与一键更新', await cdp.ev(`moreBody.innerHTML.includes('防截屏保护') && moreBody.innerHTML.includes('一键更新')`));
    await cdp.ev(`document.querySelector('[data-act="secure"]').click();`);
    await sleep(100);
    ok('点击防截屏开关可切换开启', await cdp.ev(`window._sec === true`));
    await cdp.ev(`document.querySelector('[data-act="upd"]').click();`);
    await sleep(200);
    ok('更新弹窗含「此版不提醒」且触发热更新', await cdp.ev(`mUpd.classList.contains('on') && getComputedStyle(updSkip).display !== 'none' && updBody.textContent.includes('测试新版') && (updGo.click(), window._upd && window._upd.t === 'html' && window._upd.v === '1.3')`));
    await cdp.ev(`tabMap.click(); delete window.AndroidBridge;`);

    // 同大屋一键批量定位验证（示例数据「东冲」有 2 户未定位：陈小平、阳玉兰）
    const houseRes = await cdp.ev(`(() => {
      tabUsers.click();
      const row = Array.from(document.querySelectorAll('#list .row')).find(r => r.textContent.includes('陈小平'));
      if (!row) return { ok: false };
      row.querySelector('button[data-bind]').click();
      const vis = getComputedStyle(btnBindHouse).display !== 'none';
      const txt = btnBindHouse.textContent;
      btnBindHouse.click();
      return { ok: vis && txt.includes('2户'), txt, done: listCount.textContent };
    })()`);
    await sleep(250);
    ok('同大屋一键批量定位（东冲 2 户一次定完）', houseRes.ok && houseRes.done.includes('9 / 12'), JSON.stringify(houseRes));

    // 个人资料弹窗：点列表户名直接打开改名 + 点定位栏直接进地图选点
    const editFlow = await cdp.ev(`(() => {
      tabUsers.click();
      const row = Array.from(document.querySelectorAll('#list .row')).find(r => r.textContent.includes('张春生'));
      if (!row) return { ok: false };
      row.querySelector('.row-top').click();
      const opened = mDetail.classList.contains('on') && document.getElementById('e_n').value === '张春生';
      document.getElementById('dLocPick').click();
      const picked = !mDetail.classList.contains('on') && crosshair.classList.contains('on');
      btnBindCancel.click();
      return { ok: opened && picked, opened, picked };
    })()`);
    ok('点列表户名直接打开资料改名，点定位栏直接进地图选点', editFlow.ok, JSON.stringify(editFlow));

    // 演示模式实时切换（零污染真实数据）
    const dmRes = await cdp.ev(`(() => {
      const before = document.querySelectorAll('#list .row').length;
      btnMore.click();
      document.querySelector('[data-act="demoMode"]').click();
      const onBar = dmbar.classList.contains('on');
      tabUsers.click();
      const demoCntNow = document.querySelectorAll('#list .row').length;
      dmExit.click();
      const offBar = !dmbar.classList.contains('on');
      const after = document.querySelectorAll('#list .row').length;
      return { before, onBar, demoCntNow, offBar, after };
    })()`);
    ok('演示模式可实时切换且退出后完整还原真实数据', dmRes.onBar && dmRes.demoCntNow === 48 && dmRes.offBar && dmRes.after === dmRes.before, JSON.stringify(dmRes));

    // 批量多选：全选 / 批量改村 / 取消多选
    const batchRes = await cdp.ev(`(() => {
      tabUsers.click();
      btnBatch.click();
      const barOn = batchbar.classList.contains('on');
      bAll.click();
      const cntTxt = bCnt.textContent;
      const _p = window.prompt; window.prompt = () => '批量测试村';
      bVil.click();
      window.prompt = _p;
      const hasVil = Array.from(selVillage.options).some(o => o.value === '批量测试村');
      return { barOn, cntTxt, hasVil };
    })()`);
    ok('支持多选/一键全选与批量改村', batchRes.barOn && batchRes.cntTxt.includes('12') && batchRes.hasVil, JSON.stringify(batchRes));

    // 多选合并成表箱文件夹 → 默认折叠 → 点开才展开 → 解散还原
    const boxRes = await cdp.ev(`(() => {
      tabUsers.click();
      btnBatch.click();
      document.querySelectorAll('#list [data-pick]')[0].click();
      document.querySelectorAll('#list [data-pick]')[1].click();
      const _p = window.prompt, _c = window.confirm;
      window.prompt = () => '3号集中表箱'; window.confirm = () => false;
      bBox.click();
      window.prompt = _p; window.confirm = _c;
      const collapsed = !!document.querySelector('.gbox') && !document.querySelector('.gbox-body');
      document.querySelector('[data-gbox]').click();
      const expanded = !!document.querySelector('.gbox-body') && document.querySelectorAll('.gbox-body .row').length === 2;
      window.confirm = () => true;
      document.querySelector('[data-gunbox]').click();
      window.confirm = _c;
      const dissolved = !document.querySelector('.gbox');
      return { collapsed, expanded, dissolved };
    })()`);
    ok('多选合并成表箱文件夹（默认折叠，点开才展开，可解散）', boxRes.collapsed && boxRes.expanded && boxRes.dissolved, JSON.stringify(boxRes));

    // 新建档案闭环：点新建→取消不留空户→新建填名后直接点「去地图选位置」标点，名字不丢失→删掉测试户
    const newFlow = await cdp.ev(`(() => {
      tabUsers.click();
      const c0 = document.querySelectorAll('#list .row').length;
      btnAdd.click(); dClose.click();
      const noGhost = document.querySelectorAll('#list .row').length === c0;
      btnAdd.click();
      document.getElementById('e_n').value = '赵六新户';
      document.getElementById('e_p').value = '13900001234';
      dLocate.click();
      const kept = bindtxt.textContent.includes('赵六新户') && crosshair.classList.contains('on');
      btnBindOk.click();
      return { noGhost, kept };
    })()`);
    await sleep(300);
    ok('新建档案取消不留空户，填名后直接点去这里名字不丢失', newFlow.noGhost && newFlow.kept && await cdp.ev(`pop.textContent.includes('赵六新户')`), JSON.stringify(newFlow));
    await cdp.ev(`(() => { const r = Array.from(document.querySelectorAll('#list .row')).find(x => x.textContent.includes('赵六新户')); if (r) { MM.edit(r.getAttribute('data-id')); dDel.click(); } })()`);
    await sleep(150);

    // 完整报修闭环：加待办填问题 → 待办页看问题/改问题 → 修完结单自动记入独立维修流水账 → 个人资料与维修账彻底分离
    await cdp.ev(`MM.toggleJob(${JSON.stringify(todoId)})`);
    await sleep(100);
    ok('加入待办弹出报修问题填写框', await cdp.ev(`mJob.classList.contains('on') && !!document.getElementById('jNote') && !!jTags.querySelector('.qtag-add') && !!jTags.querySelector('.qtag-x')`));
    await cdp.ev(`(() => { const _p = window.prompt; window.prompt = () => '农排抽水'; jTags.querySelector('.qtag-add').click(); window.prompt = _p; })()`);
    ok('报修快捷标签支持自定义新增并需确认才删除', await cdp.ev(`(() => {
      const added = jTags.textContent.includes('农排抽水');
      const _c = window.confirm;
      window.confirm = () => false; jTags.querySelector('.qtag-x').click();
      const keptOnCancel = jTags.textContent.includes('跳闸合不上');
      window.confirm = () => true; jTags.querySelector('.qtag-x').click();
      const delOnOk = !jTags.textContent.includes('跳闸合不上');
      window.confirm = _c;
      return added && keptOnCancel && delOnOk;
    })()`));
    await cdp.ev(`jNote.value='总开关合不上'; jOk.click();`);
    await sleep(120);
    ok('加入待办后底部角标与待办卡片显示报修问题与电话按钮', await cdp.ev(`tabJobBadge.textContent === '1' && (tabJobs.click(), list.innerHTML.includes('总开关合不上') && list.innerHTML.includes('改问题') && list.innerHTML.includes('修完结单') && !!list.querySelector('button[data-call]'))`));
    await cdp.ev(`document.querySelector('#list button[data-done]').click();`);
    await sleep(150);
    ok('点修完结单打开独立维修流水账（带默认日期/时间与问题预填）', await cdp.ev(`mLog.classList.contains('on') && /^\\d{4}-\\d{2}-\\d{2}$/.test(logDate.value) && /^\\d{2}:\\d{2}$/.test(logTime.value) && logInp.value.includes('总开关合不上')`));
    await cdp.ev(`logInp.value='总开关合不上，已换63A空开'; lSave.click();`);
    await sleep(150);
    ok('结单后自动记入维修账并移出今日待办', await cdp.ev(`!mLog.classList.contains('on') && !tabJobBadge.classList.contains('on')`));
    await cdp.ev(`MM.logs(${JSON.stringify(todoId)})`);
    await sleep(150);
    ok('维修流水账保留工作时间、处理总结与拍照按钮', await cdp.ev(`logBox.textContent.includes('已换63A空开') && !!document.querySelector('#logBox button[data-lp]')`));
    await cdp.ev(`lClose.click(); MM.edit(${JSON.stringify(todoId)});`);
    await sleep(150);
    ok('个人资料弹窗与维修流水账彻底分离', await cdp.ev(`mDetail.classList.contains('on') && !!dBody.querySelector('#chkWm') && !dBody.querySelector('#logInp') && document.getElementById('dqLog').textContent.includes('1')`));
    await cdp.ev(`document.getElementById('e_nt').value='表箱在墙角，狗凶，有光伏'; dSave.click();`);
    await sleep(150);
    ok('保存个人资料关闭', await cdp.ev(`!mDetail.classList.contains('on')`));

    // 在设置里开启密码锁 → 上锁 → 错密码 → 对密码 → 关闭密码锁
    await cdp.ev(`btnMore.click();`);
    await sleep(100);
    ok('更多页面完整无 undefined', await cdp.ev(`app.classList.contains('tab-more') && moreBody.innerHTML.includes('KML') && !moreBody.innerHTML.includes('undefined')`));
    await cdp.ev(`document.querySelector('[data-act="pinToggle"]').click();`);
    await sleep(1000);
    ok('在设置里成功开启密码锁', await cdp.ev(`moreBody.innerHTML.includes('立即上锁') && !!localStorage.getItem('metmap.v2')`));
    await cdp.ev(`document.querySelector('[data-act="lock"]').click();`);
    await sleep(600);
    ok('立即上锁成功', await cdp.ev(`getComputedStyle(lock).display !== 'none' && app.classList.contains('hidden')`));
    await cdp.ev(`pin.value='999999'; lockBtn.click();`);
    await sleep(700);
    ok('错密码拒绝解锁', await cdp.ev(`lockMsg.textContent.includes('不对') && app.classList.contains('hidden')`));
    await cdp.ev(`pin.value='123456'; lockBtn.click();`);
    await sleep(1200);
    ok('正确密码解锁且数据保留', await cdp.ev(`!app.classList.contains('hidden') && list.innerHTML.includes('张春生')`));
    await cdp.ev(`btnMore.click();`);
    await sleep(100);
    await cdp.ev(`document.querySelector('[data-act="pinToggle"]').click();`);
    await sleep(400);
    ok('在设置里可关闭密码锁切回免密', await cdp.ev(`!localStorage.getItem('metmap.v2') && !!localStorage.getItem('metmap.plain')`));
    await cdp.ev(`tabUsers.click();`);

    // 奥维 KML 导入 & 覆盖 & 撤销
    await cdp.ev(`(() => {
      const kml = '<kml><Document><Placemark><name>罗厚德</name><description>资产编号: 4304210002345671</description><Point><coordinates>112.47332,26.65721,0</coordinates></Point></Placemark><Placemark><name>4304210002345682 刘桂英</name><description>4304210002345682</description><Point><coordinates>112.47341,26.65728,0</coordinates></Point></Placemark><Placemark><name>没编号的人</name><description>新增点</description><Point><coordinates>112.474,26.658,0</coordinates></Point></Placemark></Document></kml>';
      const dt = new DataTransfer(); dt.items.add(new File([kml], '奥维导出.ovkml', { type: 'text/xml' }));
      kmlFile.files = dt.files; kmlFile.dispatchEvent(new Event('change'));
    })()`);
    await sleep(300);
    ok('KML 预览默认不覆盖已有位置', await cdp.ev(`kmlHint.textContent.includes('对上 0 户')`));
    await cdp.ev(`kmlOver.checked=true; kmlOver.dispatchEvent(new Event('change'));`);
    await sleep(200);
    ok('KML 勾选覆盖后匹配 2 户且标注点名冲突', await cdp.ev(`kmlHint.textContent.includes('对上 2 户') && kmlPrev.innerHTML.includes('点名是')`));
    await cdp.ev(`kmlOk.click();`);
    await sleep(300);
    ok('KML 导入成功并出现撤销菜单', await cdp.ev(`!mKml.classList.contains('on') && (btnMore.click(), moreBody.innerHTML.includes('撤销上次导入'))`));
    await cdp.ev(`document.querySelector('[data-act="undo"]').click();`);
    await sleep(200);

    // 一键清示例
    await cdp.ev(`demoClear.click();`);
    await sleep(200);
    ok('示例数据一键清空', await cdp.ev(`!list.innerHTML.includes('demoClear') && !listCount.textContent.includes('含示例')`));
    ok('E2E 全程零 JS 报错', errors.length === 0, errors.join(' | '));

    /* ========== PART 2: 2500 户真实 Chrome 性能对比压测 ========== */
    console.log('\n=== [B] 2500 户真实 Chrome 性能对比（旧版 Leaflet vs 新版原生 Canvas） ===');
    async function bench(urlPath, label) {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}${urlPath}` });
      await sleep(500);
      await cdp.ev(`localStorage.clear();`);
      const tLoad0 = performance.now();
      await cdp.send('Page.reload');
      await sleep(400);
      await cdp.ev(`if (getComputedStyle(lock).display !== 'none') { pin.value='123456'; pin2.value='123456'; lockBtn.click(); }`);
      await sleep(1100);
      // 构造 2500 户名单并执行导入 + 定位 + 20 次搜索 + 20 次选中/地图重绘
      const r = await cdp.ev(`(async () => {
        const lines = [];
        for (let i = 0; i < 2500; i++) {
          lines.push('43042100' + String(i).padStart(8, '0') + '\\t户主' + i + '\\t100' + String(i).padStart(7, '0') + '\\t1387370' + String(i % 10000).padStart(4, '0') + '\\t大屋' + (i % 120) + '屋\\t硫市镇' + (i % 30) + '村' + (i % 10) + '组');
        }
        btnImport.click();
        impText.value = lines.join('\\n');
        const tImp0 = performance.now();
        impOk.click();
        const tImp = performance.now() - tImp0;

        // 给全部 2500 户通过 KML 补上坐标（模拟全定位完成态）
        const pms = [];
        for (let i = 0; i < 2500; i++) {
          const la = (26.64 + (i % 50) * 0.0007).toFixed(6), ln = (112.45 + Math.floor(i / 50) * 0.0007).toFixed(6);
          pms.push('<Placemark><name>户主' + i + '</name><description>43042100' + String(i).padStart(8, '0') + '</description><Point><coordinates>' + ln + ',' + la + ',0</coordinates></Point></Placemark>');
        }
        const kml = '<kml><Document>' + pms.join('') + '</Document></kml>';
        const dt = new DataTransfer(); dt.items.add(new File([kml], 'all2500.kml'));
        kmlFile.files = dt.files; kmlFile.dispatchEvent(new Event('change'));
        await new Promise(r => setTimeout(r, 200));
        const tKml0 = performance.now();
        kmlOk.click();
        await new Promise(r => setTimeout(r, 50));
        const tKml = performance.now() - tKml0;

        // 开启 GPS（触发按距离排序）
        btnLoc.click();
        await new Promise(r => setTimeout(r, 100));

        // 20 次搜索 + 渲染列表
        const terms = ['户主12', '大屋5', '4304210000001234', '13873700088', '户主2499'];
        const tSea0 = performance.now();
        for (let i = 0; i < 20; i++) {
          q.value = terms[i % terms.length];
          q.dispatchEvent(new Event('input'));
          await new Promise(r => setTimeout(r, 15));
        }
        q.value = ''; q.dispatchEvent(new Event('input'));
        await new Promise(r => setTimeout(r, 130));
        const tSea = performance.now() - tSea0;

        // 15 次切换选中用户（触发列表 + 地图全量重绘）
        const ids = Array.from(document.querySelectorAll('#list .row')).slice(0, 15).map(e => e.getAttribute('data-id'));
        const tRen0 = performance.now();
        for (const id of ids) {
          document.querySelector('.row[data-id="' + id + '"]')?.click();
          await new Promise(r => requestAnimationFrame(r));
        }
        const tRen = performance.now() - tRen0;

        // 额外测纯搜索+渲染（不带 debounce sleep）
        const tFilter0 = performance.now();
        for (let i = 0; i < 10; i++) {
          document.querySelector('.chip[data-f="done"]').click();
          document.querySelector('.chip[data-f="all"]').click();
        }
        const tFilter = performance.now() - tFilter0;

        return { tImp: +tImp.toFixed(1), tKml: +tKml.toFixed(1), tSea: +tSea.toFixed(1), tRen: +tRen.toFixed(1), tFilter: +tFilter.toFixed(1) };
      })()`);
      console.log(`  [${label}] 导入2500户=${r.tImp}ms | KML2500点=${r.tKml}ms | 20次筛选重绘=${r.tFilter}ms | 15次点选重绘=${r.tRen}ms`);
      return r;
    }

    const oldB = await bench('/old', '旧版 Leaflet 246KB');
    const newB = await bench('/new', '新版原生Canvas 79KB');
    const spImp = (oldB.tImp / Math.max(0.1, newB.tImp)).toFixed(1);
    const spFil = (oldB.tFilter / Math.max(0.1, newB.tFilter)).toFixed(1);
    const spRen = (oldB.tRen / Math.max(0.1, newB.tRen)).toFixed(1);
    console.log(`\n  🚀 提速倍率：导入合并 ${spImp}x | 2500户筛选+地图重绘 ${spFil}x | 2500户点选重绘 ${spRen}x`);
    ok('2500 户筛选+重绘速度提升 >= 10x', oldB.tFilter / Math.max(0.1, newB.tFilter) >= 10, spFil + 'x');
    ok('最终结果无报错', errors.length === 0, errors.join(' | '));

    console.log(`\n总计：${pass} 通过，${fail} 失败\n`);
    cdp.ws.close();
  } finally {
    proc.kill(); srv.close();
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
