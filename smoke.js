/* 冒烟测试：用 jsdom 把真正的 HTML 跑起来，点一遍主流程，看有没有报错。
   node smoke.js */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { webcrypto } = require('crypto');

const html = fs.readFileSync(path.join(__dirname, 'dist/找表地图.html'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 假 2D 上下文：Leaflet 只在 canvas 上画线画圆，调用什么就返回什么 */
function fakeCtx() {
  const noop = () => {};
  const ctx = new Proxy({}, {
    get(t, k) {
      if (k === 'canvas') return { width: 300, height: 300 };
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'createLinearGradient' || k === 'createPattern')
        return () => ({ addColorStop: noop });
      return typeof k === 'string' ? (t[k] !== undefined ? t[k] : noop) : noop;
    },
    set(t, k, v) { t[k] = v; return true; }
  });
  return ctx;
}

(async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.message || e)));
  vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://127.0.0.1:8765/找表地图.html',
    virtualConsole: vc,
    beforeParse(win) {
      Object.defineProperty(win, 'crypto', { value: webcrypto, configurable: true });
      win.HTMLCanvasElement.prototype.getContext = function () { return fakeCtx(); };
      win.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new win.Blob(['x'], { type: 'image/jpeg' })); };
      win.URL.createObjectURL = () => 'blob:fake';
      win.URL.revokeObjectURL = () => {};
      win.confirm = () => true;
      win.prompt = () => '123456';
      win.navigator.geolocation = {
        getCurrentPosition(s) {
          s({ coords: { latitude: 26.9483, longitude: 112.3261, accuracy: 12 } });
        }
      };
    }
  });

  const win = dom.window, doc = win.document;
  const $ = id => doc.getElementById(id);
  /* jsdom 没有布局，Leaflet 会以为地图是 0x0 → getCenter 变 NaN。这里给个手机尺寸。 */
  const mapEl = $('map');
  Object.defineProperty(mapEl, 'clientWidth', { value: 390 });
  Object.defineProperty(mapEl, 'clientHeight', { value: 780 });
  mapEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 390, bottom: 780, width: 390, height: 780, x: 0, y: 0 });
  Object.defineProperty(win, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 780, configurable: true });
  await sleep(400);

  console.log('\n[1] 首次打开');
  ok('锁屏显示', win.getComputedStyle($('lock')).display !== 'none');
  ok('要求设两次密码', $('pin2').style.display === 'block');
  ok('主界面隐藏', $('app').classList.contains('hidden'));
  ok('没有 JS 报错', errors.length === 0, errors[0]);

  console.log('\n[2] 密码太短被拦');
  $('pin').value = '123';
  $('pin2').value = '123';
  $('lockBtn').click();
  await sleep(200);
  ok('提示密码不够长', $('lockMsg').textContent.indexOf('6') >= 0, $('lockMsg').textContent);
  ok('仍然停在锁屏', win.getComputedStyle($('lock')).display !== 'none');

  console.log('\n[3] 两次不一致被拦');
  $('pin').value = '123456';
  $('pin2').value = '123457';
  $('lockBtn').click();
  await sleep(200);
  ok('提示两次不一致', $('lockMsg').textContent.indexOf('不一样') >= 0, $('lockMsg').textContent);

  console.log('\n[4] 正常设置密码进入');
  $('pin').value = '123456';
  $('pin2').value = '123456';
  $('lockBtn').click();
  await sleep(1500);
  ok('进入主界面', !$('app').classList.contains('hidden'));
  ok('锁屏消失', win.getComputedStyle($('lock')).display === 'none');
  ok('列表渲染出示例数据', $('list').innerHTML.indexOf('张春生') >= 0, $('list').innerHTML.slice(0, 80));
  ok('统计显示已定位户数', /\d+ \/ 12 户已定位/.test($('listCount').textContent), $('listCount').textContent);
  ok('地图初始化了', !!$('map').querySelector('.leaflet-pane'), '没找到 leaflet 容器');
  ok('瓦片是高德的', html.indexOf('webrd0{s}.is.autonavi.com') > 0);
  ok('没有 JS 报错', errors.length === 0, errors[0]);
  ok('默认就是卫星底图', $('btnLayer').textContent.indexOf('卫星') >= 0, $('btnLayer').textContent);
  ok('确实加载了卫星瓦片', doc.querySelectorAll('img[src*="style=6"]').length > 0,
     doc.querySelectorAll('#map img').length + ' 张瓦片');
  ok('没有加载路网底图', doc.querySelectorAll('img[src*="webrd"]').length === 0);

  console.log('\n[4.5] 底部面板拖动');
  const sheetEl = $('sheet');
  const hasPointer = !!win.PointerEvent;
  function pev(type, y) {
    const e = new win.Event(type, { bubbles: true, cancelable: true });
    if (hasPointer) { e.clientY = y; e.clientX = 100; e.pointerId = 1; }
    else e.touches = [{ clientY: y, clientX: 100 }];
    return e;
  }
  const downEv = hasPointer ? 'pointerdown' : 'touchstart';
  const moveEv = hasPointer ? 'pointermove' : 'touchmove';
  const upEv = hasPointer ? 'pointerup' : 'touchend';
  sheetEl.style.height = '343px';   // 相当于 44vh
  const before = 343;
  $('grip').dispatchEvent(pev(downEv, 600));
  win.dispatchEvent(Object.assign(pev(moveEv, 400), {}));
  win.dispatchEvent(pev(upEv, 400));
  await sleep(320);
  const after = parseInt(sheetEl.style.height);
  ok('拖动后高度变了', after > 0 && after !== before, '之前 ' + before + ' 之后 ' + after);
  ok('拖动后地图可视区域记录同步', doc.documentElement.style.getPropertyValue('--sheet-h').indexOf('px') > 0,
     doc.documentElement.style.getPropertyValue('--sheet-h'));
  ok('往上拖会吸到更高一档', after >= 600, after + 'px');

  console.log('\n[5] 搜索');
  $('q').value = '刘';
  $('q').dispatchEvent(new win.Event('input'));
  await sleep(300);
  ok('搜到含"刘"的用户', $('list').innerHTML.indexOf('刘') >= 0);
  ok('搜索时统计变成结果数', /户$/.test($('listCount').textContent), $('listCount').textContent);
  $('q').value = '4304210002345671';
  $('q').dispatchEvent(new win.Event('input'));
  await sleep(300);
  ok('能按资产编号搜', $('list').innerHTML.indexOf('张春生') >= 0);
  $('q').value = '';
  $('q').dispatchEvent(new win.Event('input'));
  await sleep(300);

  console.log('\n[6] 筛选');
  const chips = doc.querySelectorAll('.chip[data-f]');
  chips[1].click();
  await sleep(200);
  ok('待定位筛选生效', $('listTitle').textContent === '待定位', $('listTitle').textContent);
  const rows = doc.querySelectorAll('#list .row');
  ok('待定位只剩没坐标的', rows.length > 0 && $('list').innerHTML.indexOf('待定位') >= 0, rows.length + ' 行');
  chips[0].click();
  await sleep(200);

  console.log('\n[7] 给一个没定位的用户打点');
  const todo = win.eval(`(function(){
     var el=document.querySelector('#list .row');
     return el?el.getAttribute('data-id'):null;
  })()`);
  ok('拿到用户 id', !!todo);
  win.MM.move(todo);
  await sleep(300);
  ok('出现十字准星', $('crosshair').classList.contains('on'));
  ok('出现绑定工具条', $('bindbar').classList.contains('on'));
  ok('工具条写了户名', $('bindtxt').textContent.length > 4, $('bindtxt').textContent);
  $('btnBindOk').click();
  await sleep(600);
  ok('绑定后工具条收起', !$('bindbar').classList.contains('on'));
  ok('该户变成已定位', $('list').innerHTML.indexOf('张春生') >= 0);

  console.log('\n[8] 我的位置');
  $('btnLoc').click();
  await sleep(500);
  ok('定位后没有报错', errors.length === 0, errors[0]);

  console.log('\n[9] 图源切换');
  $('btnLayer').click();
  await sleep(200);
  ok('切到卫星图', $('btnLayer').textContent.indexOf('路网') >= 0, $('btnLayer').textContent);

  console.log('\n[10] 详情弹窗');
  win.MM.edit(todo);
  await sleep(300);
  ok('详情打开', $('mDetail').classList.contains('on'));
  ok('详情里有资产编号输入框', !!$('e_c'));
  $('e_nt').value = '表箱在墙角，狗凶';
  $('dSave').click();
  await sleep(300);
  ok('保存后关闭', !$('mDetail').classList.contains('on'));

  console.log('\n[11] 更多菜单');
  $('btnMore').click();
  await sleep(200);
  ok('菜单打开', $('mMore').classList.contains('on'));
  ok('菜单有 KML 导出', $('moreBody').innerHTML.indexOf('KML') >= 0);
  ok('菜单有加密备份', $('moreBody').innerHTML.indexOf('加密备份') >= 0);
  ok('菜单没漏项（无 undefined）', $('moreBody').innerHTML.indexOf('undefined') < 0);

  console.log('\n[12] 上锁 → 用错密码 → 用对密码');
  await win.eval(`(async function(){ var it=document.querySelector('[data-act="lock"]'); it.click(); })()`);
  await sleep(800);
  ok('锁上了', win.getComputedStyle($('lock')).display !== 'none');
  ok('主界面隐藏了', $('app').classList.contains('hidden'));
  $('pin').value = '999999';
  $('lockBtn').click();
  await sleep(900);
  ok('错密码进不去', win.getComputedStyle($('lock')).display !== 'none');
  ok('提示密码不对', $('lockMsg').textContent.indexOf('不对') >= 0, $('lockMsg').textContent);
  $('pin').value = '123456';
  $('lockBtn').click();
  await sleep(1500);
  ok('正确密码能解开', !$('app').classList.contains('hidden'));
  ok('数据还在（备注没丢）', $('list').innerHTML.length > 40);


  console.log('\n[14] 从奥维导入 KML');
  const fs2 = require('fs');
  const kmlText = fs2.readFileSync('/tmp/test.kml', 'utf8');
  /* 模拟用户选中文件 */
  const fakeFile = {
    name: '奥维导出.kml',
    text: async () => kmlText,
    arrayBuffer: async () => new ArrayBuffer(0)
  };
  const fileInput = $('kmlFile');
  Object.defineProperty(fileInput, 'files', { value: [fakeFile], configurable: true });
  fileInput.dispatchEvent(new win.Event('change'));
  await sleep(700);
  ok('弹出预览表', $('kmlPrev').style.display === 'block');
  ok('预览写了"对上/新增"', $('kmlHint').textContent.indexOf('对上') >= 0, $('kmlHint').textContent);
  ok('默认不覆盖已有位置', $('kmlHint').textContent.indexOf('对上 0 户') >= 0, $('kmlHint').textContent);
  /* 勾上"覆盖"，再算一次 */
  $('kmlOver').checked = true;
  $('kmlOver').dispatchEvent(new win.Event('change'));
  await sleep(500);
  ok('勾了覆盖就有要补的位置', $('kmlHint').textContent.indexOf('对上 2 户') >= 0, $('kmlHint').textContent);
  ok('预览列出了补位置的行', $('kmlPrev').innerHTML.indexOf('补上位置') >= 0);
  ok('点名和名单不一致时会标出来', $('kmlPrev').innerHTML.indexOf('点名是') >= 0);
  $('kmlOk').click();
  await sleep(700);
  ok('导入后弹窗关闭', !$('mKml').classList.contains('on'));
  ok('导入后没有报错', errors.length === 0, errors[0]);
  const countAfter = $('listCount').textContent;
  ok('已定位户数变多了', countAfter !== '7 / 12 户已定位', countAfter);

  console.log('\n[15] 撤销导入');
  $('btnMore').click();
  await sleep(200);
  ok('菜单出现「撤销上次导入」', $('moreBody').innerHTML.indexOf('撤销上次导入') >= 0);




  console.log('\n[17] 示例数据一键清掉');
  ok('列表顶部有示例提示条', $('list').innerHTML.indexOf('demoClear') >= 0);
  ok('提示条写明了是示例', $('list').innerHTML.indexOf('示例数据') >= 0);
  $('demoClear').click();
  await sleep(500);
  ok('点一下示例就清空了', $('list').innerHTML.indexOf('demoClear') < 0);
  ok('清空后不再显示"含示例"', $('listCount').textContent.indexOf('含示例') < 0, $('listCount').textContent);
  ok('清空后没有示例标记', $('list').innerHTML.indexOf('示例') < 0);
  ok('清空后没有报错', errors.length === 0, errors[0]);

  console.log('\n[13] 全程无报错');
  ok('没有 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败\n');
  if (errors.length) console.log('捕获到的错误：\n' + errors.slice(0, 8).join('\n'));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试崩了：', e); process.exit(1); });
