// Prueba del «servidor dentro de la página» con un Supabase simulado (en memoria).
//   node pruebas/prueba.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const codigo = fs.readFileSync(path.join(__dirname, '..', 'servidor.js'), 'utf8');

function nuevoMundo(email) {
  // ---- la base de datos simulada ----
  const DB = {
    personas: [
      { email: 'jefe@x.es', nombre: 'Jefa Uno', rol: 'Admin', activo: true, pos: 1 },
      { email: 'ope@x.es', nombre: 'Operario Dos', rol: 'Taller', activo: true, pos: 2 },
      { email: 'otro@x.es', nombre: 'Otro Tres', rol: 'Montaje', activo: true, pos: 3 }],
    tableros: [{ nombre: 'Diseño', orden: 1, pos: 1 }],
    fases: [['Pendiente', '#87909E'], ['En curso', '#1090E0'], ['Entregado', '#2E9E6E']].map((f, i) => ({ id: i + 1, nombre: f[0], color: f[1], orden: i + 1, tablero: 'Diseño', tipo: null, pos: i + 1 })),
    etiquetas: [{ nombre: 'urgente', color: '#DC2626', orden: 1, pos: 1 }],
    listas: [{ id: 'n1', nombre: 'Cliente A', tipo: 'carpeta', padre: null, orden: 1, color: null, tablero: null, inicio: null, entrega: '2026-12-30', inst_ini: null, inst_fin: null, pos: 1, creado_por: 'jefe@x.es' }],
    tareas: [
      { id: 't1', padre: null, titulo: 'Planos', notas: 'hola', enlace: null, prioridad: 2, estado: 'pendiente', etiquetas: ['urgente'], fecha: '2026-12-20', orden: 1, creada: '2026-12-01T10:00:00', actualizada: '2026-12-01T10:00:00', completada: null, origen: 'app', origen_id: null, fase: 'Pendiente', tablero: 'Diseño', lista: 'n1', responsables: ['ope@x.es'], prevista: null, incidencias: null, produccion: null, inicio: null, depende: [], pos: 1, creado_por: 'jefe@x.es' },
      { id: 't2', padre: null, titulo: 'Montaje', notas: null, enlace: null, prioridad: 0, estado: 'pendiente', etiquetas: [], fecha: null, orden: 2, creada: '2026-12-01T10:00:00', actualizada: '2026-12-01T10:00:00', completada: null, origen: 'app', origen_id: null, fase: 'Pendiente', tablero: 'Diseño', lista: 'n1', responsables: ['otro@x.es'], prevista: null, incidencias: null, produccion: null, inicio: null, depende: [], pos: 2, creado_por: 'jefe@x.es' }],
    archivo: [], adjuntos: [], incidencias: [], avisos: [],
    registros: [{ id: 'r1', email: 'otro@x.es', persona: 'Otro Tres', tarea_id: 't2', cliente: '', proyecto: 'Cliente A', tarea: 'Montaje', inicio: '2026-12-10 08:00:00', fin: '2026-12-10 10:00:00', minutos: 120, origen: 'cronometro', revisar: false, nota: null, seccion: '', lote: null, pos: 1 }],
    config: [{ clave: 'HoraParadaAuto', valor: '19:00', pos: 1 }],
    cola_correos: []
  };
  const PK = { tareas: 'id', archivo: 'id', listas: 'id', tableros: 'nombre', etiquetas: 'nombre', adjuntos: 'id', personas: 'email', registros: 'id', incidencias: 'id', config: 'clave', fases: 'id', avisos: 'id' };
  const log = [];
  let posSig = 1000, idSig = 1000;
  const jefe = email === 'jefe@x.es';
  function falla(m) { return Promise.resolve({ status: 403, text: () => Promise.resolve(JSON.stringify({ message: m })) }); }
  function ok(cuerpo) { return Promise.resolve({ status: cuerpo === undefined ? 204 : 200, text: () => Promise.resolve(cuerpo === undefined ? '' : JSON.stringify(cuerpo)) }); }
  const fetch = function (url, o) {
    const u = new URL(url), tabla = u.pathname.split('/').pop(), q = u.searchParams, m = o.method;
    log.push(m + ' ' + tabla + (q.toString() ? '?' + decodeURIComponent(q.toString()) : ''));
    const T = DB[tabla]; if (!T) return falla('no existe ' + tabla);
    if (m === 'GET') {
      const r = (o.headers.Range || '0-999').split('-').map(Number);
      return ok(T.slice().sort((a, b) => a.pos - b.pos).slice(r[0], r[1] + 1).map(x => JSON.parse(JSON.stringify(x))));
    }
    if (m === 'POST') {
      const filas = JSON.parse(o.body), pk = q.get('on_conflict');
      for (const f of filas) {
        if (tabla === 'tareas' && !jefe) {   // como el disparador pe_guarda_tareas
          const prev = T.find(x => x.id === f.id);
          if (prev && JSON.stringify((prev.responsables || []).slice().sort()) !== JSON.stringify((f.responsables || []).slice().sort())) return falla('Solo el Admin o el Jefe Dpto. pueden asignar tareas');
          if (!prev && (f.responsables || []).some(e => e !== email)) return falla('Solo el Admin o el Jefe Dpto. pueden asignar tareas');
        }
        if (['fases', 'personas', 'config', 'tableros', 'archivo', 'avisos', 'cola_correos'].includes(tabla) && !jefe) return falla('new row violates row-level security policy');
        if (pk) {
          const i = T.findIndex(x => String(x[pk]) === String(f[pk]));
          if (i >= 0) { Object.assign(T[i], f); continue; }
        }
        const nueva = Object.assign({ pos: posSig++ }, f);
        if (tabla === 'tareas' || tabla === 'listas') nueva.creado_por = email;
        if ((tabla === 'fases' || tabla === 'avisos' || tabla === 'cola_correos') && nueva.id === undefined) nueva.id = idSig++;
        T.push(nueva);
      }
      return ok();
    }
    if (m === 'DELETE') {
      const [col, cond] = [...q.entries()][0];
      let quita;
      if (cond === 'gt.0') quita = () => true;
      else { const vals = cond.replace(/^in\.\(/, '').replace(/\)$/, '').split(',').map(x => JSON.parse(x)); quita = x => vals.includes(String(x[col])); }
      for (let i = T.length - 1; i >= 0; i--) {
        if (!quita(T[i])) continue;
        if (!jefe && tabla === 'tareas' && T[i].creado_por !== email) continue;     // RLS: no lo borra (sin error)
        if (!jefe && ['fases', 'personas', 'config', 'tableros'].includes(tabla)) continue;
        T.splice(i, 1);
      }
      return ok();
    }
    return falla('método');
  };
  const SB = {
    auth: { getSession: () => Promise.resolve({ data: { session: { access_token: 'tk' } } }) },
    rpc: () => Promise.resolve({ data: 0 }),
    channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    storage: { from: () => ({ upload: () => Promise.resolve({}), getPublicUrl: (r) => ({ data: { publicUrl: 'https://x/storage/' + r } }), remove: () => Promise.resolve({}) }) }
  };
  const ctx = { console, fetch, atob: s => Buffer.from(s, 'base64').toString('binary'), Blob: class { constructor(p, o) { this.p = p; this.o = o; } }, URL, Intl, Date, Math, JSON, Promise, setTimeout, clearTimeout, crypto: require('crypto').webcrypto,
    XLSX: { utils: { book_new: () => ({ h: [] }), aoa_to_sheet: f => ({ f }), book_append_sheet: (l, s, n) => l.h.push(n) }, write: () => new Uint8Array(4) } };
  ctx.URL.createObjectURL = () => 'blob:x';
  vm.createContext(ctx);
  vm.runInContext(codigo, ctx);
  ctx.SERVIDOR.iniciar({ url: 'https://sb.test', key: 'k', appUrl: 'https://web.test/', email }, SB, null);
  return { DB, log, llamar: (fn, ...a) => ctx.SERVIDOR.llamar(fn, a) };
}

