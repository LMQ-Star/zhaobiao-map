import os, sys, glob, shutil, struct, zlib, subprocess, hashlib, json

ROOT = os.path.dirname(os.path.abspath(__file__))
SDK = os.path.join(ROOT, '_sdk')
AND = os.path.join(ROOT, 'android')
BUILD = os.path.join(AND, 'build')
DIST = os.path.join(ROOT, 'dist')

def run(cmd, cwd=None):
    print('>', ' '.join(cmd))
    subprocess.run(cmd, check=True, cwd=cwd)

def make_icon(path, size=144):
    """生成蓝色圆角闪电 App 图标 PNG（零 Pillow 依赖）"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = bytearray()
    cx = cy = size / 2.0
    rad = size * 0.22
    for y in range(size):
        raw.append(0)
        for x in range(size):
            # 圆角矩形背景
            dx = max(abs(x - cx) - (size / 2 - rad), 0)
            dy = max(abs(y - cy) - (size / 2 - rad), 0)
            in_bg = (dx * dx + dy * dy) <= rad * rad
            if not in_bg:
                raw.extend((0, 0, 0, 0))
                continue
            # 蓝白渐变背景
            t = y / size
            r = int(13 + 12 * t); g = int(110 - 25 * t); b = int(253 - 20 * t)
            # 白色闪电多边形（归一化坐标）
            nx, ny = (x - cx) / size, (y - cy) / size
            # 上半闪电 + 下半闪电
            bolt = (
                (-0.32 <= ny <= 0.04 and (-0.08 - (ny + 0.32) * 0.48) <= nx <= (0.14 - (ny + 0.32) * 0.42)) or
                (-0.04 <= ny <= 0.34 and (-0.02 - (ny - 0.34) * 0.45) <= nx <= (0.20 + (ny - 0.04) * (-0.55)))
            )
            if bolt:
                raw.extend((255, 255, 255, 255))
            else:
                raw.extend((r, g, b, 255))
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)

def main():
    # 1. 先构建最新单文件 HTML
    run([sys.executable, os.path.join(ROOT, 'build.py')])
    bt_dirs = glob.glob(os.path.join(SDK, 'build-tools', '*'))
    assert bt_dirs, 'build-tools not found'
    bt = bt_dirs[0]
    aapt2 = os.path.join(bt, 'aapt2.exe')
    zipalign = os.path.join(bt, 'zipalign.exe')
    d8_jar = os.path.join(SDK, 'r8.jar') if os.path.exists(os.path.join(SDK, 'r8.jar')) else os.path.join(bt, 'lib', 'd8.jar')
    apksigner_jar = os.path.join(bt, 'lib', 'apksigner.jar')
    android_jar = os.path.join(SDK, 'platform', 'android.jar')
    assert os.path.exists(android_jar), 'android.jar not found'

    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(os.path.join(BUILD, 'gen'), exist_ok=True)
    os.makedirs(os.path.join(BUILD, 'cls'), exist_ok=True)
    os.makedirs(os.path.join(BUILD, 'dex'), exist_ok=True)
    assets_dir = os.path.join(AND, 'assets')
    os.makedirs(assets_dir, exist_ok=True)
    shutil.copyfile(os.path.join(DIST, '找表地图.html'), os.path.join(assets_dir, 'index.html'))

    make_icon(os.path.join(AND, 'res', 'mipmap-xhdpi', 'ic_launcher.png'), 144)

    # 2. aapt2 编译并链接资源（用相对路径避开 Windows aapt2 中文路径限制）
    android_jar_rel = os.path.relpath(android_jar, AND)
    run([aapt2, 'compile', '--dir', 'res', '-o', 'build/res.zip'], cwd=AND)
    run([aapt2, 'link', '-o', 'build/base.apk', '-I', android_jar_rel,
         '--manifest', 'AndroidManifest.xml', '--java', 'build/gen',
         '-A', 'assets', 'build/res.zip'], cwd=AND)
    base_apk = os.path.join(BUILD, 'base.apk')

    # 3. javac 编译 Java
    java_files = [os.path.relpath(p, AND) for p in
                  glob.glob(os.path.join(AND, 'src', '**', '*.java'), recursive=True) +
                  glob.glob(os.path.join(BUILD, 'gen', '**', '*.java'), recursive=True)]
    run(['javac', '-source', '11', '-target', '11', '-encoding', 'UTF-8',
         '-cp', android_jar_rel, '-d', 'build/cls'] + java_files, cwd=AND)

    # 4. d8 编译 classes.dex
    cls_files = [os.path.relpath(p, AND) for p in glob.glob(os.path.join(BUILD, 'cls', '**', '*.class'), recursive=True)]
    run(['java', '-cp', os.path.relpath(d8_jar, AND), 'com.android.tools.r8.D8', '--min-api', '24',
         '--lib', android_jar_rel, '--output', 'build/dex'] + cls_files, cwd=AND)

    # 5. 把 classes.dex 塞进 APK 并对齐
    import zipfile
    with zipfile.ZipFile(base_apk, 'a', compression=zipfile.ZIP_DEFLATED) as z:
        z.write(os.path.join(BUILD, 'dex', 'classes.dex'), 'classes.dex')
    run([zipalign, '-f', '4', 'build/base.apk', 'build/aligned.apk'], cwd=AND)

    # 6. 生成固定签名证书（保留在 android/release.jks，以后升级覆盖安装不断档）
    ks = os.path.join(AND, 'release.jks')
    if not os.path.exists(ks):
        run(['keytool', '-genkeypair', '-v', '-keystore', 'release.jks', '-storepass', 'metmap123',
             '-keypass', 'metmap123', '-alias', 'metmap', '-keyalg', 'RSA', '-keysize', '2048',
             '-validity', '10000', '-dname', 'CN=MetMap,OU=Grid,O=Local,L=Hengnan,ST=Hunan,C=CN'], cwd=AND)

    signed_tmp = os.path.join(BUILD, 'signed.apk')
    run(['java', '-jar', os.path.relpath(apksigner_jar, AND), 'sign', '--ks', 'release.jks',
         '--ks-pass', 'pass:metmap123', '--ks-key-alias', 'metmap', '--key-pass', 'pass:metmap123',
         '--out', 'build/signed.apk', 'build/aligned.apk'], cwd=AND)
    run(['java', '-jar', os.path.relpath(apksigner_jar, AND), 'verify', '--verbose', 'build/signed.apk'], cwd=AND)
    out_apk = os.path.join(DIST, '找表地图.apk')
    shutil.copyfile(signed_tmp, out_apk)
    # 同步一份纯 ASCII 文件名，确保各大 CDN 节点零编码问题
    shutil.copyfile(os.path.join(DIST, '找表地图.html'), os.path.join(DIST, 'app.html'))
    shutil.copyfile(out_apk, os.path.join(DIST, 'app.apk'))
    # 7. 自动生成热更新 / 整包更新清单 dist/version.json（指向版本 tag 避免 CDN 旧缓存，SHA-256 100% 匹配）
    sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
    repo = 'LMQ-Star/zhaobiao-map'
    web_ver = '2.8'
    ref = 'v' + web_ver
    mirrors = lambda f: ','.join([
        f'https://lmq-star.github.io/zhaobiao-map/dist/{f}',
        f'https://fastly.jsdelivr.net/gh/{repo}@{ref}/dist/{f}',
        f'https://raw.githubusercontent.com/{repo}/{ref}/dist/{f}'
    ])
    ver = {
        'webVer': web_ver,
        'apkCode': 7,
        'apkName': '1.5.3',
        'notes': ['彻底修好新建档案流程：新建取消不留空白户', '填完户名/电话直接点「去这里」或「维修账」会自动保存绝不丢名字', '支持在新建资料里一键「用我当前位置」或在地图上长按屋顶直接建新户', '未定位用户点人名直接打开个人资料可随时改名补电话（点右侧「定位」才进十字准星）', '搜索找不到人时可直接点「立即新建档案」', '快捷标签点×删除新增二次确认弹窗，防止手指误删', '自定义标签同步随加密备份迁移', '用户列表每行直接配齐「📞电话 / +办 / 导航(或定位)」三个快捷按钮', '「更多」新增「维修流水账汇总」，支持按时间查看全部维修记录并一键导出 CSV', '地图页筛了某个村时顶部显示蓝色提示条，一键恢复看全部村'],
        'htmlUrl': mirrors('app.html'),
        'htmlSha256': sha(os.path.join(DIST, 'app.html')),
        'apkUrl': mirrors('app.apk'),
        'apkSha256': sha(os.path.join(DIST, 'app.apk'))
    }
    ver_path = os.path.join(DIST, 'version.json')
    with open(ver_path, 'w', encoding='utf-8') as f:
        json.dump(ver, f, ensure_ascii=False, indent=2)
    print('\nSUCCESS:', out_apk, os.path.getsize(out_apk), 'bytes')
    print('MANIFEST:', ver_path)

if __name__ == '__main__':
    main()
