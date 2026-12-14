// 🔎 Mejoras del buscador (las mismas que en Mis Tareas, adaptadas a Producción Europea)
//   · Con varias palabras: primero lo que tiene TODAS (y, dentro, lo que las tiene en el título); detrás, lo que tiene solo alguna.
//   · "frase exacta" entre comillas · -palabra (o -"frase") para quitar lo que la tenga.
//   · Solo títulos: botón T junto al buscador o t: delante (t:wifi, T: wifi). Los dos van sincronizados.
//     «Títulos» aquí = nombre de la tarea, de sus subtareas y del proyecto / sección / mueble donde está
//     (fuera quedan notas, incidencias, etiquetas y adjuntos).
//   · Búsquedas recientes: al pinchar en el buscador vacío salen las 5 últimas (se guardan en este dispositivo).
// build.js lo aplica solo:  codigo(c, rep) al Código.js y pagina(h, rep) a la página ya montada.
// Para aplicarlo a mano a index.html y servidor.js ya generados:  node web/buscador.js
'use strict';

function codigo(c, rep) {
  // 🗄️ Archivadas (se busca en el «servidor»): t:, "frase" y -palabra
  return rep(c, `    const txt = sinTildes(t.titulo + ' ' + t.notas + ' ' + t.etiquetas.join(' ') + ' ' + (hijas[t.id] || []).map(s => s.titulo).join(' ') + ' ' + (adj[t.id] || []).map(a => a.nombre).join(' '));
    return q.split(/\\s+/).every(p => txt.indexOf(p) >= 0);`,
  `    // t: delante = solo en los títulos (de la tarea y de sus subtareas)
    const soloTit = /^\\s*t:\\s*/i.test(q), qq = q.replace(/^\\s*t:\\s*/i, '');
    const txt = soloTit ? sinTildes(t.titulo + ' ' + (hijas[t.id] || []).map(s => s.titulo).join(' '))
      : sinTildes(t.titulo + ' ' + t.notas + ' ' + t.etiquetas.join(' ') + ' ' + (hijas[t.id] || []).map(s => s.titulo).join(' ') + ' ' + (adj[t.id] || []).map(a => a.nombre).join(' '));
    // "frase exacta" entre comillas y -palabra para quitar lo que la tenga
    const partes = [], re = /(-?)"([^"]*)"?|(\\S+)/g; let m;
    while ((m = re.exec(qq))) { let neg = !!m[1], w = m[2] !== undefined ? m[2] : m[3]; if (m[2] === undefined && w.length > 1 && w[0] === '-') { neg = true; w = w.slice(1); } w = w.replace(/"/g, '').replace(/\\s+/g, ' ').trim(); if (w && w !== '-') partes.push({ w, neg }); }
    const plano = txt.replace(/\\s+/g, ' ');
    return partes.every(p => (plano.indexOf(p.w) >= 0) !== p.neg);`);
}

