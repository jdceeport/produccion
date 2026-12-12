// Solo para probar en local (http://localhost:5181/simulado?como=jefe | ope): la web con un Supabase simulado en memoria.
// No se publica: servir.js lo mete en la página únicamente en /simulado.
(function () {
  var como = new URLSearchParams(location.search).get('como') || 'jefe';
  var EMAIL = como === 'ope' ? 'ope@x.es' : 'jefe@x.es', JEFE = EMAIL === 'jefe@x.es';
  var hoy = new Date(), d = function (n) { var x = new Date(hoy.getTime() + n * 864e5); return x.toISOString().slice(0, 10); };
  var DB = {
    personas: [
      { email: 'jefe@x.es', nombre: 'Jefa Uno', rol: 'Admin', activo: true, pos: 1 },
      { email: 'ope@x.es', nombre: 'Operario Dos', rol: 'Taller', activo: true, pos: 2 },
      { email: 'otro@x.es', nombre: 'Otro Tres', rol: 'Montaje', activo: true, pos: 3 }],
    tableros: [{ nombre: 'Diseño', orden: 1, pos: 1 }],
    fases: [['Pendiente', '#87909E'], ['En curso', '#1090E0'], ['Entregado', '#2E9E6E']].map(function (f, i) { return { id: i + 1, nombre: f[0], color: f[1], orden: i + 1, tablero: 'Diseño', tipo: null, pos: i + 1 }; }),
    etiquetas: [{ nombre: 'urgente', color: '#DC2626', orden: 1, pos: 1 }],
    listas: [
      { id: 'n1', nombre: 'Cliente A', tipo: 'carpeta', padre: null, orden: 1, color: null, tablero: 'Diseño', inicio: null, entrega: d(18), inst_ini: null, inst_fin: null, pos: 1, creado_por: 'jefe@x.es' },
      { id: 'n2', nombre: 'Cocina', tipo: 'seccion', padre: 'n1', orden: 1, color: null, tablero: null, inicio: null, entrega: null, inst_ini: null, inst_fin: null, pos: 2, creado_por: 'jefe@x.es' }],
    tareas: [
      { id: 't1', padre: null, titulo: 'Planos', notas: 'hola', enlace: null, prioridad: 2, estado: 'pendiente', etiquetas: ['urgente'], fecha: d(3), orden: 1, creada: '2026-12-01T10:00:00', actualizada: '2026-12-01T10:00:00', completada: null, origen: 'app', origen_id: null, fase: 'Pendiente', tablero: 'Diseño', lista: 'n2', responsables: ['ope@x.es'], prevista: null, incidencias: null, produccion: null, inicio: null, depende: [], pos: 1, creado_por: 'jefe@x.es' },
      { id: 't2', padre: null, titulo: 'Montaje', notas: null, enlace: null, prioridad: 0, estado: 'pendiente', etiquetas: [], fecha: d(10), orden: 2, creada: '2026-12-01T10:00:00', actualizada: '2026-12-01T10:00:00', completada: null, origen: 'app', origen_id: null, fase: 'Pendiente', tablero: 'Diseño', lista: 'n2', responsables: ['otro@x.es'], prevista: null, incidencias: null, produccion: null, inicio: d(8), depende: [], pos: 2, creado_por: 'jefe@x.es' },
      { id: 't3', padre: 't1', titulo: 'Alzados', notas: null, enlace: null, prioridad: 0, estado: 'pendiente', etiquetas: [], fecha: null, orden: 1, creada: '2026-12-01T10:00:00', actualizada: '2026-12-01T10:00:00', completada: null, origen: 'app', origen_id: null, fase: 'Pendiente', tablero: 'Diseño', lista: 'n2', responsables: [], prevista: null, incidencias: null, produccion: null, inicio: null, depende: [], pos: 3, creado_por: 'jefe@x.es' }],
    archivo: [], adjuntos: [], incidencias: [], avisos: [], cola_correos: [],
    registros: [{ id: 'r1', email: 'otro@x.es', persona: 'Otro Tres', tarea_id: 't2', cliente: '', proyecto: 'Cliente A', tarea: 'Montaje', inicio: d(-2) + ' 08:00:00', fin: d(-2) + ' 10:00:00', minutos: 120, origen: 'cronometro', revisar: false, nota: null, seccion: 'Cocina', lote: null, pos: 1 }],
    config: [{ clave: 'HoraParadaAuto', valor: '19:00', pos: 1 }]
  };
  // proyectos de ejemplo para 📈 Previsión: un modelo, uno atrasado, uno justo y uno sin fecha
  (function () {
    var p = 100, tid = 1, rid = 1;
    var lista = function (id, nombre, entrega) { DB.listas.push({ id: id, nombre: nombre, tipo: 'espacio', padre: null, orden: p, color: null, tablero: 'Diseño', inicio: null, entrega: entrega, inst_ini: null, inst_fin: null, pos: p++, creado_por: 'jefe@x.es' }); };
    var tarea = function (lista, n, hechaHace, horas, resp) {
      var id = 'x' + (tid++), hecha = hechaHace !== null;
      DB.tareas.push({ id: id, padre: null, titulo: 'Tarea ' + n, notas: null, enlace: null, prioridad: 0, estado: hecha ? 'hecha' : 'pendiente', etiquetas: [], fecha: null, orden: tid, creada: '2026-10-01T10:00:00', actualizada: '2026-10-01T10:00:00',
        completada: hecha ? d(-hechaHace) + 'T12:00:00' : null, origen: 'app', origen_id: null, fase: hecha ? 'Entregado' : 'Pendiente', tablero: 'Diseño', lista: lista, responsables: resp ? [resp] : [], prevista: null, incidencias: null, produccion: null, inicio: null, depende: [], pos: p++, creado_por: 'jefe@x.es' });
      if (horas) DB.registros.push({ id: 'rx' + (rid++), email: 'otro@x.es', persona: 'Otro Tres', tarea_id: id, cliente: '', proyecto: '', tarea: 'Tarea ' + n, inicio: d(-(hechaHace || 3)) + ' 08:00:00', fin: d(-(hechaHace || 3)) + ' 09:00:00', minutos: horas * 60, origen: 'cronometro', revisar: false, nota: null, seccion: '', lote: null, pos: p++ });
    };
    lista('m1', 'Druni (Modelo)', null); for (var i = 0; i < 10; i++) tarea('m1', 'modelo ' + i, null, 0);
    lista('pt', 'Druni Toledo', d(-5)); [40, 35, 33, 30, 28, 26, 21, 19, 14, 12, 9, 5].forEach(function (h, i) { tarea('pt', 'T' + i, h, 6, 'ope@x.es'); }); for (i = 0; i < 8; i++) tarea('pt', 'T abierta ' + i, null, i < 2 ? 3 : 0, 'ope@x.es');
    lista('pd', 'Druni Madrid', d(30)); [6, 2].forEach(function (h, i) { tarea('pd', 'M' + i, h, 5); }); for (i = 0; i < 16; i++) tarea('pd', 'M abierta ' + i, null, 0);
    lista('pc', 'Concept Cartagena', d(9)); [20, 4, 3].forEach(function (h, i) { tarea('pc', 'C' + i, h, 2, 'otro@x.es'); }); for (i = 0; i < 12; i++) tarea('pc', 'C abierta ' + i, null, 0, i < 6 ? 'otro@x.es' : null);
    lista('ps', 'Concept Sevilla', null); for (i = 0; i < 6; i++) tarea('ps', 'S' + i, null, 0);
  })();
  window.DB_SIMULADO = DB; window.LOG_SIMULADO = [];
  var posSig = 1000, idSig = 1000;
  function resp(st, cuerpo) { return Promise.resolve(new Response(cuerpo === undefined ? null : JSON.stringify(cuerpo), { status: st, headers: { 'Content-Type': 'application/json' } })); }
  var fetchReal = window.fetch;
  window.fetch = function (url, o) {
    if (String(url).indexOf(SB_URL + '/rest/v1/') !== 0) return fetchReal.apply(this, arguments);
    o = o || {}; var u = new URL(url), tabla = u.pathname.split('/').pop(), q = u.searchParams, m = o.method || 'GET', T = DB[tabla];
    LOG_SIMULADO.push(m + ' ' + tabla);
    if (!T) return resp(404, { message: 'no existe ' + tabla });
    if (m === 'GET') { var r = ((o.headers || {}).Range || '0-999').split('-').map(Number); return resp(200, T.slice().sort(function (a, b) { return a.pos - b.pos; }).slice(r[0], r[1] + 1)); }
    if (m === 'POST') {
      var filas = JSON.parse(o.body), pk = q.get('on_conflict');
      for (var i = 0; i < filas.length; i++) {
        var f = filas[i];
        if (!JEFE && ['fases', 'personas', 'config', 'tableros', 'archivo', 'avisos', 'cola_correos'].indexOf(tabla) >= 0) return resp(403, { message: 'new row violates row-level security policy' });
        var j = pk ? T.findIndex(function (x) { return String(x[pk]) === String(f[pk]); }) : -1;
        if (j >= 0) { Object.assign(T[j], f); continue; }
        var n = Object.assign({ pos: posSig++ }, f);
        if (tabla === 'tareas' || tabla === 'listas') n.creado_por = EMAIL;
        if ((tabla === 'fases' || tabla === 'avisos' || tabla === 'cola_correos') && n.id === undefined) n.id = idSig++;
        T.push(n);
      }
      return resp(201);
    }
    if (m === 'DELETE') {
      var e = Array.from(q.entries())[0], col = e[0], cond = e[1], quita;
      if (cond === 'gt.0') quita = function () { return true; };
      else { var vals = cond.replace(/^in\.\(/, '').replace(/\)$/, '').split(',').map(function (x) { return JSON.parse(x); }); quita = function (x) { return vals.indexOf(String(x[col])) >= 0; }; }
      for (var k = T.length - 1; k >= 0; k--) if (quita(T[k])) T.splice(k, 1);
      return resp(204);
    }
    return resp(405, { message: m });
  };
  SBC.auth.getSession = function () { return Promise.resolve({ data: { session: { access_token: 'tk', user: { email: EMAIL } } } }); };
  SBC.rpc = function () { return Promise.resolve({ data: { email: EMAIL } }); };
  SBC.channel = function () { var c = { on: function () { return c; }, subscribe: function () { return c; } }; return c; };
  SBC.storage = { from: function () { return { upload: function () { return Promise.resolve({}); }, getPublicUrl: function (r) { return { data: { publicUrl: 'https://example.com/' + r } }; }, remove: function () { return Promise.resolve({}); } }; } };
})();
