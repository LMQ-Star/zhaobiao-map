"""一键发版脚本：python release.py 1.5 "本次更新说明" """
import os, sys, re, subprocess

ROOT = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) < 2:
    print('用法: python release.py <新版本号 如 1.5> [更新说明]')
    sys.exit(1)

ver = sys.argv[1].strip()
notes = sys.argv[2].strip() if len(sys.argv) > 2 else f'更新至 v{ver}'

# 同步版本号到 build_apk.py（只做热更新时免重装 APK，改了原生代码才需递增 apkCode）
bp = os.path.join(ROOT, 'build_apk.py')
txt = open(bp, encoding='utf-8').read()
txt = re.sub(r"web_ver\s*=\s*'[^']*'", f"web_ver = '{ver}'", txt)
notes_list = [s.strip() for s in re.split(r'[;\n；]+', notes) if s.strip()]
txt = re.sub(r"'notes':\s*\[[\s\S]*?\],", f"'notes': {notes_list!r},", txt)
open(bp, 'w', encoding='utf-8', newline='\n').write(txt)

env = os.environ.copy()
env.setdefault('HTTPS_PROXY', 'http://127.0.0.1:7897')
env.setdefault('HTTP_PROXY', 'http://127.0.0.1:7897')

tag = 'v' + ver
for cmd in [
    [sys.executable, 'build_apk.py'],
    ['git', 'add', '-A'],
    ['git', 'commit', '-m', f'release {tag}: {notes}'],
    ['git', 'tag', '-f', tag],
    ['git', 'push', 'origin', 'main'],
    ['git', 'push', 'origin', tag, '--force']
]:
    print('>', ' '.join(cmd))
    subprocess.run(cmd, cwd=ROOT, env=env, check=True)
print(f'\n已发布 v{ver} 到 GitHub，手机点「⋮ → 一键更新」即可自动更新！')
