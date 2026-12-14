// Construye la web de Producción Europea (nivel 2 completo) a partir del código de Apps Script (carpeta ../produccion)
//   node build.js [carpeta de Apps Script]
// Genera index.html, servidor.js y arranque.js. Si algo del original ha cambiado y no encaja, para con un aviso.
'use strict';
// Las librerías (supabase.js, xlsx.full.min.js) se sirven desde este repo, no desde cdn.jsdelivr.net:
// algunos operadores españoles bloquean jsDelivr y la web no abría. Su huella SRI está en las etiquetas <script>.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const B = __dirname;
const SRC = path.resolve(process.argv[2] || path.join(B, '..', 'produccion'));
const lee = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
const escribe = (f, s) => fs.writeFileSync(path.join(B, f), s, 'utf8');

function rep(s, a, b, n = 1) {
  const c = s.split(a).length - 1;
  if (c !== n) { console.error('No encuentro (' + c + ' veces, esperaba ' + n + '): ' + JSON.stringify(a.slice(0, 120))); process.exit(1); }
  return s.split(a).join(b);
}

/* =====================================================================
 * 1) El «servidor»: Código.gs con los permisos nuevos
 *    · Todos (activos) ven todo y crean/editan proyectos y tareas.
 *    · Asignar tareas, ⚙️ Opciones, corregir horas, resolver incidencias y archivar: Admin y Jefe Dpto.
 *    · Borrar: el jefe, o quien lo creó.
 * ===================================================================== */
let c = lee(SRC, 'Código.js');
// sin límite por celda: no hacen falta «notas largas»
c = rep(c, 'const NOTA_MAX = 45000,', 'const NOTA_MAX = 1e9,');
// getData: cada uno ve todo (antes un operario solo veía lo suyo)
c = rep(c, "  if (!yo.jefe) {\n    // cada diseñador ve solo lo suyo", "  if (false) {\n    // cada diseñador ve solo lo suyo");
c = rep(c, "    if (!yo.jefe && !mine) return;\n", '');
c = rep(c, 'personas: yo.jefe ? personas : personas.filter(p => p.email === yo.email),', 'personas: personas,');
c = rep(c, "avisados: yo.jefe ? avisados_() : null };", "avisados: yo.jefe ? avisados_() : null, creados: yo.jefe ? {} : creados_() };");
// guardar una tarea: cualquiera puede cambiarla entera, menos los responsables (eso lo vigila ajustaAsig_)
c = rep(c, `  if (!yo.jefe) {
    // un diseñador solo puede cambiar el estado y las notas de lo que tiene asignado
    const filas = leer_('Tareas');
    const f = filas.find(x => String(x.id) === String(t.id));
    if (!f || !esMia_(f, filas, yo)) throw new Error('Esa tarea no es tuya');
    noGenSinJefe_(f, yo);
    const p = { id: t.id };
    ['estado', 'fase', 'notas', 'incidencias'].forEach(k => { if (t[k] !== undefined) p[k] = t[k]; });
    t = p;
  }`, `  if (!yo.jefe) { const f0 = leer_('Tareas').find(x => String(x.id) === String(t.id)); if (f0) noGenSinJefe_(f0, yo); }`);
c = rep(c, "function guardarTarea_(t) {\n", "function guardarTarea_(t) {\n  t = ajustaAsig_(t);\n");
c = rep(c, "function anadirVarias(lista) {\n  exigeJefe_();", "function anadirVarias(lista) {\n  exigeYo_();");
c = rep(c, "if (!f || !esMia_(f, filas, yo)) throw new Error('Esa tarea no es tuya'); noGenSinJefe_(f, yo); }", "if (f) noGenSinJefe_(f, yo); }");
c = rep(c, "function cambiarVarias(ids, cambios) {\n  exigeJefe_();",
  "function cambiarVarias(ids, cambios) {\n  const yoCV = exigeYo_();\n  if (!yoCV.jefe && cambios && (cambios.responsables !== undefined || cambios.respMas || cambios.respMenos)) throw new Error('Solo el Admin o el Jefe Dpto. pueden asignar tareas');");
