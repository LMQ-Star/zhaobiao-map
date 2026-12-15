/* 纯逻辑自测：node test.js */
const C = require('./src/core.js');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

(async function () {
  console.log('\n[1] 坐标纠偏（WGS-84 → GCJ-02）');
  const beijing = C.wgs2gcj(39.9087, 116.3975);
  const dm = C.dist({ lat: 39.9087, lng: 116.3975 }, { lat: beijing[0], lng: beijing[1] });
  ok('北京点偏移在 200~800 米之间（真实约 500m）', dm > 200 && dm < 800, '实测 ' + Math.round(dm) + ' 米');
  ok('纠偏后纬度变大、经度变大（华北方向正确）', beijing[0] > 39.9087 && beijing[1] > 116.3975);
  const abroad = C.wgs2gcj(35.68, 139.76);
  ok('境外坐标原样返回', abroad[0] === 35.68 && abroad[1] === 139.76);

  console.log('\n[2] 距离');
  ok('纬度 1 度 ≈ 111 公里', Math.abs(C.dist({ lat: 26, lng: 112 }, { lat: 27, lng: 112 }) - 111195) < 800);
  ok('同点为 0', C.dist({ lat: 26, lng: 112 }, { lat: 26, lng: 112 }) === 0);
  ok('没坐标返回 null', C.dist({ lat: null, lng: null }, { lat: 26, lng: 112 }) === null);
  ok('格式化 850 米 / 2.4 公里', C.fmtDist(850) === '850 米' && C.fmtDist(2400) === '2.40 公里', C.fmtDist(2400));

  console.log('\n[3] 名单解析');
  const t1 = `资产编号\t户名\t用户编号\t联系电话
4301210002345671\t张建国\t1002345678\t13873700001
4301210002345682\t刘桂英\t1002345679\t13873700002`;
  const p1 = C.parseText(t1);
  ok('跳过表头', p1.headerSkipped === 1);
  ok('解析出 2 行', p1.rows.length === 2, JSON.stringify(p1.rows[0]));
  ok('户名正确', p1.rows[0].n === '张建国' && p1.rows[1].n === '刘桂英');
  ok('资产编号取长的那串', p1.rows[0].c === '4301210002345671', p1.rows[0].c);
  ok('用户编号取另一串', p1.rows[0].u === '1002345678', p1.rows[0].u);
  ok('电话识别', p1.rows[0].p === '13873700001', p1.rows[0].p);

  const t2 = '李梅秀 13873700003 王家大屋 三湖镇檀山村王家组 4301210002345704';
  const p2 = C.parseText(t2);
  ok('单空格分隔也能拆', p2.rows.length === 1 && p2.rows[0].n === '李梅秀', JSON.stringify(p2.rows[0]));
  ok('大屋识别', p2.rows[0].h === '王家大屋', p2.rows[0].h);
  ok('地址识别', p2.rows[0].a === '三湖镇檀山村王家组', p2.rows[0].a);

  const t3 = '张三\n李四\n王五';
  const p3 = C.parseText(t3);
  ok('纯名字一行一个', p3.rows.length === 3 && p3.rows[1].n === '李四', JSON.stringify(p3.rows));

  const t4 = '4301210002345671,王春生,1002345680,13873700004,刘家老屋,三湖镇檀山村刘家组';
  const p4 = C.parseText(t4);
  ok('逗号分隔', p4.rows[0].n === '王春生' && p4.rows[0].h === '刘家老屋', JSON.stringify(p4.rows[0]));

  console.log('\n[4] 加密');
  const salt = C.newSalt();
  const k1 = await C.deriveKey('123456', salt);
  const box = await C.seal(k1, { cs: [{ n: '张建国', p: '13873700001' }] });
  ok('密文里看不到明文姓名', JSON.stringify(box).indexOf('张建国') < 0);
  const back = await C.unseal(k1, box);
  ok('同一密码能解开', back.cs[0].n === '张建国');
  const k2 = await C.deriveKey('123457', salt);
  let wrongRejected = false;
  try { await C.unseal(k2, box); } catch (e) { wrongRejected = true; }
  ok('错密码解不开（AES-GCM 校验失败）', wrongRejected);
  ok('盐是随机的', C.newSalt() !== C.newSalt());
  const k3 = await C.deriveKey('123456', salt);
  ok('同密码同盐派生出同一把钥匙', JSON.stringify(await C.seal(k3, { a: 1 })) !== '' && (await C.unseal(k3, box)).cs[0].n === '张建国');

  console.log('\n[5] 导出 CSV');
  const csv = C.toCsv([{ c: '4301', n: '张,建国', u: '1001', p: '', h: '', a: '', lat: 26.1, lng: 112.2, nt: '说"好"' }]);
  ok('带 BOM（Excel 不乱码）', csv.charCodeAt(0) === 0xFEFF);
  ok('逗号/引号被转义', csv.indexOf('"张,建国"') > 0 && csv.indexOf('"说""好"""') > 0, csv.split('\r\n')[1]);

  console.log('\n[6] 2500 户规模');
  const big = [];
  for (let i = 0; i < 2500; i++) big.push(`43012100${String(i).padStart(8, '0')}\t用户${i}\t100${String(i).padStart(7, '0')}\t1387370${String(i % 10000).padStart(4, '0')}`);
  const t0 = Date.now();
  const pb = C.parseText(big.join('\n'));
  const dt = Date.now() - t0;
  ok('2500 行全部解析', pb.rows.length === 2500, pb.rows.length);
  ok('解析耗时 < 500ms', dt < 500, dt + 'ms');
  const bigBox = await C.seal(k1, { cs: pb.rows });
  ok('2500 户加密后体积 < 5MB', JSON.stringify(bigBox).length < 5 * 1024 * 1024, (JSON.stringify(bigBox).length / 1024).toFixed(0) + 'KB');


  console.log('\n[7] 坐标反解 + KML');
  const orig = [26.94831, 112.32612];
  const g = C.wgs2gcj(orig[0], orig[1]);
  const backW = C.gcj2wgs(g[0], g[1]);
  const errM = C.dist({lat: orig[0], lng: orig[1]}, {lat: backW[0], lng: backW[1]});
  ok('GCJ→WGS 往返误差 < 5 米', errM < 5, errM.toFixed(2) + ' 米');
  const kml = C.toKml([{n: '张建国', c: '4301', u: '1001', p: '13873700001', h: '刘家老屋', a: '檀山村', nt: '表箱在墙角<注意>', lat: g[0], lng: g[1]}], {name: '檀山台区'});
  ok('KML 有 Placemark', kml.indexOf('<Placemark>') > 0);
  ok('KML 坐标是 经度,纬度 顺序', kml.indexOf((backW[1]).toFixed(6) + ',' + (backW[0]).toFixed(6)) > 0);
  ok('KML 特殊字符被转义', kml.indexOf('<注意>') < 0 && kml.indexOf('&lt;注意&gt;') > 0);
  ok('没坐标的户不导出', C.toKml([{n: 'x', lat: null, lng: null}]).indexOf('<Placemark>') < 0);


  console.log('\n[8] 奥维导出文件解析');
  const zlib = require('zlib');
  const kmlTxt = `<?xml version="1.0" encoding="UTF-8"?><kml><Document>
    <Placemark><name>罗厚德</name><description><![CDATA[资产编号: 4304210002345671<br/>备注]]></description><Point><coordinates>112.47332,26.65721,0</coordinates></Point></Placemark>
    <Placemark><name>4304210002345682 刘桂英</name><description>资产编号: 4304210002345682</description><Point><coordinates>112.47341,26.65728,0</coordinates></Point></Placemark>
    <Placemark><name>没编号的人</name><description>新增点</description><Point><coordinates>112.47400,26.65800,0</coordinates></Point></Placemark>
  </Document></kml>`;
  function makeKmz(name, txt) {
    const fn = Buffer.from(name), raw = Buffer.from(txt), comp = zlib.deflateRawSync(raw);
    const lfh = Buffer.alloc(30); lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(raw.length, 22); lfh.writeUInt16LE(fn.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(fn.length, 28);
    const cdOff = lfh.length + fn.length + comp.length;
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cd.length + fn.length, 12); eocd.writeUInt32LE(cdOff, 16);
    return Buffer.concat([lfh, fn, comp, cd, fn, eocd]);
  }
  const pk = C.parseKml(kmlTxt);
  ok('KML 读出 3 个点', pk.length === 3, pk.length);
  ok('点名正确', pk[0].name === '罗厚德', pk[0].name);
  ok('描述里的 HTML 标签被清掉', pk[0].desc.indexOf('<br') < 0 && pk[0].desc.indexOf('资产编号') >= 0, pk[0].desc);
  ok('坐标顺序对（经度在前）', Math.abs(pk[0].lng - 112.47332) < 1e-6 && Math.abs(pk[0].lat - 26.65721) < 1e-6, JSON.stringify(pk[0]));

  const gpx = '<gpx><wpt lat="26.94831" lon="112.32612"><name>罗厚政</name><desc>一号表箱</desc></wpt></gpx>';
  const pg = C.parseGpx(gpx);
  ok('GPX 读出 1 个点', pg.length === 1 && pg[0].name === '罗厚政', JSON.stringify(pg[0]));

  const kmzBuf = makeKmz('doc.kml', kmlTxt);
  const kmzTxt = await C.unzipKmz(kmzBuf.buffer.slice(kmzBuf.byteOffset, kmzBuf.byteOffset + kmzBuf.byteLength));
  ok('KMZ 解压出 KML', kmzTxt.indexOf('<Placemark>') > 0);
  ok('KMZ 解出来能解析', C.parseKml(kmzTxt).length === 3);

  console.log('\n[9] 自动匹配到名单');
  const roster = [
    {id: 'a', n: '张春生', c: '4304210002345671', u: '1002345678', lat: 26.65721, lng: 112.47332}, // 已经定过位
    {id: 'b', n: '刘桂英', c: '4304210002345682', u: '1002345679', lat: null, lng: null},
    {id: 'c', n: '王德贵', c: '4304210002345693', u: '1002345680', lat: null, lng: null}
  ];
  const mt = C.matchPoints(pk, roster, {fromWgs: true});
  ok('按描述里的资产编号匹配', mt.updates.some(u => u.id === 'b' && u.how === '编号'), JSON.stringify(mt.updates));
  ok('按名字里带编号也能匹配', mt.updates.some(u => u.id === 'b'), JSON.stringify(mt.updates.map(u => u.id)));
  ok('已有位置的不覆盖', !mt.updates.some(u => u.id === 'a') && mt.skips.some(s => s.c && s.c.id === 'a'), JSON.stringify(mt.skips.map(s => s.why)));
  ok('没匹配上的当新用户', mt.adds.length === 1 && mt.adds[0].n === '没编号的人', JSON.stringify(mt.adds));
  ok('坐标做了 WGS→GCJ 纠偏', Math.abs(mt.updates[0].lat - pk[0].lat) > 0.0001, (mt.updates[0].lat - pk[0].lat).toFixed(6));

  const mt2 = C.matchPoints(pk, roster, {fromWgs: false});
  ok('选"已经是火星坐标"时不纠偏', Math.abs(mt2.updates[0].lat - mt.updates[0].lat) > 0.0001);
  const mt3 = C.matchPoints(pk, roster, {fromWgs: true, overwrite: true});
  ok('勾了覆盖就会盖掉已有位置', mt3.updates.some(u => u.id === 'a'));

  const multiPts = [
    { name: '罗元明、罗元东、罗元正', desc: '', lat: 26.66, lng: 112.47 },
    { name: '黄上福（黄静）', desc: '', lat: 26.67, lng: 112.48 }
  ];
  const multiRoster = [
    { id: 'm1', n: '罗元明', lat: null, lng: null },
    { id: 'm2', n: '罗元东', lat: null, lng: null },
    { id: 'm3', n: '黄上福', lat: null, lng: null }
  ];
  const mt4 = C.matchPoints(multiPts, multiRoster, { fromWgs: true });
  ok('奥维多人顿号合标与括号备注全部自动匹配', mt4.updates.length === 3, JSON.stringify(mt4.updates));

  console.log('\n[10] KML 结构化字段与文件夹自动识别');
  const folderKml = `<?xml version="1.0" encoding="UTF-8"?><kml><Document>
    <Folder><name>古山村</name>
      <Placemark><name>龙志刚(有光伏)</name><description>资产编号: 4304210000000092
用户编号: 1002340092
电话: 13873401092
大屋: 富民路片区
地址: 硫市镇古山村富民路92号
备注: 屋顶有光伏</description><Point><coordinates>112.4581,26.7102,0</coordinates></Point></Placemark>
    </Folder></Document></kml>`;
  const fpts = C.parseKml(folderKml);
  ok('识别 KML 文件夹为所属村', fpts.length === 1 && fpts[0].folder === '古山村', JSON.stringify(fpts));
  const fmt = C.matchPoints(fpts, [], { fromWgs: true });
  const a0 = fmt.adds[0] || {};
  ok('资产编号/用户编号/电话/大屋/地址/所属村/备注全部自动归位',
    a0.c === '4304210000000092' && a0.u === '1002340092' && a0.p === '13873401092' &&
    a0.h === '富民路片区' && a0.a === '硫市镇古山村富民路92号' && a0.v === '古山村' && a0.nt === '屋顶有光伏',
    JSON.stringify(a0));

  console.log('\n[11] 国网 6 列标准台账表（含催费责任人/台区名称/电能表号）精准解析');
  const sgTxt = '催费责任人\t台区名称\t用户编号\t用户名称\t电能表号\t联系电话\n唐先良\t硫市街大唐组变\t4303918556052\t衡南县湘建泓泰环保有限公司\t433000100000032130648\t15673960007';
  const sg = C.parseText(sgTxt);
  const s0 = sg.rows[0] || {};
  ok('国网6列表精准识别责任人/台区/户号/企业长户名/21位表号/电话',
    sg.rows.length === 1 && s0.o === '唐先良' && s0.v === '硫市街大唐组变' && s0.u === '4303918556052' &&
    s0.n === '衡南县湘建泓泰环保有限公司' && s0.c === '433000100000032130648' && s0.p === '15673960007',
    JSON.stringify(s0));

  console.log('\n[12] 原生零依赖 .xlsx（2700 行）直接解析与性能测试');
  function makeZip(entries) {
    const locals = [], centrals = []; let off = 0;
    for (const [name, txt] of entries) {
      const fn = Buffer.from(name), raw = Buffer.from(txt), comp = zlib.deflateRawSync(raw);
      const lfh = Buffer.alloc(30); lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
      lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(raw.length, 22); lfh.writeUInt16LE(fn.length, 26);
      const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(8, 10); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(fn.length, 28); cd.writeUInt32LE(off, 42);
      locals.push(lfh, fn, comp); centrals.push(cd, fn); off += lfh.length + fn.length + comp.length;
    }
    const cdBuf = Buffer.concat(centrals), eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  }
  const ssXml = '<sst><si><t>催费责任人</t></si><si><t>台区名称</t></si><si><t>用户编号</t></si><si><t>用户名称</t></si><si><t>电能表号</t></si><si><t>联系电话</t></si><si><t>唐先良</t></si><si><t>硫市街大唐组变</t></si><si><t>衡南县湘建泓泰环保有限公司</t></si></sst>';
  const xRows = ['<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>'];
  for (let i = 0; i < 2700; i++) {
    const r = i + 2;
    xRows.push(`<row r="${r}"><c r="A${r}" t="s"><v>6</v></c><c r="B${r}" t="s"><v>7</v></c><c r="C${r}"><v>430391855${String(1000 + i)}</v></c><c r="D${r}" t="s"><v>8</v></c><c r="E${r}"><v>4330001000000321${String(10000 + i)}</v></c><c r="F${r}"><v>1567396${String(1000 + (i % 9000))}</v></c></row>`);
  }
  const shXml = '<worksheet><sheetData>' + xRows.join('') + '</sheetData></worksheet>';
  const sh2Xml = '<worksheet><sheetData>' + xRows.slice(0, 6).join('') + '</sheetData></worksheet>';
  const wbXml = '<workbook><sheets><sheet name="全量" sheetId="1" r:id="rId1"/><sheet name="唐先良" sheetId="2" r:id="rId2"/></sheets></workbook>';
  const relXml = '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>';
  const xlsxBuf = makeZip([
    ['xl/workbook.xml', wbXml], ['xl/_rels/workbook.xml.rels', relXml],
    ['xl/sharedStrings.xml', ssXml], ['xl/worksheets/sheet1.xml', shXml], ['xl/worksheets/sheet2.xml', sh2Xml]
  ]);
  const xt0 = Date.now();
  const xRes = await C.parseXlsx(xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength));
  const xMs = Date.now() - xt0;
  ok('2700 行 .xlsx 原生直接解析成功（耗时 ' + xMs + 'ms）', xRes.rows.length === 2700 && xRes.rows[0].o === '唐先良' && xRes.rows[0].v === '硫市街大唐组变' && xRes.rows[0].n === '衡南县湘建泓泰环保有限公司' && xRes.rows[0].c.length === 21, xRes.rows.length + ' rows, ' + JSON.stringify(xRes.rows[0]));
  const xRes2 = await C.parseXlsx(xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength), 'xl/worksheets/sheet2.xml');
  ok('多工作表 .xlsx 识别工作表名并支持切换到「唐先良」表', xRes.sheets.length === 2 && xRes.sheets[1].name === '唐先良' && xRes2.rows.length === 5, JSON.stringify(xRes.sheets));

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败\n');
  process.exit(fail ? 1 : 0);
})();
