// Servidor local para probar la web: node pruebas/servir.js  →  http://localhost:5181/
const http = require('http'), fs = require('fs'), path = require('path');
const raiz = path.join(__dirname, '..');
const tipos = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/simulado') {   // la web con el Supabase simulado de pruebas/simulado.js
    const h = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8').replace(/(<script src="arranque\.js[^"]*"><\/script>)/, '$1\n<script src="pruebas/simulado.js"></script>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(h);
  }
  if (p === '/') p = '/index.html';
  const f = path.join(raiz, p);
  if (!f.startsWith(raiz) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('no'); }
  res.writeHead(200, { 'Content-Type': tipos[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(5181, () => console.log('http://localhost:5181/'));