c = rep(c, "function borrarVarias(ids) {\n  exigeJefe_();\n  ids = [].concat(ids || []).map(String).filter(Boolean);",
  "function borrarVarias(ids) {\n  ids = [].concat(ids || []).map(String).filter(Boolean);\n  exigeBorrar_('Tareas', conHijas_(ids), 'las tareas');");
c = rep(c, "function borrarTarea(id) {\n  exigeJefe_();", "function borrarTarea(id) {\n  exigeBorrar_('Tareas', conHijas_([String(id)]), 'las tareas');");
c = rep(c, "function duplicarTarea(id) {\n  exigeJefe_();", "function duplicarTarea(id) {\n  exigeYo_();");
// un operario puede tocar (incidencias, adjuntos) cualquier tarea; las generales siguen siendo del jefe
c = rep(c, "  if (!f || !esMia_(f, filas, yo)) throw new Error('Esa tarea no es tuya');\n  noGenSinJefe_(f, yo);\n  return yo;", "  if (!f) throw new Error('No encuentro la tarea');\n  noGenSinJefe_(f, yo);\n  return yo;");
// Informes, Dirección e historial de horas: para todos y de todos
c = rep(c, "    if (!yo.jefe && email !== yo.email) return;\n", '', 2);
c = rep(c, "    if (yo.jefe && f.email && email !== String(f.email).toLowerCase()) return;", "    if (f.email && email !== String(f.email).toLowerCase()) return;");
c = rep(c, `  if (!yo.jefe) {
    const f = filasT.find(x => String(x.id) === String(id));
    if (!f || !esMia_(f, filasT, yo)) throw new Error('Esa tarea no es tuya');
  }
`, '');
c = rep(c, "function panelDireccion(f) {\n  f = f || {};\n  exigeJefe_();", "function panelDireccion(f) {\n  f = f || {};\n  exigeYo_();");
// Proyectos: crearlos, renombrarlos, moverlos, duplicarlos y sus fechas, cualquiera; borrarlos, el jefe o quien los creó
c = rep(c, "function guardarNodo(o) {\n  exigeJefe_();", "function guardarNodo(o) {\n  exigeYo_();");
c = rep(c, "function borrarNodo(id) {\n  exigeJefe_();", "function borrarNodo(id) {\n  exigeBorrar_('Listas', ramaDe_(id), 'los proyectos');");
c = rep(c, "function duplicarNodo(id) {\n  exigeJefe_();", "function duplicarNodo(id) {\n  exigeYo_();");
c = rep(c, "function moverNodo(id, padre, indice) {\n  exigeJefe_();", "function moverNodo(id, padre, indice) {\n  exigeYo_();");
c = rep(c, "function moverFechas(lista, nodos) {\n  exigeJefe_();", "function moverFechas(lista, nodos) {\n  exigeYo_();");
c = rep(c, "function pasarAProduccion(tareaId, modeloId, nombre) {\n  exigeJefe_();", "function pasarAProduccion(tareaId, modeloId, nombre) {\n  exigeYo_();");
// los textos que hablaban de la hoja de Google
c = rep(c, "'Esa tarea no es tuya'", "'Esa tarea no está asignada a ti'", (c.split("'Esa tarea no es tuya'").length - 1));
// 🧹 Datos por completar: el último día que cada persona apuntó horas
c = rep(c, "  return { hoy: hoy, ahoraMs: ahora, lunes: lunes, mes1: mes1, personas: personas,", "  return { ultDia: ultDiaReg_(), hoy: hoy, ahoraMs: ahora, lunes: lunes, mes1: mes1, personas: personas,");

// 🔎 buscador mejorado (archivadas): ver web/buscador.js
const BUSCADOR = require('./web/buscador.js');
c = BUSCADOR.codigo(c, rep);

const servidor = lee(B, 'web', 'servidor_ini.js') + '\n' + c + '\n' + lee(B, 'web', 'servidor_fin.js');
const arranque = lee(B, 'web', 'arranque.js');
escribe('servidor.js', servidor);
escribe('arranque.js', arranque);
const v = crypto.createHash('md5').update(servidor + arranque).digest('hex').slice(0, 8);
const BUILD = String(Math.floor(Date.now() / 1000));