function pagina(h, rep) {
  // --- estilos: botón T y lista de recientes
  h = rep(h, ".search input{flex:1;padding:9px 12px;border-radius:10px;border:1px solid var(--bd);background:var(--card)}\n",
    `.search input{flex:1;padding:9px 12px;border-radius:10px;border:1px solid var(--bd);background:var(--card)}
.search{position:relative}
.search .qtit{font-weight:700;white-space:nowrap}
.search .qtit.on{background:var(--ac);border-color:var(--ac);color:#fff}
@media (max-width:520px){.search .qtit .lg{display:none}}
.qrec{position:absolute;left:0;right:0;top:100%;margin-top:4px;z-index:55;background:var(--card);border:1px solid var(--bd);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.12);padding:6px;display:none}
.qrec.on{display:block}
.qrec .qrt{font-size:12px;color:var(--tx2);padding:2px 8px 4px}
.qrec .qri{display:flex;align-items:center;gap:6px;border-radius:8px}
.qrec .qri:hover{background:var(--acs)}
.qrec .qri button{background:none;border:0;cursor:pointer;text-align:left;padding:7px 8px;font:inherit;color:inherit}
.qrec .qri .qrq{flex:1}
.qrec .qri .qrx{color:var(--tx2);padding:4px 8px}
.bqcab{margin:14px 4px 6px;font-size:13px;font-weight:700;color:var(--tx2);text-transform:uppercase;letter-spacing:.03em}
`);
  // --- el buscador: botón T y caja de recientes
  h = rep(h, '<div class="search" id="search"><input id="q" placeholder="Buscar proyectos, tareas, notas…" autocomplete="off"><button class="mini" id="qx">✕</button></div>',
    '<div class="search" id="search"><input id="q" placeholder="Buscar proyectos, tareas, notas…" autocomplete="off"><button class="mini qtit" id="qtit" title="Buscar solo en los títulos (o escribe t: delante)" aria-pressed="false">T<span class="lg"> Solo títulos</span></button><button class="mini" id="qx">✕</button><div class="qrec" id="qrec"></div></div>');
  // --- lo que se marca en amarillo: las palabras y "frases" buscadas, no las que se quitan con -
  h = rep(h, "  q.split(/\\s+/).map(function (p) { return p.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, ''); }).filter(Boolean).forEach(function (p) {",
    '  marcasBusca_(q).forEach(function (p) {');
  // buscando solo en títulos no se enseña el trozo de las notas
  h = rep(h, "function trozoQ(t, q) {\n  if (!q || !t.notas) return '';", "function trozoQ(t, q) {\n  if (!q || !t.notas || Q_TIT_RE.test(q)) return '';");
  // --- el filtro
  h = rep(h, "  var q = norm(vista === 'hechas' ? UI.hf.q : UI.q);\n  return S.tareas.filter(function (t) {",
    `  var q = norm(vista === 'hechas' ? UI.hf.q : UI.q);
  var trozos = q ? trozosBusca_(vista === 'hechas' ? UI.hf.q : UI.q) : [];
  if (q && !trozos.length && !trozos.no.length) { q = ''; trozos = []; }   // solo «t:» o comillas vacías: aún no se busca nada
  // 🔎 con varias palabras, en las listas salen también las que tienen solo alguna (van detrás, en su propio grupo)
  var alguna = trozos.length > 1 && BQ_ALGUNA.indexOf(vista) >= 0;
  return S.tareas.filter(function (t) {`);
  h = rep(h, `      var txt = norm(t.titulo + ' ' + rutaNodo(t.lista) + ' ' + t.notas + ' ' + incDe(t.id).map(function (i) { return i.texto + ' ' + i.solucion; }).join(' ') + ' ' + t.etiquetas.join(' ') + ' ' + hijas(t.id).map(function (s) { return s.titulo; }).join(' ') + ' ' + adjDe(t.id).map(function (a) { return a.nombre; }).join(' '));
      var trozos = norm(vista === 'hechas' ? UI.hf.q : UI.q) ? String(vista === 'hechas' ? UI.hf.q : UI.q).trim().split(/\\s+/).map(norm) : [];
      if (!trozos.every(function (p) { return txt.indexOf(p) >= 0; })) return false;`,
    '      if (!pasaBusca_(txtQ_(t, trozos), trozos, alguna)) return false;');
  h = rep(h, "function ordenar(a, b) {\n", `// 🔎 vistas de lista en las que, con varias palabras, salen también las que tienen solo alguna
var BQ_ALGUNA = ['todo', 'asig', 'sinasig', 'semana', 'atrasadas', 'sinfecha', 'curso', 'espera', 'foco', 'hoy'];
var Q_TIT_RE = /^\\s*t:\\s*/i;
/* 🔎 Cómo se escribe una búsqueda: t: delante para buscar solo en los títulos, palabras sueltas, "frase exacta" entre comillas y -palabra (o -"frase") para quitar lo que la tenga.
   Devuelve { si: [...], no: [...], tit } en minúsculas, sin tildes y con un solo espacio entre palabras */
function partesBusca_(q) {
  var sinT = function (x) { return String(x || '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/\\s+/g, ' ').trim(); };
  var r = { si: [], no: [], tit: false }, re = /(-?)"([^"]*)"?|(\\S+)/g, m;
  q = String(q || '');
  if (Q_TIT_RE.test(q)) { r.tit = true; q = q.replace(Q_TIT_RE, ''); }   // t: delante = solo en los títulos
  while ((m = re.exec(q))) {
    var neg = !!m[1], fr = m[2] !== undefined, w = fr ? m[2] : m[3];
    if (!fr && w.length > 1 && w.charAt(0) === '-') { neg = true; w = w.slice(1); }
    w = sinT(w.replace(/"/g, '')); if (!w || w === '-') continue;
    (neg ? r.no : r.si).push({ t: w, fr: fr });
  }
  // con varias palabras, las de una sola letra no cuentan (saldría todo)
  if (r.si.length > 1) { var l = r.si.filter(function (x) { return x.fr || x.t.length >= 2; }); if (l.length) r.si = l; }
  return r;
}
/* palabras de una búsqueda ya normalizadas como el texto de las tareas (sin espacios); en .no, las que hay que quitar */
function trozosBusca_(q) {
  var P = partesBusca_(q), tr = P.si.map(function (x) { return norm(x.t); });
  tr.no = P.no.map(function (x) { return norm(x.t); }); tr.tit = P.tit;
  return tr;
}
/* texto en el que se busca: todo (título, proyecto, notas, incidencias, etiquetas, subtareas y adjuntos) */
function txtBusca_(t) {
  return norm(t.titulo + ' ' + rutaNodo(t.lista) + ' ' + t.notas + ' ' + incDe(t.id).map(function (i) { return i.texto + ' ' + i.solucion; }).join(' ') + ' ' + t.etiquetas.join(' ') + ' ' + hijas(t.id).map(function (s) { return s.titulo; }).join(' ') + ' ' + adjDe(t.id).map(function (a) { return a.nombre; }).join(' '));
}
/* 🔤 solo títulos: nombre de la tarea, de sus subtareas y del proyecto / sección / mueble (sin notas, incidencias, etiquetas ni adjuntos) */
function txtTitulos_(t) { return norm(t.titulo + ' ' + rutaNodo(t.lista) + ' ' + hijas(t.id).map(function (s) { return s.titulo; }).join(' ')); }
function txtQ_(t, tr) { return tr.tit ? txtTitulos_(t) : txtBusca_(t); }
/* ¿un texto (ya pasado por norm) encaja con la búsqueda? alguna = basta con una de las palabras */
function pasaBusca_(txt, tr, alguna) {
  var esta = function (p) { return txt.indexOf(p) >= 0; };
  if ((tr.no || []).some(esta)) return false;
  return !tr.length || (alguna ? tr.some(esta) : tr.every(esta));
}
/* lo que se marca en amarillo: las palabras y frases buscadas, no las que se quitan con - */
function marcasBusca_(q) { return partesBusca_(q).si.map(function (x) { return x.t; }); }
/* 🎯 cuánto encaja una tarea: cuántas palabras tiene (en cualquier sitio), cuántas en su título y cuántas en el de una subtarea o su proyecto */
function relevancia_(t, trozos) {
  var txt = txtQ_(t, trozos), ti = norm(t.titulo), r = { n: 0, ti: 0, su: 0 };
  var su = norm(rutaNodo(t.lista) + ' ' + hijas(t.id).map(function (s) { return s.titulo; }).join(' '));
  trozos.forEach(function (p) { if (txt.indexOf(p) >= 0) r.n++; if (ti.indexOf(p) >= 0) r.ti++; else if (su.indexOf(p) >= 0) r.su++; });
  return r;
}
/* 🎯 orden de los resultados: primero las que tienen todas las palabras; dentro, las que tienen más en títulos
   (antes en el de la tarea que en el de una subtarea o el proyecto) y al final las que solo las tienen en notas, incidencias o adjuntos */
function ordenBusca_(lista) {
  var tr = trozosBusca_(UI.q), R = {};
  lista.forEach(function (t) { R[t.id] = relevancia_(t, tr); });
  lista.sort(function (a, b) { return (R[b.id].n - R[a.id].n) || (R[b.id].ti + R[b.id].su - R[a.id].ti - R[a.id].su) || (R[b.id].ti - R[a.id].ti) || ordenar(a, b); });
  return { tr: tr, R: R };
}
function ordenar(a, b) {
`);
  // --- vistas por proyecto (Proyectos, Asignadas…): buscando, los proyectos van por relevancia y, con varias palabras,
  //     en dos bloques: «Con todas las palabras» y «Solo con alguna palabra»
  h = rep(h, `  var lista = visibles(vista, conFiltros).sort(ordenar), porP = {}, sin = [];
  if (mio && !UI.mioHechas) lista = lista.filter(function (t) { return t.estado !== 'hecha'; });
  lista.forEach(function (t) { var pj = proyectoDe(t); if (pj) (porP[pj.id] = porP[pj.id] || []).push(t); else sin.push(t); });
  var filtrando = !mio && conFiltros !== false && !!(UI.q || UI.etiq.length || UI.prio.length);
  var bajo = !mio && hayNodo() && UI.nodo !== '__sin' ? setNodos() : null;
  var ps = proyectosTodos().filter(function (n) { return porP[n.id] || (vista === 'todo' && EDITA && !filtrando && UI.nodo !== '__sin' && (!bajo || bajo[n.id])); });
  return { ps: ps, porP: porP, sin: sin, filtrando: filtrando };`,
  `  var lista = visibles(vista, conFiltros).sort(ordenar);
  if (mio && !UI.mioHechas) lista = lista.filter(function (t) { return t.estado !== 'hecha'; });
  var filtrando = !mio && conFiltros !== false && !!(UI.q || UI.etiq.length || UI.prio.length);
  var bajo = !mio && hayNodo() && UI.nodo !== '__sin' ? setNodos() : null;
  var BQ = !mio && conFiltros !== false && UI.q ? ordenBusca_(lista) : null, alg = null, soloAlg = false;
  if (BQ && BQ.tr.length > 1) {
    var tod = lista.filter(function (t) { return BQ.R[t.id].n >= BQ.tr.length; }), al = lista.filter(function (t) { return BQ.R[t.id].n < BQ.tr.length; });
    if (tod.length && al.length) { lista = tod; alg = al; } else if (!tod.length && al.length) soloAlg = true;
  }
  var agrupa = function (lista) {
    var porP = {}, sin = [], pos = {};
    lista.forEach(function (t, i) { var pj = proyectoDe(t); if (pj) { (porP[pj.id] = porP[pj.id] || []).push(t); if (pos[pj.id] === undefined) pos[pj.id] = i; } else sin.push(t); });
    var ps = proyectosTodos().filter(function (n) { return porP[n.id] || (vista === 'todo' && EDITA && !filtrando && UI.nodo !== '__sin' && (!bajo || bajo[n.id])); });
    if (BQ) ps.sort(function (a, b) { return pos[a.id] - pos[b.id]; });   // 🎯 primero el proyecto con la tarea que mejor encaja
    return { ps: ps, porP: porP, sin: sin, filtrando: filtrando };
  };
  var D = agrupa(lista);
  if (alg) D.alg = agrupa(alg);
  D.soloAlg = soloAlg;
  return D;`);
  h = rep(h, "  D.ps.forEach(function (n) {\n    var ts = D.porP[n.id] || []",
    "  var bloque = function (D) {\n  D.ps.forEach(function (n) {\n    var ts = D.porP[n.id] || []");
  h = rep(h, "    h += '</div>';\n  }\n  $('lista').innerHTML = h;\n  marcaPegadas();",
    "    h += '</div>';\n  }\n  };\n" +
    "  if (D.alg) { h += '<div class=\"bqcab\">🎯 Con todas las palabras</div>'; bloque(D); h += '<div class=\"bqcab\">🔹 Solo con alguna palabra</div>'; bloque(D.alg); }\n" +
    "  else { if (D.soloAlg) h += '<div class=\"bqcab\">🔹 Ninguna tiene todas las palabras · estas tienen alguna</div>'; bloque(D); }\n" +
    "  $('lista').innerHTML = h;\n  marcaPegadas();");
  // --- vistas de lista (Esta semana, Atrasadas, En curso…): buscando, por relevancia y no por fechas
  h = rep(h, "  var grupos = {}, orden = [];\n  lista.forEach(function (t) {\n    var g = modo === 'ninguno' ? { k: '0', n: '' } : grupoDe(t, modo);",
    "  var grupos = {}, orden = [];\n" +
    "  // 🎯 buscando: por relevancia. Con varias palabras, dos grupos: con todas / solo con alguna\n" +
    "  var BQ = UI.q && UI.vista !== 'hechas' ? ordenBusca_(lista) : null;\n" +
    "  lista.forEach(function (t) {\n" +
    "    var g = BQ ? (BQ.tr.length < 2 ? { k: '0', n: '' } : BQ.R[t.id].n >= BQ.tr.length ? { k: '1', n: '🎯 Con todas las palabras' } : { k: '2', n: '🔹 Solo con alguna palabra' }) :\n" +
    "      modo === 'ninguno' ? { k: '0', n: '' } : grupoDe(t, modo);");
  // --- Gantt: la misma forma de buscar (todas las palabras, "frase", -palabra, t:)
  h = rep(h, "    if (q && norm(t.titulo + ' ' + (t.notas || '')).indexOf(q) < 0) return false;",
    "    if (q) { var trG = trozosBusca_(UI.q); if ((trG.length || trG.no.length) && !pasaBusca_(norm(t.titulo + (trG.tit ? ' ' + rutaNodo(t.lista) : ' ' + (t.notas || ''))), trG)) return false; }");
  // --- el cuadro: botón T ↔ t:, se desmarca al vaciar o cerrar, y búsquedas recientes
  h = rep(h, `function cierraBusca() { UI.busca = false; UI.q = ''; $('q').value = ''; guardaUI(); pinta(); }
$('q').addEventListener('input', function () { UI.q = $('q').value; UI.plegadasBusq = {}; pintaLista(); });
$('qx').onclick = function () { if (UI.q) { UI.q = ''; $('q').value = ''; pintaLista(); $('q').focus(); } else cierraBusca(); };`,
  `function cierraBusca() { UI.busca = false; UI.q = ''; $('q').value = ''; qTitSync(); guardaUI(); pinta(); }
/* 🔤 Solo títulos: el botón T y escribir «t:» delante son lo mismo (el botón pone o quita el «t:» del cuadro) */
function qTitSync() { var on = Q_TIT_RE.test($('q').value); $('qtit').classList.toggle('on', on); $('qtit').setAttribute('aria-pressed', on ? 'true' : 'false'); }
$('qtit').onclick = function () {
  var v = $('q').value;
  $('q').value = Q_TIT_RE.test(v) ? v.replace(Q_TIT_RE, '') : 't:' + v.replace(/^\\s+/, '');
  $('q').dispatchEvent(new Event('input')); $('q').focus();
};
$('q').addEventListener('input', function () { var v = $('q').value; qTitSync(); var Pq = partesBusca_(v); UI.q = Pq.si.length || Pq.no.length ? v : ''; UI.plegadasBusq = {}; pintaLista(); });
$('qx').onclick = function () { if (UI.q || $('q').value) { UI.q = ''; $('q').value = ''; qTitSync(); pintaLista(); $('q').focus(); } else cierraBusca(); };
/* 🕘 Búsquedas recientes: al pinchar en el buscador vacío salen las 5 últimas (se guardan en este dispositivo) */
var QREC_K = 'pe_busq_recientes', QREC_T = null;
function qRecientes() { try { return JSON.parse(localStorage.getItem(QREC_K) || '[]').filter(function (x) { return typeof x === 'string' && x.trim(); }); } catch (e) { return []; } }
function qRecGuarda(L) { try { localStorage.setItem(QREC_K, JSON.stringify(L.slice(0, 5))); } catch (e) {} }
function qRecApunta(v) {
  v = String(v || '').replace(/\\s+/g, ' ').trim(); if (norm(v).length < 2) return;
  var P = partesBusca_(v); if (!P.si.length && !P.no.length) return;   // «t:» solo no es una búsqueda
  var L = qRecientes(), u = L[0] && norm(L[0]), n = norm(v);
  if (u && (n.indexOf(u) === 0 || u.indexOf(n) === 0)) L.shift();   // seguías escribiendo la misma búsqueda: se queda la última versión
  L = L.filter(function (x) { return norm(x) !== n; }); L.unshift(v); qRecGuarda(L);
}
function qRecPinta() {
  var box = $('qrec'), L = qRecientes();
  if ($('q').value.trim() || !L.length || document.activeElement !== $('q')) { box.className = 'qrec'; box.innerHTML = ''; return; }
  box.innerHTML = '<div class="qrt">🕘 Búsquedas recientes</div>' + L.map(function (x, i) {
    return '<div class="qri"><button class="qrq" data-qr="' + i + '">🔎 ' + esc(x) + '</button><button class="qrx" data-qrx="' + i + '" title="Quitar de recientes">✕</button></div>';
  }).join('');
  box.className = 'qrec on';
}
qTitSync();
$('q').addEventListener('focus', qRecPinta);
$('q').addEventListener('click', qRecPinta);
$('q').addEventListener('input', function () { qRecPinta(); clearTimeout(QREC_T); var v = $('q').value; QREC_T = setTimeout(function () { qRecApunta(v); }, 1500); });
$('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') qRecApunta($('q').value); if (e.key === 'Escape') { $('qrec').className = 'qrec'; } });
$('q').addEventListener('blur', function () { qRecApunta($('q').value); setTimeout(qRecPinta, 150); });
$('qrec').addEventListener('mousedown', function (e) { e.preventDefault(); });   // que el buscador no pierda el foco al pinchar
$('qrec').addEventListener('click', function (e) {
  var b = e.target.closest('[data-qr],[data-qrx]'); if (!b) return; e.stopPropagation();
  var L = qRecientes();
  if (b.dataset.qrx !== undefined) { L.splice(+b.dataset.qrx, 1); qRecGuarda(L); qRecPinta(); return; }
  var v = L[+b.dataset.qr]; if (!v) return;
  $('q').value = v; $('q').dispatchEvent(new Event('input')); qRecApunta(v); qRecPinta();
});`);
  return h;
}