let fallos = 0;
function ok(c, m) { console.log((c ? '✅ ' : '❌ ') + m); if (!c) fallos++; }
async function espera(p, m) { try { await p; ok(false, m + ' (debía fallar)'); } catch (e) { ok(true, m + ' → «' + e.message + '»'); } }

(async () => {
  // ===================== como jefa =====================
  let W = nuevoMundo('jefe@x.es');
  let d = await W.llamar('getData');
  ok(d.yo.jefe && d.tareas.length === 2, 'Jefa: getData con 2 tareas');
  ok(d.tareas.find(t => t.id === 't1').etiquetas[0] === 'urgente' && d.tareas.find(t => t.id === 't1').responsables[0] === 'ope@x.es', 'Listas (etiquetas, responsables) bien convertidas');
  ok(W.log.filter(l => /^(POST|DELETE)/.test(l)).length === 0, 'Leer no escribe nada en Supabase');
  d = await W.llamar('guardarNodo', { nombre: 'Proyecto B', tipo: 'carpeta', padre: 'n1' });
  ok(W.DB.listas.some(l => l.nombre === 'Proyecto B' && l.padre === 'n1'), 'Jefa: crea un proyecto');
  const nB = W.DB.listas.find(l => l.nombre === 'Proyecto B').id;
  W.log.length = 0;
  d = await W.llamar('anadirVarias', [{ titulo: 'Corte', lista: nB, responsables: ['otro@x.es'] }]);
  const corte = W.DB.tareas.find(t => t.titulo === 'Corte');
  ok(corte && corte.responsables[0] === 'otro@x.es' && corte.fase === 'Pendiente', 'Jefa: crea y asigna una tarea');
  ok(W.log.filter(l => /^POST tareas/.test(l)).length === 1 && W.log.filter(l => /^(POST|DELETE)/.test(l)).length === 1, 'Solo se envía la fila nueva (' + W.log.join(' | ') + ')');
  d = await W.llamar('cambiarEstado', 't1', 'hecha');
  ok(W.DB.tareas.find(t => t.id === 't1').estado === 'hecha' && W.DB.tareas.find(t => t.id === 't1').fase === 'Entregado' && W.DB.tareas.find(t => t.id === 't1').completada, 'Cambiar estado → fase y completada');
  d = await W.llamar('iniciar', 't2');
  const abierto = W.DB.registros.find(r => r.email === 'jefe@x.es' && !r.fin);
  ok(abierto && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(abierto.inicio), 'Cronómetro: registro abierto con hora (' + (abierto && abierto.inicio) + ')');
  ok(W.DB.tareas.find(t => t.id === 't2').fase === 'En curso', 'Al empezar, la tarea pasa a En curso');
  d = await W.llamar('parar', '');
  ok(W.DB.registros.find(r => r.id === abierto.id).fin && W.DB.registros.find(r => r.id === abierto.id).minutos === 0, 'Parar cierra el registro');
  const inf = await W.llamar('informe', {});
  ok(inf.filas.length === 2, 'Informe: ve los registros de todos (' + inf.filas.length + ')');
  const dir = await W.llamar('panelDireccion', {});
  ok(dir.personas.length === 3, 'Dirección funciona');
  await W.llamar('guardarFase', 'Revisión', '#B660E0', '', 'Diseño');
  ok(W.DB.fases.length === 4 && W.DB.fases.some(f => f.nombre === 'Revisión'), 'Fases: se reescriben enteras (' + W.DB.fases.map(f => f.nombre).join(',') + ')');
  W.log.length = 0;
  await W.llamar('avisarAhora', 't2');
  ok(W.DB.cola_correos.length === 1 && W.DB.cola_correos[0].para === 'otro@x.es' && /Montaje/.test(W.DB.cola_correos[0].html), 'Avisar por correo → cola_correos');
  ok(W.DB.avisos.length === 1, 'Y queda apuntado en Avisos');
  await W.llamar('archivarTareas', ['t1']);
  ok(!W.DB.tareas.some(t => t.id === 't1') && W.DB.archivo.some(t => t.id === 't1' && t.archivada), 'Archivar: pasa de tareas a archivo');
  const arch = await W.llamar('buscarArchivo', {});
  ok(arch.total === 1, 'Buscar en el archivo');
  await W.llamar('reabrirArchivada', 't1', 'pendiente');
  ok(W.DB.tareas.some(t => t.id === 't1' && t.estado === 'pendiente') && !W.DB.archivo.length, 'Reabrir desde el archivo');
  const x = await W.llamar('informeExcel', { generado: 'hoy', grupos: { proy: [{ n: 'A', min: 60, c: 1 }] }, registros: [] });
  ok(x.xlsx === 'blob:x', 'Informe en Excel (se descarga)');
  await W.llamar('crearIncidencia', 't2', 'Golpe en el lateral');
  ok(W.DB.incidencias.length === 1 && W.DB.incidencias[0].estado === 'abierta', 'Crear incidencia');
  await W.llamar('anadirEnlace', 't2', 'drive.google.com/x', '', '');
  ok(W.DB.adjuntos.length === 1 && W.DB.adjuntos[0].url === 'https://drive.google.com/x', 'Añadir enlace');
  await W.llamar('subirAdjunto', 't2', 'foto 1.jpg', 'image/jpeg', Buffer.from('abc').toString('base64'), '');
  ok(W.DB.adjuntos.length === 2 && /^sb:t2\//.test(W.DB.adjuntos[1].file_id) && W.DB.adjuntos[1].tamano === 3, 'Subir adjunto a Storage (' + W.DB.adjuntos[1].file_id + ')');
  await W.llamar('duplicarNodo', nB);
  ok(W.DB.listas.filter(l => /Proyecto B/.test(l.nombre)).length === 2 && W.DB.tareas.filter(t => t.titulo === 'Corte').length === 2, 'Duplicar proyecto con sus tareas');
  await W.llamar('guardarPersona', { email: 'nueva@x.es', nombre: 'Nueva', rol: 'Taller' });
  ok(W.DB.personas.some(p => p.email === 'nueva@x.es' && p.activo === true), 'Dar de alta una persona');
  const n0 = W.DB.tareas.length;
  await W.llamar('borrarTarea', 't2');
  ok(W.DB.tareas.length === n0 - 1 && !W.DB.adjuntos.some(a => a.tarea_id === 't2') && !W.DB.incidencias.length, 'Jefa: borra una tarea con sus adjuntos e incidencias');

  // ===================== como operario (no jefe) =====================
  W = nuevoMundo('ope@x.es');
  d = await W.llamar('getData');
  ok(!d.yo.jefe && d.tareas.length === 2, 'Operario: ve todas las tareas (' + d.tareas.length + ')');
  ok(d.personas.length === 3, 'Operario: ve a todas las personas');
  const inf2 = await W.llamar('informe', {});
  ok(inf2.filas.length === 1 && inf2.filas[0].email === 'otro@x.es', 'Operario: Informes de todos');
  ok((await W.llamar('panelDireccion', {})).personas.length === 3, 'Operario: Dirección');
  await W.llamar('guardarNodo', { nombre: 'Mi proyecto', tipo: 'carpeta', padre: 'n1' });
  const mio = W.DB.listas.find(l => l.nombre === 'Mi proyecto');
  ok(mio && mio.creado_por === 'ope@x.es', 'Operario: crea un proyecto');
  await W.llamar('anadirVarias', [{ titulo: 'Mi tarea', lista: mio.id }]);
  const mt = W.DB.tareas.find(t => t.titulo === 'Mi tarea');
  ok(mt && mt.responsables.length === 1 && mt.responsables[0] === 'ope@x.es', 'Operario: su tarea nueva queda a su nombre');
  await espera(W.llamar('anadirVarias', [{ titulo: 'Para otro', lista: mio.id, responsables: ['otro@x.es'] }]).then(() => { if (W.DB.tareas.find(t => t.titulo === 'Para otro').responsables[0] === 'otro@x.es') return; throw new Error('quedó a su nombre, no asignada a otro'); }), 'Operario: no puede crear una tarea asignada a otro');
  await espera(W.llamar('guardarTarea', { id: 't2', responsables: ['ope@x.es'] }), 'Operario: no puede cambiar los responsables');
  await W.llamar('guardarTarea', { id: 't2', titulo: 'Montaje final', fecha: '2026-12-24' });
  ok(W.DB.tareas.find(t => t.id === 't2').titulo === 'Montaje final', 'Operario: puede editar una tarea (título, fecha)');
  await espera(W.llamar('cambiarVarias', ['t2'], { respMas: 'ope@x.es' }), 'Operario: no asigna en bloque');
  await espera(W.llamar('borrarTarea', 't2'), 'Operario: no borra una tarea que no creó');
  await W.llamar('borrarTarea', mt.id);
  ok(!W.DB.tareas.some(t => t.id === mt.id), 'Operario: borra su propia tarea');
  await espera(W.llamar('guardarFase', 'X', '#000', '', 'Diseño'), 'Operario: no toca ⚙️ Estados');
  await espera(W.llamar('guardarPersona', { email: 'y@x.es', nombre: 'Y', rol: 'Taller' }), 'Operario: no da de alta personas');
  await espera(W.llamar('avisarAhora', 't1'), 'Operario: no envía avisos');
  await W.llamar('iniciar', 't1');
  ok(W.DB.registros.some(r => r.email === 'ope@x.es' && !r.fin), 'Operario: cronómetro en su tarea');
  await espera(W.llamar('iniciar', 't2'), 'Operario: no cronometra una tarea de otro');
  await W.llamar('parar', '');
  ok(!W.DB.registros.some(r => r.email === 'ope@x.es' && !r.fin), 'Operario: para su cronómetro');
  await espera(W.llamar('corregirRegistro', { id: 'r1', inicio: '2026-12-10 08:00', fin: '2026-12-10 12:00' }), 'Operario: no corrige horas');
  await W.llamar('crearIncidencia', 't2', 'Falta material');
  ok(W.DB.incidencias.length === 1, 'Operario: apunta una incidencia en cualquier tarea');
  await espera(W.llamar('resolverIncidencia', W.DB.incidencias[0].id, 'ok'), 'Operario: no resuelve incidencias');
  d = await W.llamar('getData');
  ok(d.creados && d.creados[mio.id] && !d.creados.t1, 'La página sabe qué ha creado él (para el botón Borrar)');
  console.log(fallos ? '\n❌ ' + fallos + ' fallos' : '\n✅ Todo bien');
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('💥', e); process.exit(1); });