/* =====================================================================
 * 2) La página: Index.html hablando con el servidor de la página
 * ===================================================================== */
let h = lee(SRC, 'Index.html');
h = rep(h, 'var UID = <?!= JSON.stringify(uid) ?>;', "var UID = '';");
h = rep(h, 'var QR_T = <?!= JSON.stringify(qr) ?>;', 'var QR_T = paramWeb("t");');
h = rep(h, 'var VER_T = <?!= JSON.stringify(ver) ?>, VER_HECHO = false;', 'var VER_T = paramWeb("v"), VER_HECHO = false;');
if (/<\?/.test(h)) { console.error('Queda una etiqueta <? ?> de Apps Script sin resolver'); process.exit(1); }
h = h.replace('<base target="_top">\n', '');
// google.script.run → el servidor de la página
h = rep(h, `    return new Promise(function (ok, ko) {
      var r = google.script.run
        .withSuccessHandler(function (x) { if (x && typeof x === 'object' && x.tareas) { x.__seq = seq; ULT_RECIBIDO = Math.max(ULT_RECIBIDO, seq); } fin(); ok(x); })
        .withFailureHandler(function (e) { fin(); toast('⚠️ ' + (e && e.message ? e.message : e)); ko(e); });
      if (typeof r[fn] !== 'function') { fin(); toast('⚠️ Tu Apps Script no tiene «' + fn + '»: pega el Code.gs nuevo y crea una «Nueva versión» del despliegue'); ko(new Error('falta ' + fn)); return; }
      r[fn].apply(r, args);
    });`, `    return SERVIDOR.llamar(fn, args).then(function (x) { if (x && typeof x === 'object' && x.tareas) { x.__seq = seq; ULT_RECIBIDO = Math.max(ULT_RECIBIDO, seq); } fin(); return x; },
      function (e) { fin(); toast('⚠️ ' + (e && e.message ? e.message : e)); throw e; });`);

/* ---- permisos en pantalla: EDITA = cualquier persona activa; JEFE = Admin / Jefe Dpto. ---- */
h = rep(h, "var YO = { email: '', nombre: '', rol: '', jefe: false }, JEFE = false,", "var YO = { email: '', nombre: '', rol: '', jefe: false }, JEFE = false, EDITA = false,");
h = rep(h, "  YO = S.yo || YO; JEFE = !!YO.jefe;", "  YO = S.yo || YO; JEFE = !!YO.jefe; EDITA = !!(YO && YO.email);");
h = rep(h, "  document.body.classList.toggle('disenador', !JEFE);\n  ['bSel', 'bTags'].forEach(function (i) { $(i).style.display = JEFE ? '' : 'none'; });",
           "  document.body.classList.toggle('disenador', !EDITA);\n  $('bSel').style.display = EDITA ? '' : 'none'; $('bTags').style.display = JEFE ? '' : 'none';");
