import io, os
b = os.path.dirname(os.path.abspath(__file__))
rd = lambda p: io.open(os.path.join(b, p), encoding='utf-8').read()
html = rd('src/index.html')
for k, p in {'/*APP_CSS*/': 'src/app.css', '/*CORE_JS*/': 'src/core.js', '/*APP_JS*/': 'src/app.js'}.items():
    html = html.replace(k, rd(p))
    assert k not in html, k
os.makedirs(os.path.join(b, 'dist'), exist_ok=True)
out = os.path.join(b, 'dist', '找表地图.html')
io.open(out, 'w', encoding='utf-8', newline='\n').write(html)
print('built', out, len(html.encode('utf-8')), 'bytes')