module.exports = { codigo, pagina };

// node web/buscador.js → lo aplica a index.html y servidor.js ya generados (y cambia la versión para que se recarguen)
if (require.main === module) {
  const fs = require('fs'), path = require('path'), crypto = require('crypto');
  const B = path.join(__dirname, '..');
  const rep = (s, a, b, n = 1) => {
    const c = s.split(a).length - 1;
    if (c !== n) { console.error('No encuentro (' + c + ' veces, esperaba ' + n + '): ' + JSON.stringify(a.slice(0, 120))); process.exit(1); }
    return s.split(a).join(b);
  };
  const lee = f => fs.readFileSync(path.join(B, f), 'utf8');
  const servidor = codigo(lee('servidor.js'), rep), arranque = lee('arranque.js');
  let h = pagina(lee('index.html'), rep);
  const v0 = (h.match(/servidor\.js\?v=([0-9a-f]+)/) || [])[1];
  const v = crypto.createHash('md5').update(servidor + arranque).digest('hex').slice(0, 8);
  h = rep(h, 'servidor.js?v=' + v0, 'servidor.js?v=' + v);
  h = rep(h, 'arranque.js?v=' + v0, 'arranque.js?v=' + v);
  h = h.replace(/\/\*build:(\d+)\*\/\(function\(\)\{try\{var B="\1"/, () => { const b = String(Math.floor(Date.now() / 1000)); return '/*build:' + b + '*/(function(){try{var B="' + b + '"'; });
  fs.writeFileSync(path.join(B, 'servidor.js'), servidor, 'utf8');
  fs.writeFileSync(path.join(B, 'index.html'), h, 'utf8');
  console.log('OK buscador aplicado · versión ' + v);
}