// pestañas: todos ven Proyectos, Mis tareas, Dirección e Informes; ⚙️ Opciones, solo jefes
h = rep(h, "  if (!JEFE && (UI.vista === 'informes' || UI.vista === 'opciones' || UI.vista === 'direccion')) UI.vista = 'mio';", "  if (!JEFE && UI.vista === 'opciones') UI.vista = 'mio';\n  if (!JEFE && UI.vista === 'archivadas') UI.vista = 'todo';");
h = rep(h, 'title="Actualizar: lee la hoja de nuevo"', 'title="Actualizar: lee los datos de nuevo"');
h = rep(h, "].filter(function (x) { return JEFE || (x.k !== 'informes' && x.k !== 'opciones' && x.k !== 'direccion'); });", "].filter(function (x) { return JEFE || x.k !== 'opciones'; });");
h = rep(h, "  $('bSel').style.display = ((JEFE && uso) || UI.vista === 'mio') ? '' : 'none';", "  $('bSel').style.display = ((EDITA && uso) || UI.vista === 'mio') ? '' : 'none';");
h = rep(h, "  document.querySelector('.quick').style.display = (JEFE && uso) ? '' : 'none';", "  document.querySelector('.quick').style.display = (EDITA && uso) ? '' : 'none';");
h = rep(h, "(vista === 'todo' && JEFE && !filtrando", "(vista === 'todo' && EDITA && !filtrando");
// fecha prevista y arrastrar filas: cualquiera
h = rep(h, "    fe.push(JEFE && t.estado !== 'hecha' ? '<button class=\"' + clsP + '\" data-fp=", "    fe.push(EDITA && t.estado !== 'hecha' ? '<button class=\"' + clsP + '\" data-fp=");
h = rep(h, "  } else if (JEFE && t.estado !== 'hecha') fe.push('<button class=\"fbtn add\" data-fp=", "  } else if (EDITA && t.estado !== 'hecha') fe.push('<button class=\"fbtn add\" data-fp=");
h = rep(h, "(JEFE && DND_OK && !esSub && !t.padre && S.listas ? ' draggable=\"true\"' : '')", "(EDITA && DND_OK && !esSub && !t.padre && S.listas ? ' draggable=\"true\"' : '')");
h = rep(h, "  if (!JEFE && (d.dot || d.lst || d.mad || d.etq || d.fh || d.fp || d.addsub || d.del || d.arc || d.star)) { ev.stopPropagation(); return; }",
  "  if (!EDITA && (d.dot || d.lst || d.mad || d.etq || d.fh || d.fp || d.addsub || d.del || d.arc || d.star)) { ev.stopPropagation(); return; }\n" +
  "  if (!JEFE && (d.arc || (d.del && !(S.creados || {})[d.del]))) { ev.stopPropagation(); toast(d.arc ? 'Archivar es cosa del Admin o el Jefe Dpto.' : 'Solo puedes borrar las tareas que has creado tú'); return; }");
// barra de selección: prioridad y etiqueta para todos; avisar por correo, solo jefes
h = rep(h, "    (JEFE ? PRIO.map(function (p) { return '<button class=\"sbb\" data-sbp=", "    (EDITA ? PRIO.map(function (p) { return '<button class=\"sbb\" data-sbp=");
h = rep(h, "    (JEFE ? '<button class=\"sbb\" id=\"sbEtq\"", "    (EDITA ? '<button class=\"sbb\" id=\"sbEtq\"");
h = rep(h, "  if (!JEFE) return;\n  bar.querySelectorAll('[data-sbp]')", "  if (!EDITA) return;\n  bar.querySelectorAll('[data-sbp]')");
// árbol de proyectos: editar (crear, renombrar, mover) cualquiera
h = rep(h, "(JEFE ? '<button class=\"mini\" id=\"arbEd\">'", "(EDITA ? '<button class=\"mini\" id=\"arbEd\">'");
h = rep(h, "      if (!JEFE || !id || id === '__sin' || !nodoDe(id) || /^tmp/.test(id)) return;", "      if (!EDITA || !id || id === '__sin' || !nodoDe(id) || /^tmp/.test(id)) return;");
h = rep(h, "qrb = JEFE && nd ?", "qrb = EDITA && nd ?");
h = rep(h, "function popPrevista(el, id) {\n  var t = porId(id); if (!t || !JEFE) return;", "function popPrevista(el, id) {\n  var t = porId(id); if (!t || !EDITA) return;");
// ficha de la tarea: todo editable menos los responsables
h = rep(h, "  if (!id && !JEFE) return;\n  var nl = nodoDe(UI.nodo);", "  if (!id && !EDITA) return;\n  var nl = nodoDe(UI.nodo);");
h = rep(h, "(t.id && t.tablero && !JEFE ? t.tablero : tbDeLista(t.lista))", "(t.id && t.tablero && !EDITA ? t.tablero : tbDeLista(t.lista))");
h = rep(h, "madre = esSub ? porId(t.padre) : null, L = JEFE;", "madre = esSub ? porId(t.padre) : null, L = EDITA;");
h = rep(h, "  // responsables\n  var ps = (S.personas || []).filter(function (p) { return p.activo; });\n  if (L) {", "  // responsables\n  var ps = (S.personas || []).filter(function (p) { return p.activo; });\n  if (JEFE) {");
h = rep(h, "(!esSub && t.estado === 'hecha' ? '<button class=\"btn\" id=\"eArc\">🗄️ Archivar</button>' : '') + '<button class=\"btn red\" id=\"eDel\">Borrar</button>'",
           "(!esSub && t.estado === 'hecha' && JEFE ? '<button class=\"btn\" id=\"eArc\">🗄️ Archivar</button>' : '') + (JEFE || (S.creados || {})[t.id] ? '<button class=\"btn red\" id=\"eDel\">Borrar</button>' : '')");
