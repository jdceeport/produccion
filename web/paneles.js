
// ===================== Paneles nuevos (web nivel 2): 🧹 datos por completar y 📈 Previsión =====================

/* ---------- utilidades ---------- */
function pvDia(f, n) { var d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function pvLunes(f) { var d = new Date(f + 'T12:00:00Z'), w = (d.getUTCDay() + 6) % 7; return pvDia(f, -w); }
function pvEsModelo(n) { return /\bmodelo\b/i.test(String((n && n.nombre) || '')); }
function pvNorm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
function pvBaseModelo(n) { return pvNorm(String(n.nombre).replace(/\(?\s*modelo\s*\)?/i, '')); }
function pvPlural(n, uno, varios) { return n + ' ' + (n === 1 ? uno : varios); }
// tareas que cuentan: de proyectos reales (ni presupuestos, ni modelos, ni tareas generales)
function pvCuenta(t) { if (esPresu(t)) return false; var p = proyectoDe(t); return !!p && !pvEsModelo(p) && norm(p.tablero || '') !== 'presupuestos'; }

/* ---------- 🧹 Datos por completar (en Visión General) ---------- */
function calDatos(R) {
  var abiertas = S.tareas.filter(function (t) { return t.estado !== 'hecha' && esHoja(t) && pvCuenta(t); });
  var sinFecha = abiertas.filter(function (t) { return !fechaT(t); });
  var sinResp = abiertas.filter(function (t) { return !(t.efectivos || []).length; });
  var proys = proyectosTodos().filter(function (n) { return !pvEsModelo(n) && norm(n.tablero || '') !== 'presupuestos' && norm(n.nombre) !== 'presupuestos'; });
  var abiertasPor = {}; abiertas.forEach(function (t) { var p = proyectoDe(t); if (p) abiertasPor[p.id] = 1; });
  var sinEntrega = proys.filter(function (n) { return abiertasPor[n.id] && !n.entrega; });
  var hace7 = pvDia(S.hoy, -7), ult = (R && R.ultDia) || {};
  var noFichan = (S.personas || []).filter(function (p) {
    var e = String(p.email || '').toLowerCase();
    return p.activo !== false && e && !/@demo\.europea\.test$/i.test(e) && !/^(admin|jefe)/i.test(String(p.rol || '')) && !(ult[e] && ult[e] >= hace7);
  }).map(function (p) { return { p: p, ult: ult[String(p.email).toLowerCase()] || '' }; });
  return { abiertas: abiertas.length, sinFecha: sinFecha, sinResp: sinResp, sinEntrega: sinEntrega, noFichan: noFichan };
}
function dirCalidad(R) {
  var C = calDatos(R);
  var fila = function (k, n, txt, de) {
    return '<div class="drrow' + (n ? ' clk' : '') + '"' + (n ? ' data-drgo="cal:' + k + '"' : '') + '><span class="drdot ' + (n ? 'a' : 'g') + '"></span>' +
      '<span class="drw"><span class="drt">' + txt + '</span>' + (de ? '<span class="drsub">' + de + '</span>' : '') + '</span>' + (n ? '<span class="calv">Ver ›</span>' : '') + '</div>';
  };
  var pf = C.abiertas ? Math.round(C.sinFecha.length / C.abiertas * 100) : 0;
  var nPers = (S.personas || []).filter(function (p) { return p.activo !== false && !/^(admin|jefe)/i.test(String(p.rol || '')) && !/@demo\.europea\.test$/i.test(String(p.email || '')); }).length;
  var tot = C.sinFecha.length + C.sinResp.length + C.sinEntrega.length + C.noFichan.length;
  return '<div class="drc"><div class="drh">🧹 Datos por completar' + (tot ? '' : ' <em>todo al día</em>') + '<span style="flex:1"></span><span class="note" style="margin:0">Sin estos datos, los avisos y la 📈 Previsión se quedan cortos</span></div>' +
    fila('fecha', C.sinFecha.length, C.sinFecha.length ? pvPlural(C.sinFecha.length, 'tarea abierta sin fecha', 'tareas abiertas sin fecha') : 'Todas las tareas abiertas tienen fecha',
      C.sinFecha.length ? pf + ' % de las ' + C.abiertas + ' abiertas · no pueden salir como atrasadas' : '') +
    fila('resp', C.sinResp.length, C.sinResp.length ? pvPlural(C.sinResp.length, 'tarea abierta sin responsable', 'tareas abiertas sin responsable') : 'Todas las tareas abiertas tienen responsable',
      C.sinResp.length ? 'nadie las ve en «Mis tareas»' : '') +
    fila('proy', C.sinEntrega.length, C.sinEntrega.length ? pvPlural(C.sinEntrega.length, 'proyecto sin fecha de entrega', 'proyectos sin fecha de entrega') : 'Todos los proyectos tienen fecha de entrega',
      C.sinEntrega.length ? C.sinEntrega.slice(0, 4).map(function (n) { return esc(n.nombre); }).join(', ') + (C.sinEntrega.length > 4 ? '…' : '') : '') +
    fila('fichan', C.noFichan.length, C.noFichan.length ? pvPlural(C.noFichan.length, 'persona', 'personas') + ' de ' + nPers + ' sin apuntar horas en 7 días' : 'Todo el equipo apunta horas',
      C.noFichan.length ? C.noFichan.slice(0, 5).map(function (x) { return esc(String(x.p.nombre || x.p.email).split(' ')[0]); }).join(', ') + (C.noFichan.length > 5 ? '…' : '') + ' · sus horas no salen en los informes' : '') +
    '</div>';
}
function calVer(k) {
  var C = calDatos(DIR.res), tit, cuerpo;
  var porProy = function (L) {
    var g = {}, orden = [];
    L.forEach(function (t) { var p = proyectoDe(t), id = p ? p.id : ''; if (!g[id]) { g[id] = { n: p, ts: [] }; orden.push(id); } g[id].ts.push(t); });
    orden.sort(function (a, b) { return g[b].ts.length - g[a].ts.length; });
    return orden.map(function (id) {
      var x = g[id];
      return '<div class="calg"><b>📁 ' + esc(x.n ? x.n.nombre : 'Sin proyecto') + '</b> <span class="note" style="margin:0">' + x.ts.length + '</span></div>' +
        x.ts.slice(0, 60).map(function (t) { var r = rutaTxt(t); return '<div class="calt" data-calt="' + esc(t.id) + '"><span>' + esc(r[1]) + '</span><small>' + esc(r[0]) + '</small></div>'; }).join('') +
        (x.ts.length > 60 ? '<div class="note">… y ' + (x.ts.length - 60) + ' más</div>' : '');
    }).join('');
  };
  if (k === 'fecha') { tit = '📅 Tareas abiertas sin fecha'; cuerpo = '<div class="note">Pulsa una para abrirla y ponerle la fecha de entrega o el fin previsto.</div>' + porProy(C.sinFecha); }
  else if (k === 'resp') { tit = '👤 Tareas abiertas sin responsable'; cuerpo = '<div class="note">Pulsa una para abrirla y asignarla. Para asignar muchas de golpe: ☑️ Seleccionar varias en Proyectos › 📭 Sin asignar.</div>' + porProy(C.sinResp); }
  else if (k === 'proy') { tit = '🎯 Proyectos sin fecha de entrega'; cuerpo = '<div class="note">Pulsa uno para ir a él; la fecha de entrega se pone con ✎ en el árbol de Proyectos.</div>' + C.sinEntrega.map(function (n) { return '<div class="calt" data-caln="' + esc(n.id) + '"><span>📁 ' + esc(n.nombre) + '</span></div>'; }).join(''); }
  else { tit = '⏱ Sin apuntar horas en 7 días'; cuerpo = '<div class="note">Personas activas (sin contar Admin ni Jefe Dpto.) que no han usado el cronómetro ni «＋ Añadir horas» esta última semana.</div>' + C.noFichan.map(function (x) { return '<div class="calt"><span>' + esc(x.p.nombre || x.p.email) + ' <small style="display:inline">· ' + esc(x.p.rol || '') + '</small></span><small>' + (x.ult ? 'Última vez: ' + fechaTxtLarga(x.ult) : 'Nunca ha apuntado horas') + '</small></div>'; }).join(''); }
  $('mdS').innerHTML = '<div class="sh-top"><span class="sp" style="font-size:17px;font-weight:700;color:var(--tx)">' + tit + '</span><button class="ib" id="mX">✕</button></div><div class="callist">' + cuerpo + '</div>';
  $('md').className = 'back on';
  var cierra = function () { $('md').className = 'back'; };
  $('mX').onclick = cierra;
  document.querySelectorAll('[data-calt]').forEach(function (el) { el.onclick = function () { cierra(); editar(el.dataset.calt); }; });
  document.querySelectorAll('[data-caln]').forEach(function (el) { el.onclick = function () { cierra(); UI.vista = 'todo'; eligeNodo(el.dataset.caln); }; });
}

/* ---------- 📈 Previsión de proyectos ---------- */
var PV_SEM = 4;   // el ritmo se mide con las últimas 4 semanas
function pvDatos() {
  var hoy = S.hoy, desde = pvDia(hoy, -7 * PV_SEM + 1), porP = {};
  S.tareas.forEach(function (t) { var p = proyectoDe(t); if (p) (porP[p.id] = porP[p.id] || []).push(t); });
  var todos = proyectosTodos().filter(function (n) { return porP[n.id] && norm(n.tablero || '') !== 'presupuestos' && norm(n.nombre) !== 'presupuestos'; });
  var modelos = todos.filter(pvEsModelo).map(function (n) { return { n: n, base: pvBaseModelo(n) }; });
  var tipoDe = function (n) { var nn = pvNorm(n.nombre); var m = modelos.find(function (x) { return x.base && (nn === x.base || nn.indexOf(x.base + ' ') === 0); }); return m ? m.n : null; };
  var P = todos.filter(function (n) { return !pvEsModelo(n); }).map(function (n) {
    var ts = porP[n.id], hojas = ts.filter(esHoja), hechasL = hojas.filter(function (t) { return t.estado === 'hecha'; });
    var total = hojas.length, hechas = hechasL.length, abiertas = total - hechas, pct = total ? hechas / total : 0;
    var diaHecha = function (t) { return String(t.completada || t.actualizada || '').slice(0, 10); };
    var ult = hechasL.filter(function (t) { var d = diaHecha(t); return d >= desde && d <= hoy; }).length;
    var ritmo = ult / PV_SEM;   // tareas por semana
    var entrega = n.entrega || '';
    var fin = abiertas && ritmo > 0 ? pvDia(hoy, Math.ceil(abiertas / ritmo * 7)) : (abiertas ? '' : hoy);
    var semRest = entrega ? Math.max(0, difDias(entrega, hoy)) / 7 : null;
    var necesario = entrega && abiertas ? (semRest > 0 ? abiertas / semRest : Infinity) : 0;
    // ¿se ha frenado? las 2 últimas semanas van a menos de la mitad del ritmo de 4 semanas
    var hace14 = pvDia(hoy, -13), reciente = hechasL.filter(function (t) { var d = diaHecha(t); return d >= hace14 && d <= hoy; }).length;
    var ultHecha = hechasL.map(diaHecha).filter(Boolean).sort().pop() || '';
    var diasSin = ultHecha ? difDias(hoy, ultHecha) : null;
    var frenado = !!(abiertas && ritmo > 0 && reciente / 2 < ritmo * 0.5);
    var min = ts.reduce(function (s, t) { return s + ((S.horas || {})[t.id] || 0); }, 0);
    var estado, porque;
    if (!abiertas) { estado = 'ok'; porque = 'Terminado'; }
    else if (!ritmo) { estado = 'parado'; porque = 'Sin tareas terminadas en ' + PV_SEM + ' semanas'; }
    else if (!entrega) { estado = 'sinfecha'; porque = 'Sin fecha de entrega: al ritmo actual acaba el ' + fechaTxtLarga(fin); }
    else if (entrega < hoy) { estado = 'rojo'; porque = 'La entrega era el ' + fechaTxtLarga(entrega) + ' · quedan ' + abiertas + ' tareas'; }
    else {
      var margen = difDias(entrega, fin);
      estado = margen >= 0 ? 'verde' : margen >= -7 ? 'ambar' : 'rojo';
      porque = margen >= 0 ? 'Llega con ' + pvPlural(margen, 'día', 'días') + ' de margen' : 'Al ritmo actual acaba ' + pvPlural(-margen, 'día', 'días') + ' tarde';
      if (frenado && estado === 'verde') { estado = 'ambar'; porque = 'Llegaría si recupera el ritmo, pero se ha frenado'; }
    }
    // cuántas se terminaron cada semana (para la gráfica)
    var porSem = {}; hechasL.forEach(function (t) { var d = diaHecha(t); if (d) { var l = pvLunes(d); porSem[l] = (porSem[l] || 0) + 1; } });
    return { n: n, tipo: tipoDe(n), ts: ts, total: total, hechas: hechas, abiertas: abiertas, pct: pct, ritmo: ritmo, ult: ult, entrega: entrega, fin: fin,
      necesario: necesario, min: min, estado: estado, porque: porque, porSem: porSem, reciente: reciente, diasSin: diasSin, frenado: frenado };
  });
  // horas: lo que suele costar un proyecto del mismo tipo (otros con al menos el 40 % hecho y horas apuntadas)
  P.forEach(function (p) {
    p.horasPrev = p.min && p.pct >= 0.2 ? p.min / p.pct : null;   // al ritmo de horas actual
    var pares = P.filter(function (q) { return q !== p && q.tipo && p.tipo && q.tipo.id === p.tipo.id && q.min > 0 && q.pct >= 0.4 && q.total; });
    if (pares.length) {
      var porTarea = pares.reduce(function (s, q) { return s + q.min / q.pct / q.total; }, 0) / pares.length;
      p.horasTipo = porTarea * p.total; p.pares = pares.map(function (q) { return q.n.nombre; });
    }
  });
  var ord = { rojo: 0, parado: 1, ambar: 2, sinfecha: 3, verde: 4, ok: 5 };
  P.sort(function (a, b) { return ord[a.estado] - ord[b.estado] || (a.entrega || '9').localeCompare(b.entrega || '9'); });
  return P;
}
function pvGrafica(p) {
  var hoy = S.hoy, ancho = (($('lista') || {}).clientWidth || 700) - 32, W = Math.max(300, Math.min(1600, ancho)), H = 190, L = 34, R = 12, T = 16, B = 24;   // tamaño real: la letra no crece en pantallas anchas
  var semanas = Object.keys(p.porSem).sort();
  var ini = semanas.length ? semanas[0] : pvLunes(hoy);
  if (difDias(hoy, ini) > 7 * 16) ini = pvLunes(pvDia(hoy, -7 * 16));   // como mucho 16 semanas atrás
  if (difDias(hoy, ini) < 21) ini = pvLunes(pvDia(hoy, -21));
  var finX = [hoy, p.entrega, p.fin].filter(Boolean).sort().pop();
  var tope = pvDia([hoy, p.entrega].filter(Boolean).sort().pop(), 7 * 8); if (finX > tope) finX = tope;   // la previsión muy lejana se corta en el borde
  finX = pvDia(finX, 4);
  var dx = difDias(finX, ini) || 1, X = function (f) { return L + (W - L - R) * difDias(f, ini) / dx; }, Y = function (v) { return T + (H - T - B) * (1 - v / (p.total || 1)); };
  // hecho acumulado al final de cada semana
  var ant = 0; Object.keys(p.porSem).forEach(function (s) { if (s < ini) ant += p.porSem[s]; });
  var pts = [], acum = ant, s = ini;
  while (s <= hoy) { acum += p.porSem[s] || 0; var f = pvDia(s, 6) > hoy ? hoy : pvDia(s, 6); pts.push([f, acum, p.porSem[s] || 0]); s = pvDia(s, 7); }
  var g = '';
  // rejilla suave y el total
  [0, 0.5, 1].forEach(function (k) { var v = Math.round(p.total * k), y = Y(v); g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" class="pvgrid"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" class="pvax" text-anchor="end">' + v + '</text>'; });
  // meses en el eje
  var m = ini.slice(0, 8) + '01'; if (m < ini) { var dm = new Date(m + 'T12:00:00Z'); dm.setUTCMonth(dm.getUTCMonth() + 1); m = dm.toISOString().slice(0, 10); }
  while (m <= finX) { var xm = X(m); g += '<line x1="' + xm + '" x2="' + xm + '" y1="' + T + '" y2="' + (H - B) + '" class="pvgrid"/><text x="' + (xm + 3) + '" y="' + (H - 8) + '" class="pvax">' + MESES[+m.slice(5, 7) - 1] + '</text>'; var d2 = new Date(m + 'T12:00:00Z'); d2.setUTCMonth(d2.getUTCMonth() + 1); m = d2.toISOString().slice(0, 10); }
  // entrega y hoy
  if (p.entrega && p.entrega >= ini && p.entrega <= finX) { var xe = X(p.entrega); g += '<line x1="' + xe + '" x2="' + xe + '" y1="' + T + '" y2="' + (H - B) + '" class="pvent"/><text x="' + (xe - 4) + '" y="' + (T + 9) + '" class="pvax pvb" text-anchor="end">🎯 entrega ' + fechaTxtLarga(p.entrega) + '</text>'; }
  var xh = X(hoy); g += '<line x1="' + xh + '" x2="' + xh + '" y1="' + T + '" y2="' + (H - B) + '" class="pvhoy"/><text x="' + (xh + 3) + '" y="' + (H - B - 4) + '" class="pvax">hoy</text>';
  // lo necesario para llegar (punteado) y al ritmo actual (discontinuo)
  if (p.abiertas && p.entrega && p.entrega > hoy) g += '<line x1="' + xh + '" y1="' + Y(p.hechas) + '" x2="' + X(p.entrega) + '" y2="' + Y(p.total) + '" class="pvnec"><title>Para llegar a la entrega: ' + (Math.round(p.necesario * 10) / 10).toString().replace('.', ',') + ' tareas por semana</title></line>';
  if (p.abiertas && p.fin) { var xf = Math.min(X(p.fin), W - R), yf = p.fin > finX ? Y(p.hechas + (p.total - p.hechas) * (difDias(finX, hoy) / difDias(p.fin, hoy))) : Y(p.total); g += '<line x1="' + xh + '" y1="' + Y(p.hechas) + '" x2="' + xf + '" y2="' + yf + '" class="pvrit"><title>Al ritmo actual (' + pvRitmoTxt(p.ritmo) + ') acaba el ' + fechaTxtLarga(p.fin) + '</title></line>'; }
  // lo hecho
  g += '<polyline class="pvreal" points="' + pts.map(function (q) { return X(q[0]).toFixed(1) + ',' + Y(q[1]).toFixed(1); }).join(' ') + '"/>';
  g += pts.map(function (q) { return '<circle cx="' + X(q[0]).toFixed(1) + '" cy="' + Y(q[1]).toFixed(1) + '" r="4" class="pvpt"><title>Semana del ' + fechaTxtLarga(pvLunes(q[0])) + ': ' + pvPlural(q[2], 'tarea terminada', 'tareas terminadas') + ' · ' + q[1] + ' de ' + p.total + ' en total</title></circle>'; }).join('');
  // etiquetas: dónde estamos hoy y adónde llevaría el ritmo
  var ultP = pts[pts.length - 1];
  if (ultP) g += '<text x="' + (X(ultP[0]) - 8).toFixed(1) + '" y="' + (Y(ultP[1]) - 10).toFixed(1) + '" class="pvax pvb pvhalo" text-anchor="end">hoy: ' + ultP[1] + ' de ' + p.total + '</text>';
  if (p.abiertas && p.fin) { var xf2 = Math.min(X(p.fin), W - R), yf2 = p.fin > finX ? Y(p.hechas + (p.total - p.hechas) * (difDias(finX, hoy) / difDias(p.fin, hoy))) : Y(p.total);
    g += '<text x="' + (xf2 - 4).toFixed(1) + '" y="' + (yf2 - 9).toFixed(1) + '" class="pvax pvhalo" text-anchor="end">' + (p.frenado ? 'si recupera ' : 'si sigue a ') + String(Math.round(p.ritmo * 10) / 10).replace('.', ',') + '/semana' + (p.fin <= finX ? ' → ' + fechaTxtLarga(p.fin) : ' → ' + fechaTxtLarga(p.fin) + ' ›') + '</text>'; }
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="pvsvg" role="img" aria-label="Avance de ' + esc(p.n.nombre) + ': ' + p.hechas + ' de ' + p.total + ' tareas hechas">' + g + '</svg>' +
    '<div class="pvley"><span><i class="lreal"></i>Hecho</span>' + (p.abiertas && p.fin ? '<span><i class="lrit"></i>' + (p.frenado ? 'Si recupera el ritmo de ' + PV_SEM + ' semanas' : 'Si sigue al ritmo actual') + '</span>' : '') + (p.abiertas && p.entrega && p.entrega > hoy ? '<span><i class="lnec"></i>Lo necesario para llegar</span>' : '') + '</div>';
}
function pvFrase(p) {
  var hoy = S.hoy, f = [];
  if (!p.abiertas) return 'Terminado: ' + pvPlural(p.total, 'tarea', 'tareas') + (p.min ? ' y ' + dirH(p.min) + ' apuntadas' : '') + '.';
  if (p.entrega) { var d = difDias(p.entrega, hoy); f.push(d < 0 ? 'Debía entregarse el <b>' + fechaTxtLarga(p.entrega) + '</b> (hace ' + pvPlural(-d, 'día', 'días') + ').' : d === 0 ? 'Se entrega <b>hoy</b>.' : 'Se entrega el <b>' + fechaTxtLarga(p.entrega) + '</b> (dentro de ' + pvPlural(d, 'día', 'días') + ').'); }
  else f.push('No tiene fecha de entrega.');
  f.push('Faltan <b>' + p.abiertas + ' de ' + p.total + '</b> tareas.');
  if (!p.ritmo) f.push(p.diasSin != null ? 'No se termina ninguna tarea desde hace ' + pvPlural(p.diasSin, 'día', 'días') + ', así que no se puede prever cuándo acabará.' : 'Aún no se ha terminado ninguna tarea, así que no se puede prever cuándo acabará.');
  else {
    if (p.frenado) f.push('<b>Se ha frenado:</b> ' + (p.diasSin >= 7 ? 'hace ' + pvPlural(p.diasSin, 'día', 'días') + ' que no se termina ninguna tarea.' : 'en las 2 últimas semanas solo se han terminado ' + p.reciente + '.') +
      ' Si se volviera al ritmo de las últimas ' + PV_SEM + ' semanas (' + pvRitmoTxt(p.ritmo) + '), acabaría hacia el ' + fechaTxtLarga(p.fin) + '.');
    else f.push('Al ritmo actual (' + pvRitmoTxt(p.ritmo) + ') acabaría hacia el <b>' + fechaTxtLarga(p.fin) + '</b>.');
  }
  if (p.entrega && p.entrega > hoy && p.necesario && p.necesario !== Infinity && (p.necesario > p.ritmo || p.frenado)) f.push('Para llegar a tiempo harían falta ' + pvRitmoTxt(p.necesario) + '.');
  return f.join(' ');
}
function pvRitmoTxt(r) { var v = Math.round(r * 10) / 10; return String(v).replace('.', ',') + (v === 1 ? ' tarea/semana' : ' tareas/semana'); }
var PV = { abierto: {}, filtro: '', volver: null };
var PV_FILTROS = { verde: { e: ['verde'], n: '✅ Llegan a tiempo' }, no: { e: ['rojo', 'ambar'], n: '🚨 No llegan' }, parado: { e: ['parado'], n: '⏸ Parados' }, sinfecha: { e: ['sinfecha'], n: '❔ Sin fecha de entrega' } };
function pintaPrevision() {
  var P = pvDatos(), hoy = S.hoy;
  var cuenta = function (e) { return P.filter(function (p) { return e.indexOf(p.estado) >= 0; }).length; };
  var kpi = function (k, ico, lab, val, extra, cls) { return '<div class="drk pvk' + (cls ? ' ' + cls : '') + (PV.filtro === k ? ' sel' : '') + '" data-pvf="' + k + '" title="' + (PV.filtro === k ? 'Pulsa para ver todos' : 'Pulsa para ver solo estos') + '"><div class="drkl">' + ico + ' ' + lab + '</div><div class="drkv">' + val + '</div><div class="drks">' + (extra || '&nbsp;') + '</div></div>'; };
  var vivos = P.filter(function (p) { return p.estado !== 'ok'; });
  var h = '<div class="pvtop"><div class="drtop"><b>📈 Previsión de proyectos</b><span style="flex:1"></span><span class="note" style="margin:0">Según el ritmo de las últimas ' + PV_SEM + ' semanas</span></div>';
  h += '<div class="drkpis">' +
    kpi('verde', '✅', 'Llegan a tiempo', cuenta(['verde']), 'de ' + vivos.length + ' en marcha', cuenta(['verde']) ? 'bien' : '') +
    kpi('no', '🚨', 'No llegan', cuenta(['rojo', 'ambar']), cuenta(['rojo', 'ambar']) ? 'al ritmo actual o ya pasados' : 'ninguno', cuenta(['rojo']) ? 'mal' : cuenta(['ambar']) ? 'reg' : 'bien') +
    kpi('parado', '⏸', 'Parados', cuenta(['parado']), 'nada terminado en ' + PV_SEM + ' semanas', cuenta(['parado']) ? 'reg' : 'bien') +
    kpi('sinfecha', '❔', 'Sin fecha de entrega', cuenta(['sinfecha']), 'no se puede saber si llegan', cuenta(['sinfecha']) ? 'reg' : 'bien') +
    '</div></div>';
  var F = PV_FILTROS[PV.filtro];
  var vista = F ? vivos.filter(function (p) { return F.e.indexOf(p.estado) >= 0; }) : vivos;
  if (F) h += '<div class="pvfil"><span>Mostrando <b>' + F.n + '</b> · ' + pvPlural(vista.length, 'proyecto', 'proyectos') + '</span><button class="mini" data-pvf="">✕ Ver todos</button></div>';
  if (!vista.length) h += '<div class="drc"><div class="drok">' + (F ? 'Ningún proyecto en este grupo.' : 'No hay proyectos en marcha.') + '</div></div>';
  vista.forEach(function (p) {
    var dot = p.estado === 'verde' ? 'g' : p.estado === 'rojo' ? 'r' : 'a', abierto = PV.abierto[p.n.id] !== false;
    var datos = [];
    datos.push('<div><small>Avance</small><b>' + p.hechas + ' / ' + p.total + '</b><span>' + Math.round(p.pct * 100) + ' % de las tareas</span></div>');
    datos.push('<div><small>Ritmo</small><b>' + pvRitmoTxt(p.ritmo) + '</b><span>' + (p.necesario && p.necesario !== Infinity ? 'harían falta ' + pvRitmoTxt(p.necesario) : p.necesario === Infinity ? 'la entrega ya ha pasado' : p.entrega ? '' : 'pon una fecha de entrega') + '</span></div>');
    datos.push('<div><small>' + (p.frenado ? 'Fin si recupera el ritmo' : 'Fin previsto') + '</small><b>' + (p.fin ? fechaTxtLarga(p.fin) : '—') + '</b><span>' + (p.entrega ? '🎯 entrega ' + fechaTxtLarga(p.entrega) : 'sin fecha de entrega') + '</span></div>');
    datos.push('<div><small>Horas</small><b>' + dirH(p.min) + '</b><span>' + (p.horasTipo ? 'uno parecido: ≈ ' + dirH(p.horasTipo) + ' en total' : p.horasPrev ? 'a este paso, ≈ ' + dirH(p.horasPrev) + ' en total' : p.min ? 'aún pronto para estimar' : 'nadie ha apuntado horas') + '</span></div>');
    h += '<div class="drc pvp ' + p.estado + '"><div class="pvcab" data-pvt="' + esc(p.n.id) + '"><span class="drdot ' + dot + '"></span><b>' + esc(p.n.nombre) + '</b>' +
      (p.tipo ? '<span class="pvtipo" title="Se compara con otros proyectos del mismo modelo">' + esc(p.tipo.nombre) + '</span>' : '') +
      (p.frenado ? '<span class="pvfren" title="Las 2 últimas semanas van a menos de la mitad del ritmo">⚠️ Frenado</span>' : '') + '<span class="drsub pvpq">' + esc(p.porque) + '</span><span style="flex:1"></span><button class="mini" data-pvgo="' + esc(p.n.id) + '" title="Ir al proyecto">📁 Abrir</button><span class="pvfl">' + (abierto ? '▾' : '▸') + '</span></div>' +
      '<div class="pvfrase">' + pvFrase(p) + '</div>' +
      (abierto ? '<div class="pvdat">' + datos.join('') + '</div>' + pvGrafica(p) +
        (p.horasTipo ? '<div class="drsub" style="white-space:normal">⏱ Comparado con ' + esc(p.pares.join(', ')) + ': lleva ' + dirH(p.min) + ', que es el ' + Math.round(p.min / p.horasTipo * 100) + ' % de lo que suele costar, con el ' + Math.round(p.pct * 100) + ' % de las tareas hechas.</div>' : '') : '') +
      '</div>';
  });
  var hechos = P.filter(function (p) { return p.estado === 'ok'; });
  if (hechos.length && !F) h += '<div class="drc"><div class="drh">✅ Terminados <em>' + hechos.length + '</em></div>' + hechos.map(function (p) { return '<div class="drrow clk" data-pvgo="' + esc(p.n.id) + '"><span class="drdot g"></span><span class="drw"><span class="drt">' + esc(p.n.nombre) + '</span><span class="drsub">' + p.total + ' tareas · ' + dirH(p.min) + '</span></span></div>'; }).join('') + '</div>';
  h += '<div class="drc"><div class="drh">ℹ️ Cómo se calcula</div><div class="drsub" style="white-space:normal;line-height:1.6">' +
    '<b>Ritmo</b>: tareas terminadas en las últimas ' + PV_SEM + ' semanas, dividido entre ' + PV_SEM + '. Cuentan las tareas que se trabajan (sin las que tienen subtareas).<br>' +
    '<b>Fin previsto</b>: las tareas que quedan, a ese ritmo. Si el equipo acelera o frena, la fecha se mueve.<br>' +
    '<b>Horas</b>: las apuntadas con el cronómetro o a mano. Si un proyecto viene de un modelo (por ejemplo «Druni (Modelo)»), se compara con los otros proyectos de ese modelo que ya van por encima del 40 %.<br>' +
    'Los modelos y los presupuestos no salen aquí.</div></div>';
  $('lista').innerHTML = '<div class="dir pv">' + h + '</div>';
  document.querySelectorAll('[data-pvt]').forEach(function (el) { el.onclick = function (e) { if (e.target.closest('[data-pvgo]')) return; var id = el.dataset.pvt; PV.abierto[id] = PV.abierto[id] === false; pintaPrevision(); }; });
  document.querySelectorAll('[data-pvf]').forEach(function (el) { el.onclick = function () { var k = el.dataset.pvf; PV.filtro = PV.filtro === k ? '' : k; pintaPrevision(); window.scrollTo(0, 0); }; });
  document.querySelectorAll('[data-pvgo]').forEach(function (el) { el.onclick = function (e) { e.stopPropagation(); PV.volver = { y: window.scrollY }; UI.vista = 'todo'; eligeNodo(el.dataset.pvgo); }; });
}
// «← Volver a Previsión»: aparece al salir con 📁 Abrir y desaparece al volver o al cambiar de pestaña
function pvBotonVolver() {
  var b = document.getElementById('pvVolver');
  if (UI.vista === 'prevision' || !PV.volver || topDe(UI.vista) !== 'proy') { if (b) b.remove(); if (UI.vista !== 'prevision' && topDe(UI.vista) !== 'proy') PV.volver = null; return; }
  if (b) return;
  b = document.createElement('button'); b.id = 'pvVolver'; b.className = 'pvvolver'; b.textContent = '← Volver a Previsión';
  b.onclick = function () { var y = PV.volver ? PV.volver.y : 0; PV.volver = null; b.remove(); UI.vista = 'prevision'; pinta(); window.scrollTo(0, y); };
  document.body.appendChild(b);
}
var pvPintaOrig_ = pinta;
pinta = function () { var r = pvPintaOrig_.apply(this, arguments); try { pvBotonVolver(); } catch (e) {} return r; };