h = rep(h, "  if (JEFE) {\n    o = { id: ED.id || ED.nid,", "  if (EDITA) {\n    o = { id: ED.id || ED.nid,");
h = rep(h, "fase: ED.fase || '', responsables: ED.responsables || [] };\n", "fase: ED.fase || '' };\n    if (JEFE) o.responsables = ED.responsables || [];\n");
h = rep(h, "  if (!nueva && JEFE) { var t0 = porId(ED.id);", "  if (!nueva && EDITA) { var t0 = porId(ED.id);");
// Informes y Dirección: de todos, para todos (corregir horas sigue siendo del jefe)
h = rep(h, "P = JEFE ? agrupaInf(F, function (f) { return f.email; }", "P = EDITA ? agrupaInf(F, function (f) { return f.email; }");
h = rep(h, "  if (JEFE && P.length) h += graficoP(", "  if (EDITA && P.length) h += graficoP(");
h = rep(h, "    if (JEFE) h += filtroInf('p', '👤 Personas'", "    if (EDITA) h += filtroInf('p', '👤 Personas'");
h = rep(h, "(JEFE ? ' · ' + esc(f.persona) : '')", "(EDITA ? ' · ' + esc(f.persona) : '')");
h = rep(h, "esc([JEFE ? r.persona : '',", "esc([EDITA ? r.persona : '',");
h = rep(h, "  if (DIR.pidiendo || !JEFE) return;", "  if (DIR.pidiendo || !EDITA) return;");
h = rep(h, "  if (!JEFE) { UI.vista = 'mio'; pinta(); return; }", "  if (!EDITA) { UI.vista = 'mio'; pinta(); return; }");
// 📊 Gantt, 📅 Calendario y 🚚 Instalaciones: mover fechas, cualquiera
[["(JEFE ? 'Arrastra las barras para cambiar fechas' : 'Proyecto / tarea')", 1],
 ["(esG && x.nivel === 0 && JEFE && x.id !== '__sin' ?", 1],
 ["(JEFE ? 'arrastra →' : 'sin fechas')", 1],
 ["(JEFE && (!esG || (x.nivel === 0 && x.id !== '__sin')) ?", 1],
 ["      if (!esG && JEFE) bar +=", 1],
 ["marker-end=\"url(#' + (mal ? 'gArR' : 'gAr') + ')\"/>' + (JEFE ?", 1],
 ["(JEFE && g.ini !== null ? '<div class=\"tnote\">", 1],
 ["    if (dp && JEFE) {", 1],
 ["    if (!JEFE || e.button > 0 || (!b && !nw)) return;", 1],
 ["    (JEFE ? '<button class=\"mini\" id=\"depAdd\">", 1],
 ["(JEFE ? '<span>Arrastra una tarea a otro día para cambiar su fecha</span>' : '')", 1],
 ["(JEFE && !x.hecha ? ' draggable=\"true\"' : '')", 1],
 ["(x.i.origen !== 'manual' ? ' deduc' : '') + '\" data-ipj=\"' + esc(x.n.id) + '\"' + (JEFE ?", 1],
 ["(JEFE ? '<span>Arrastra una instalación a otro día para moverla</span>'", 1],
 ["(JEFE ? '<button class=\"mini\" data-iplz=", 1],
 ["  var cal = document.querySelector('.ical'); if (!cal || !JEFE) return;", 1]
].forEach(([a, n]) => { h = rep(h, a, a.split('JEFE').join('EDITA'), n); });
{ // el calendario (cal) también tiene su «if (JEFE) {» para arrastrar
  const i = h.indexOf('function enlazaCal('); const j = i >= 0 ? h.indexOf('    if (JEFE) {', i) : -1;
  if (i < 0 || j < 0 || j - i > 8000) { console.error('No encuentro el arrastre del calendario'); process.exit(1); }
  h = h.slice(0, j) + '    if (EDITA) {' + h.slice(j + '    if (JEFE) {'.length);
}
// adjuntos: las miniaturas de los nuevos (Storage) se ven directamente
h = rep(h, "'<div class=\"foto\"><a href=\"' + esc(a.url) + '\" target=\"_blank\" rel=\"noopener\"><img src=\"https://drive.google.com/thumbnail?id=' + encodeURIComponent(a.file_id) + '&sz=w300\"",
           "'<div class=\"foto\"><a href=\"' + esc(a.url) + '\" target=\"_blank\" rel=\"noopener\"><img src=\"' + (/^sb:/.test(a.file_id) ? esc(a.url) : 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(a.file_id) + '&sz=w300') + '\"");
// informe en Excel: se descarga directamente
h = rep(h, `'<div class="note" style="margin-bottom:12px"><b>' + esc(r.nombre) + '</b><br>Está en tu Drive, en la carpeta «Informes de horas». Tiene una pestaña por cada listado, con totales y gráficos, y los registros con filtro.</div>' +
    '<div class="line" style="flex-direction:column;align-items:stretch;gap:8px"><a class="btn pri" href="' + esc(r.url) + '" target="_blank" rel="noopener" style="text-align:center;text-decoration:none">📗 Abrir en Google Sheets</a>' +
    '<a class="btn" href="' + esc(r.xlsx) + '" target="_blank" rel="noopener" style="text-align:center;text-decoration:none">⬇ Descargar como Excel (.xlsx)</a></div>';`,
`'<div class="note" style="margin-bottom:12px"><b>' + esc(r.nombre) + '</b><br>Tiene una pestaña por cada listado, con totales, y los registros.</div>' +
    '<div class="line" style="flex-direction:column;align-items:stretch;gap:8px"><a class="btn pri" href="' + esc(r.xlsx) + '" download="' + esc(r.archivo || 'Informe.xlsx') + '" style="text-align:center;text-decoration:none">⬇ Descargar Excel (.xlsx)</a></div>';`);
// textos que hablaban de la hoja de Google
h = rep(h, "(S.url ? '<div class=\"note\"><a href=\"' + esc(S.url) + '\" target=\"_blank\" rel=\"noopener\">📄 Abrir la hoja de Google</a></div>' : '')", "''");
h = rep(h, "toast('🔄 Datos actualizados desde la hoja')", "toast('🔄 Datos actualizados')");
// la papelera de cada fila: solo a quien puede borrarla (el jefe o quien la creó)
h = rep(h, `'<button class="act del" data-del="' + t.id + '" title="Borrar">🗑</button></span>' +`,
  `(JEFE || (S.creados || {})[t.id] ? '<button class="act del" data-del="' + t.id + '" title="Borrar">🗑</button>' : '') + '</span>' +`);
// 📈 Previsión: pestaña nueva (la ven todos) · 🧹 Datos por completar en Visión General
h = rep(h, "{ v: 'direccion', n: '🧭 Visión General' },", "{ v: 'direccion', n: '🧭 Visión General' }, { v: 'prevision', n: '📈 Previsión' },");
h = rep(h, "function topDe(v) { return v === 'mio' || v === 'direccion' ||", "function topDe(v) { return v === 'mio' || v === 'direccion' || v === 'prevision' ||");
h = rep(h, "    { k: 'direccion', v: 'direccion', n: '🧭 Visión General', c: '' },\n", "    { k: 'direccion', v: 'direccion', n: '🧭 Visión General', c: '' },\n    { k: 'prevision', v: 'prevision', n: '📈 Previsión', c: '' },\n");
h = rep(h, "UI.vista === 'fases' || UI.vista === 'direccion' ||", "UI.vista === 'fases' || UI.vista === 'direccion' || UI.vista === 'prevision' ||");
h = rep(h, "  if (UI.vista === 'direccion') { pintaDireccion(); return; }", "  if (UI.vista === 'direccion') { pintaDireccion(); return; }\n  if (UI.vista === 'prevision') { pintaPrevision(); return; }");
h = rep(h, "  h += '<div class=\"drg2\">' + (hp || '') + he + '</div>';", "  h += dirCalidad(R);\n  h += '<div class=\"drg2\">' + (hp || '') + he + '</div>';");
h = rep(h, "      var g = el.dataset.drgo;\n", "      var g = el.dataset.drgo;\n      if (g.indexOf('cal:') === 0) { calVer(g.slice(4)); return; }\n");
h = rep(h, "});\n</script>\n</body>", "});\n" + lee(B, 'web', 'paneles.js') + "\n</script>\n</body>");
h = rep(h, '</style>', `
/* 🧹 datos por completar · 📈 previsión */
.pvtop{margin-bottom:12px}.pvfrase{font-size:14px;line-height:1.55;margin:8px 0 2px;color:var(--tx)}.pvfrase b{font-weight:650}.pvfren{font-size:11px;background:#FEF3C7;color:#92400E;border-radius:999px;padding:1px 8px;font-weight:600}.pvhalo{paint-order:stroke;stroke:var(--card);stroke-width:4px;stroke-linejoin:round}.pvk{cursor:pointer;transition:box-shadow .15s}.pvk:hover{border-color:#C9CFDB}.pvk.sel{box-shadow:0 0 0 2px var(--ac)}
.pvfil{display:flex;align-items:center;gap:10px;justify-content:space-between;background:var(--acs);border-radius:12px;padding:8px 12px;margin-bottom:12px;font-size:14px}
.pvvolver{position:fixed;left:50%;transform:translateX(-50%);bottom:84px;z-index:120;background:var(--ac);color:#fff;border:0;border-radius:999px;padding:10px 18px;font-weight:600;font-size:14px;box-shadow:0 4px 14px #4F46E555;cursor:pointer}.pvtop .drkpis{margin-bottom:0}
.calv{font-size:12px;color:var(--ac);font-weight:600;flex:none}
.callist{max-height:70vh;overflow:auto}.calg{margin:12px 0 4px;font-size:14px}
.calt{display:flex;flex-direction:column;gap:1px;padding:8px 10px;border-radius:8px;border:1px solid var(--bd);margin-bottom:5px;font-size:14px}.calt[data-calt],.calt[data-caln]{cursor:pointer}.calt[data-calt]:hover,.calt[data-caln]:hover{background:#F3F4F8}.calt small{color:var(--tx2);font-size:12px}
.pvcab{display:flex;align-items:center;gap:8px;cursor:pointer;flex-wrap:wrap}.pvcab b{font-size:15px}.pvpq{flex:1 1 220px}.pvfl{color:var(--tx2);width:14px;text-align:center}
.pvtipo{font-size:11px;background:var(--acs);color:var(--ac);border-radius:999px;padding:1px 8px;font-weight:600}
.pvp.rojo{border-left:4px solid var(--late)}.pvp.ambar,.pvp.parado,.pvp.sinfecha{border-left:4px solid #F59E0B}.pvp.verde{border-left:4px solid #16A34A}
.pvdat{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:10px 0 4px}
.pvdat>div{display:flex;flex-direction:column;min-width:0}.pvdat small{font-size:11px;color:var(--tx2);text-transform:uppercase;letter-spacing:.03em}.pvdat b{font-size:17px;margin:1px 0}.pvdat span{font-size:12px;color:var(--tx2)}
@media (max-width:640px){.pvdat{grid-template-columns:repeat(2,minmax(0,1fr))}}
.pvsvg{width:100%;height:auto;display:block;margin-top:6px;overflow:visible}
.pvgrid{stroke:var(--bd);stroke-width:1}.pvax{font-size:11px;fill:var(--tx2)}.pvb{font-weight:600;fill:var(--tx)}
.pvhoy{stroke:var(--tx2);stroke-width:1;stroke-dasharray:2 3}.pvent{stroke:var(--tx);stroke-width:1.5}
.pvreal{fill:none;stroke:var(--ac);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.pvpt{fill:var(--ac);stroke:var(--card);stroke-width:2}
.pvrit{stroke:var(--ac);stroke-width:2;stroke-dasharray:6 5;opacity:.75}.pvnec{stroke:var(--tx2);stroke-width:2;stroke-dasharray:1 4;stroke-linecap:round}
.pvley{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--tx2);margin:2px 0 6px}.pvley span{display:flex;align-items:center;gap:5px}
.pvley i{display:inline-block;width:20px;height:0;border-top:2px solid var(--ac)}.pvley i.lrit{border-top-style:dashed;opacity:.75}.pvley i.lnec{border-top:2px dotted var(--tx2)}
</style>`);
// arranque: primero entrar con Google
h = rep(h, "var COPIA0 = leeCopia();\nif (COPIA0) { S = COPIA0; aplicaYo(); pinta(); }\nelse $('lista').innerHTML = '<div class=\"empty\"><div>⏳</div>Cargando tareas…</div>';\nrun('getData').then(setData);\n",
           "var COPIA0 = null;\n$('lista').innerHTML = '<div class=\"empty\"><div>⏳</div>Cargando tareas…</div>';\n" +
           "arrancarWeb(function () { UID = YO_WEB; COPIA0 = leeCopia(); if (COPIA0) { S = COPIA0; aplicaYo(); pinta(); } run('getData').then(setData); });\n");
h = rep(h, '</head>', `<meta name="theme-color" content="#4F46E5">
<link rel="icon" href="icon.svg"><link rel="apple-touch-icon" href="icon.svg"><link rel="manifest" href="manifest.json">
<style>
.entrada{position:fixed;inset:0;z-index:300;background:#F6F7FB;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.entrada h1{margin:0;font-size:24px;color:#1E2230}.entrada p{margin:0;color:#6B7385;max-width:360px;line-height:1.5}
.entrada .google{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #E4E7EE;border-radius:12px;padding:12px 20px;font-weight:600;font-size:15px;box-shadow:0 2px 8px #0001;cursor:pointer}
.entrada .sec{background:none;border:1px solid #E4E7EE;border-radius:10px;padding:8px 14px;cursor:pointer}
</style>
<script src="supabase.js" integrity="sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV"></script>
<script src="xlsx.full.min.js" integrity="sha384-vtjasyidUo0kW94K5MXDXntzOJpQgBKXmE7e2Ga4LG0skTTLeBi97eFAXsqewJjw" defer></script>
<script src="servidor.js?v=${v}"></script>
<script src="arranque.js?v=${v}"></script>
</head>`);
h = rep(h, '<body>', '<body>\n<div class="entrada" id="entrada"><div style="font-size:54px">🎨</div><h1>Producción Europea</h1><p>Cargando…</p></div>');
// GitHub guarda la página en caché unos minutos: si hay una versión más nueva, se recarga sola (una vez)
h = h.replace('<head>', '<head>\n<script>/*build:' + BUILD + '*/(function(){try{var B="' + BUILD + '";' +
  'fetch(location.pathname,{cache:"no-cache"}).then(function(r){return r.text()}).then(function(t){' +
  'var m=t.match(/\\/\\*build:(\\d+)\\*\\//);if(m&&m[1]!==B&&sessionStorage.getItem("pe_rec")!==m[1]){sessionStorage.setItem("pe_rec",m[1]);location.reload()}' +
  '}).catch(function(){})}catch(e){}})();</script>');
// 🔎 buscador mejorado (varias palabras, "frase", -palabra, solo títulos, recientes): ver web/buscador.js
h = BUSCADOR.pagina(h, rep);
escribe('index.html', h);
console.log('OK index.html ' + Math.round(h.length / 1024) + ' KB · servidor.js ' + Math.round(servidor.length / 1024) + ' KB');
