
/* ===================== Cambios para la web (sustituyen a las funciones de arriba) ===================== */

/* ---------- Pestañas: las de memoria (vigiladas igual que en Apps Script) ---------- */
function hoja_(nombre) {
  if (HOJAS_OK_[nombre]) return HOJAS_OK_[nombre];
  var sh = LIBRO_.getSheetByName(nombre);
  if (!sh) throw new Error('No conozco la pestaña «' + nombre + '»');
  HOJAS_OK_[nombre] = vigila_(sh, nombre);
  return HOJAS_OK_[nombre];
}
function urls_() { return { u: '', w: CONF.appUrl }; }
/* Los cronómetros vencidos los cierra Supabase (pe_cerrar_vencidos, al cargar y cada 10 min con pg_cron) */
function cerrarVencidos_() {}
function migrarIncidencias_() {}          // ya están migradas en Supabase
function carpetaAdjuntos_() { throw new Error('En la web los adjuntos van a Supabase Storage'); }

/* ---------- Quién no es jefe no asigna tareas: las nuevas que crea son suyas (las subtareas heredan) ---------- */
var NO_ASIG_ = '';
function mismaLista_(a, b) { return listaEmails_(a).slice().sort().join(',') === listaEmails_(b).slice().sort().join(','); }
function ajustaAsig_(t) {
  if (!NO_ASIG_) return t;
  var prev = t.id && !t.nueva ? leer_('Tareas').find(function (f) { return String(f.id) === String(t.id); }) : null;
  if (prev) {
    if (t.responsables !== undefined && !mismaLista_(t.responsables, prev.responsables)) throw new Error('Solo el Admin o el Jefe Dpto. pueden asignar tareas');
    return t;
  }
  return Object.assign({}, t, { responsables: String(t.padre || '').trim() ? [] : [NO_ASIG_] });
}
/* Lo que ha creado esta persona (puede borrarlo aunque no sea jefe) */
function creadoPorMi_(nombre, id) {
  var st = mem_(nombre), c = st.creador ? st.creador[String(id)] : undefined;
  if (c === undefined) return st.orig[String(id)] === undefined;   // creado en esta misma sesión
  return !!c && String(c).toLowerCase() === CONF.email;
}
function exigeBorrar_(nombre, ids, que) {
  var y = exigeYo_();
  if (y.jefe) return y;
  ids.forEach(function (id) { if (!creadoPorMi_(nombre, id)) throw new Error('Solo puedes borrar ' + que + ' que has creado tú. Pídeselo al Admin o al Jefe Dpto.'); });
  return y;
}
/* Las tareas y sus subtareas directas (lo que borran borrarTarea/borrarVarias) */
function conHijas_(ids) {
  var set = {}; ids.forEach(function (i) { set[String(i)] = 1; });
  return leer_('Tareas').filter(function (f) { return set[String(f.id)] || set[String(f.padre)]; }).map(function (f) { return String(f.id); });
}
/* Un cliente/proyecto/sección y todo lo que cuelga de él (lo que borra borrarNodo) */
function ramaDe_(id) {
  var filas = leer_('Listas'), fuera = {}; fuera[String(id)] = 1;
  var mas = true;
  while (mas) { mas = false; filas.forEach(function (f) { if (fuera[String(f.padre)] && !fuera[String(f.id)]) { fuera[String(f.id)] = 1; mas = true; } }); }
  return Object.keys(fuera);
}
/* El último día que cada persona apuntó horas (para «🧹 Datos por completar») */
function ultDiaReg_() {
  var o = {};
  leer_('Registros').forEach(function (r) { var e = String(r.email || '').toLowerCase().trim(), d = String(r.inicio || '').slice(0, 10); if (e && d && (!o[e] || d > o[e])) o[e] = d; });
  return o;
}
function creados_() {
  var o = {};
  ['Tareas', 'Listas'].forEach(function (n) { var st = mem_(n); st.rows.forEach(function (f) { var id = String(f[st.cab.indexOf('id')] || ''); if (id && creadoPorMi_(n, id)) o[id] = 1; }); });
  return o;
}

/* ---------- 📎 Adjuntos: los nuevos van al cajón «adjuntos» de Supabase Storage ---------- */
var BUCKET_ = 'adjuntos';
function subirAdjunto(tareaId, nombre, mime, base64, ambito) {
  permisoTarea_(tareaId);
  ambito = ambito_(ambito); compruebaAmbito_(tareaId, ambito);
  if (!tareaId) throw new Error('Guarda antes la tarea');
  var bytes = Utilities.base64Decode(base64);
  if (bytes.length > MAX_MB * 1024 * 1024) throw new Error('El archivo pasa de ' + MAX_MB + ' MB');
  mime = mime || 'application/octet-stream';
  var limpio = String(nombre || 'archivo').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'archivo';
  var ruta = String(tareaId).replace(/[^A-Za-z0-9_-]/g, '') + '/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + '-' + limpio;
  return SB.storage.from(BUCKET_).upload(ruta, new Blob([bytes], { type: mime }), { contentType: mime, upsert: false }).then(function (r) {
    if (r && r.error) throw new Error('No se ha podido subir el archivo: ' + r.error.message);
    var url = SB.storage.from(BUCKET_).getPublicUrl(ruta).data.publicUrl;
    hoja_('Adjuntos').appendRow([nuevoId_(), tareaId, 'archivo', nombre, url, 'sb:' + ruta, mime, bytes.length, ahoraStr_(), ambito]);
    return datosLibre_();
  });
}

/* ---------- 📗 Informe en Excel: se arma aquí mismo y se descarga ---------- */
function informeExcel(p) {
  var yo = exigeYo_();
  p = p || {};
  if (typeof XLSX === 'undefined') throw new Error('No se ha podido cargar el generador de Excel: revisa la conexión y vuelve a probar');
  var num = function (v) { return Number(v) || 0; };
  var libro = XLSX.utils.book_new();
  var hoja = function (nombre, filas, anchos) {
    var sh = XLSX.utils.aoa_to_sheet(filas);
    if (anchos) sh['!cols'] = anchos.map(function (w) { return { wpx: w }; });
    XLSX.utils.book_append_sheet(libro, sh, nombre);
    return sh;
  };
  var t = p.totales || {}, fl = p.filtros || {}, rl = p.real || null;
  var res = [['📊 Informe de horas'], ['Generado el ' + (p.generado || '') + ' por ' + yo.nombre], [],
    ['Periodo', p.periodo || ''], ['Proyectos', fl.proyectos || 'Todos'], ['Personas', fl.personas || 'Todos'], ['Tareas', fl.tareas || 'Todas'], [],
    ['TOTALES', ''], ['Total horas', Math.round(num(t.min) / 60 * 100) / 100], ['Registros', num(t.reg)], ['Registros para revisar', num(t.rev)]];
  if (rl) res.push(['Tiempo real trabajado (h, sin contar dos veces lo solapado)', Math.round(num(rl.total) / 60 * 100) / 100]);
  hoja('Resumen', res, [260, 520]);
  var g = p.grupos || {};
  var grupo = function (nombre, col1, lista, extra) {
    var tot = lista.reduce(function (a, x) { return a + num(x.min); }, 0), totC = lista.reduce(function (a, x) { return a + num(x.c); }, 0);
    var cab = [col1, 'Registros', 'Minutos', 'Horas', '% del total'].concat(extra ? [extra.titulo] : []);
    var filas = [cab].concat(lista.map(function (x) {
      var f = [String(x.n), num(x.c), num(x.min), Math.round(num(x.min) / 60 * 100) / 100, tot ? Math.round(num(x.min) / tot * 1000) / 10 : 0];
      if (extra) f.push(Math.round((extra.mapa[String(x.n)] || 0) / 60 * 100) / 100);
      return f;
    }));
    filas.push(['TOTAL', totC, tot, Math.round(tot / 60 * 100) / 100, tot ? 100 : 0]);
    hoja(nombre, filas, [380, 90, 90, 90, 90, 120]);
  };
  grupo('Proyectos', 'Proyecto', g.proy || []);
  grupo('Secciones', 'Sección', g.sec || []);
  grupo('Tareas', 'Tarea', g.tar || []);
  var mapaReal = {}; if (rl) (rl.per || []).forEach(function (x) { mapaReal[String(x.n)] = num(x.min); });
  grupo('Personas', 'Persona', g.per || [], rl ? { titulo: 'Tiempo real (h)', mapa: mapaReal } : null);
  grupo('Días', 'Día', (g.dia || []).map(function (x) { return { n: String(x.n), min: x.min, c: x.c }; }));
  var rg = p.registros || [];
  var cabR = ['Día', 'Inicio', 'Fin', 'Persona', 'Cliente', 'Proyecto', 'Sección / mueble', 'Tarea', 'Minutos', 'Horas', 'Origen', 'Revisar', 'Nota'];
  var filasR = [cabR].concat(rg.map(function (x) { return [String(x.dia || ''), String(x.ini || ''), String(x.fin || ''), String(x.persona || ''), String(x.cliente || ''), String(x.proyecto || ''), String(x.seccion || ''), String(x.tarea || ''), num(x.min), Math.round(num(x.min) / 60 * 100) / 100, String(x.origen || ''), x.revisar ? 'sí' : '', String(x.nota || '')]; }));
  var sumMin = rg.reduce(function (a, x) { return a + num(x.min); }, 0);
  filasR.push(['TOTAL', '', '', '', '', '', '', '', sumMin, Math.round(sumMin / 60 * 100) / 100, '', '', '']);
  hoja('Registros', filasR, [100, 60, 60, 120, 150, 190, 160, 230, 75, 70, 90, 70, 280]);
  var inc = p.incidencias || [];
  if (inc.length) {
    hoja('Incidencias', [['Estado', 'Proyecto', 'Sección / mueble', 'Tarea', 'Operarios', 'Incidencia', 'Apuntada', 'Resuelta', 'Resuelta por', 'Solución', 'Fotos / docs']].concat(inc.map(function (x) {
      return [x.estado === 'resuelta' ? '✅ Resuelta' : '🔴 Abierta', String(x.proyecto || ''), String(x.seccion || ''), String(x.tarea || ''), String(x.ops || ''), String(x.texto || ''), String(x.creada || ''), String(x.resuelta || ''), String(x.resuelta_por || ''), String(x.solucion || ''), num(x.adj)];
    })), [105, 200, 150, 190, 150, 380, 95, 95, 110, 300, 80]);
  }
  var nombreArch = 'Informe de horas · ' + (p.generado || hoyStr_());
  var datos = XLSX.write(libro, { bookType: 'xlsx', type: 'array' });
  var url = URL.createObjectURL(new Blob([datos], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  return { url: '', xlsx: url, nombre: nombreArch, archivo: nombreArch.replace(/[\\/:*?"<>|]/g, '-') + '.xlsx' };
}

/* =====================================================================
 *  Guardar en Supabase lo que ha cambiado en memoria
 * ===================================================================== */
function preparar_() {
  Object.keys(MEM_).forEach(function (nombre) {
    var st = MEM_[nombre], def = DEF_[nombre];
    if (!def.tabla) return;
    if (def.modo === 'pk') {
      var pk = def.pk, ahora = {}, upserts = [], nuevos = [];
      st.rows.forEach(function (fila) {
        var o = filaABase_(nombre, st.cab, fila); if (!o) return;
        var k = String(o[pk]);
        if (ahora[k] !== undefined) return;            // clave repetida: vale la primera (como hace la app)
        var s = JSON.stringify(o); ahora[k] = s;
        if (st.orig[k] !== s) { upserts.push(o); if (st.orig[k] === undefined) nuevos.push(k); }
      });
      var borrar = Object.keys(st.orig).filter(function (k) { return ahora[k] === undefined; });
      if (upserts.length) SALIDA_.push({ tabla: def.tabla, tipo: 'upsert', pk: pk, filas: upserts, orden: nombre === 'Archivo' ? 0 : 1 });
      if (borrar.length) SALIDA_.push({ tabla: def.tabla, tipo: 'borrar', pk: pk, claves: borrar, orden: 2 });
      if (st.creador) nuevos.forEach(function (k) { st.creador[k] = CONF.email; });
    } else if (def.modo === 'reemplazar') {
      var ser = st.rows.map(function (f) { var o = filaABase_(nombre, st.cab, f); return o ? JSON.stringify(o) : null; });
      if (JSON.stringify(ser) !== st.todo) SALIDA_.push({ tabla: def.tabla, tipo: 'reemplazar', filas: ser.filter(Boolean).map(function (s) { return JSON.parse(s); }), orden: 1 });
    } else if (def.modo === 'anadir') {
      var nuevas = st.rows.slice(st.n0).map(function (f) { return filaABase_(nombre, st.cab, f); }).filter(Boolean);
      if (nuevas.length) SALIDA_.push({ tabla: def.tabla, tipo: 'insertar', filas: nuevas, orden: 1 });
    }
    huellas_(st);
  });
  SALIDA_.sort(function (a, b) { return a.orden - b.orden; });   // primero lo que se copia (archivo), luego lo que se cambia, al final lo que se borra
}
function enviar_() {
  var lista = SALIDA_; SALIDA_ = [];
  var p = Promise.resolve();
  var esc = function (v) { return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; };
  lista.forEach(function (x) {
    if (x.tipo === 'upsert') {
      for (var i = 0; i < x.filas.length; i += 500) (function (trozo) {
        p = p.then(function () { return rest_('POST', x.tabla + '?on_conflict=' + x.pk, trozo, { Prefer: 'resolution=merge-duplicates,return=minimal' }); });
      })(x.filas.slice(i, i + 500));
    } else if (x.tipo === 'insertar') {
      p = p.then(function () { return rest_('POST', x.tabla, x.filas, { Prefer: 'return=minimal' }); });
    } else if (x.tipo === 'reemplazar') {
      p = p.then(function () { return rest_('DELETE', x.tabla + '?id=gt.0', undefined, { Prefer: 'return=minimal' }); })
           .then(function () { return x.filas.length ? rest_('POST', x.tabla, x.filas, { Prefer: 'return=minimal' }) : null; });
    } else {
      for (var j = 0; j < x.claves.length; j += 50) (function (trozo) {
        p = p.then(function () { return rest_('DELETE', x.tabla + '?' + x.pk + '=in.' + encodeURIComponent('(' + trozo.map(esc).join(',') + ')'), undefined, { Prefer: 'return=minimal' }); });
      })(x.claves.slice(j, j + 50));
    }
  });
  return p;
}

/* ---------- Supabase por REST (con la sesión de quien ha entrado) ---------- */
function token_() {
  return SB.auth.getSession().then(function (r) {
    var s = r && r.data && r.data.session;
    if (!s) throw new Error('Se ha cerrado la sesión: vuelve a entrar');
    return s.access_token;
  });
}
function rest_(metodo, ruta, cuerpo, extra) {
  return token_().then(function (tk) {
    var h = Object.assign({ apikey: CONF.key, Authorization: 'Bearer ' + tk }, extra || {});
    var o = { method: metodo, headers: h };
    if (cuerpo !== undefined) { h['Content-Type'] = 'application/json'; o.body = JSON.stringify(cuerpo); }
    return fetch(CONF.url + '/rest/v1/' + ruta, o);
  }).then(function (r) {
    if (r.status >= 300) return r.text().then(function (t) {
      var m = t; try { var j = JSON.parse(t); m = j.message || j.hint || t; } catch (e) {}
      if (/row-level security/i.test(m)) m = 'No tienes permiso para hacer esto';
      throw new Error(m.slice(0, 300));
    });
    return r.status === 204 ? '' : r.text();
  });
}
function bajarTabla_(nombre) {
  var def = DEF_[nombre];
  function trozo(desde) {
    return rest_('GET', def.tabla + '?select=*&order=pos.asc' + (def.pk ? ',' + def.pk + '.asc' : '')   /* desempate: si dos filas tienen el mismo pos, ninguna se pierde ni se repite entre trozos */, undefined, { 'Range-Unit': 'items', Range: desde + '-' + (desde + 999) })
      .then(function (t) { return JSON.parse(t || '[]'); });
  }
  function resto(desde, acum) { return trozo(desde).then(function (L) { acum = acum.concat(L); return L.length === 1000 ? resto(desde + 1000, acum) : acum; }); }
  return resto(0, []).then(function (L) {
    RAW_[nombre] = L; delete MEM_[nombre];
    if (nombre === 'Tareas' || nombre === 'Listas') {     // quién creó cada una (no es una columna de la hoja)
      var c = {}; L.forEach(function (r) { c[String(r.id)] = r.creado_por || ''; }); CREADOR_[nombre] = c;
    }
  });
}
var CREADOR_ = {};
var TODAS_ = Object.keys(DEF_).filter(function (n) { return DEF_[n].tabla; });
function cargar_(fresco) {
  var faltan = TODAS_.filter(function (n) { return fresco || (!MEM_[n] && !RAW_[n]); });
  return Promise.all(faltan.map(bajarTabla_));
}
function recargarTodo_() {
  MEM_ = {}; RAW_ = {}; SALIDA_ = []; CORREOS_ = []; BORRAR_ARCH_ = []; VIEJO_ = false;
  return SB.rpc('pe_cerrar_vencidos').then(function () {}, function () {}).then(function () { return cargar_(true); });
}

/* ---------- Las funciones que llama la página ---------- */
var PERMITIDAS_ = ['getData', 'guardarTarea', 'anadirVarias', 'cambiarEstado', 'cambiarVarias', 'borrarVarias', 'cambiarCampo', 'borrarTarea', 'duplicarTarea',
  'borrarHechas', 'asignarTablero', 'iniciar', 'iniciarLote', 'parar', 'informe', 'moverFechas', 'panelDireccion', 'registrosTarea', 'corregirRegistro',
  'borrarRegistro', 'registroManual', 'crearIncidencia', 'anadirAIncidencia', 'resolverIncidencia', 'reabrirIncidencia', 'borrarIncidencia',
  'subirAdjunto', 'anadirEnlace', 'borrarAdjunto', 'guardarNodo', 'borrarNodo', 'duplicarNodo', 'pasarAProduccion', 'crearDemo', 'borrarDemo',
  'moverNodo', 'guardarTablero', 'borrarTablero', 'ordenarTableros', 'guardarFase', 'borrarFase', 'tipoFase', 'ordenarFases', 'guardarEtiqueta',
  'borrarEtiqueta', 'ordenarEtiquetas', 'avisarAhora', 'avisarVarias', 'setAvisos', 'enviarResumenAhora', 'setMultiCrono', 'setMesesArchivo',
  'archivarAhora', 'archivarTareas', 'buscarArchivo', 'reabrirArchivada', 'borrarArchivada', 'informeExcel', 'crearGeneral', 'guardarPersona', 'borrarPersona'];
var API_ = {};
PERMITIDAS_.forEach(function (fn) { try { API_[fn] = eval(fn); } catch (e) { /* esa función no existe en esta versión de Código.gs */ } });

var COLA_ = Promise.resolve();
function enFila_(f) { var p = COLA_.then(f); COLA_ = p.catch(function () {}); return p; }

function reiniciaEjecucion_() {
  LC_ = {}; CABS_ = {}; HOJAS_OK_ = {}; FRESCO_ = {}; DIRTYSH_ = {}; FROMC_ = {}; PRE_ = false; VERS_ = null; ESQOK_ = null; LOCK_ = null;
  CACHE_ON_ = true; LOTE_ = null; AVISOS_ = {}; CORREOS_ = []; BORRAR_ARCH_ = []; NO_ASIG_ = '';
  var y = yo_(); if (y.ok && !y.jefe) NO_ASIG_ = y.email;
}
function ejecutar_(fn, args, reintento) {
  var f = API_[fn];
  if (!f) return Promise.reject(new Error('La web no sabe hacer «' + fn + '»'));
  var forzar = fn === 'getData' && args[0];
  var antes = (VIEJO_ || forzar) ? recargarTodo_() : Promise.resolve();
  return antes.then(function () { return cargar_(false); }).then(function () {
    var r, error = null;
    try { reiniciaEjecucion_(); r = f.apply(null, forzar ? [] : args); } catch (e) { error = e; }
    if (error && /^FALTA:/.test(error.message) && !reintento) { VIEJO_ = true; return ejecutar_(fn, args, true); }
    var asincrono = r && typeof r.then === 'function';
    return (asincrono ? r : Promise.resolve(r)).then(function (x) { r = x; }, function (e) { error = error || e; }).then(function () {
      if (error) {
        // si algo falla a mitad, no se guarda nada y la próxima vez se lee todo fresco
        SALIDA_ = []; CORREOS_ = []; BORRAR_ARCH_ = []; VIEJO_ = true;
        throw error;
      }
      preparar_();
      var correos = CORREOS_, borrarArch = BORRAR_ARCH_; CORREOS_ = []; BORRAR_ARCH_ = [];
      return enviar_().then(function () {
        if (borrarArch.length) SB.storage.from(BUCKET_).remove(borrarArch).then(function () {}, function () {});
        if (correos.length) return rest_('POST', 'cola_correos', correos, { Prefer: 'return=minimal' }).then(function () { return r; });
        return r;
      }, function (e) {
        VIEJO_ = true;
        throw new Error('No se ha podido guardar: ' + (e && e.message ? e.message : e));
      });
    });
  });
}

/* ---------- Tiempo real: lo que guardan los demás entra solo ---------- */
var TABLA_A_HOJA_ = {};
function aplicarCambio_(tabla, ev) {
  var nombre = TABLA_A_HOJA_[tabla]; if (!nombre) return false;
  var def = DEF_[nombre];
  if (def.modo !== 'pk') { delete MEM_[nombre]; delete RAW_[nombre]; return true; }   // tablas pequeñas: se vuelven a leer enteras
  var st = MEM_[nombre];
  if (!st) { if (!RAW_[nombre]) return false; st = mem_(nombre); }
  var pk = def.pk, c = st.cab.indexOf(pk);
  var busca = function (k) { for (var i = 0; i < st.rows.length; i++) if (String(st.rows[i][c]).trim() === k) return i; return -1; };
  if (ev.eventType === 'DELETE') {
    var kd = String((ev.old || {})[pk]); var id = busca(kd);
    if (id < 0) return false;
    st.rows.splice(id, 1); delete st.orig[kd]; st.n0 = st.rows.length; return true;
  }
  var row = ev.new || {};
  // ⚠️ Supabase no manda las columnas largas que no han cambiado (p. ej. notas de más de ~2 KB):
  // si una columna no viene en el aviso, se conserva la que ya teníamos (si no, la nota se quedaría vacía)
  var i0 = busca(String(row[pk] == null ? '' : row[pk]).trim()), prev = i0 >= 0 ? st.rows[i0] : null;
  var fila = st.cab.map(function (col, n) { return (prev && !(col in row)) ? prev[n] : aCelda_(row[col], tipo_(def, col), col); });
  var o = filaABase_(nombre, st.cab, fila); if (!o) return false;
  var k = String(o[pk]), ser = JSON.stringify(o);
  if (st.creador && row.creado_por !== undefined) st.creador[k] = row.creado_por || '';
  if (st.orig[k] === ser) return false;      // es lo que acabamos de guardar nosotros
  var i = busca(k);
  if (i >= 0) st.rows[i] = fila; else st.rows.push(fila);
  st.orig[k] = ser; st.n0 = st.rows.length;
  return true;
}
var CAMBIO_T_ = null;
function escuchar_() {
  TODAS_.forEach(function (n) { TABLA_A_HOJA_[DEF_[n].tabla] = n; });
  var canal = SB.channel('produccion-web');
  Object.keys(TABLA_A_HOJA_).forEach(function (t) {
    canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, function (ev) {
      enFila_(function () {
        if (aplicarCambio_(t, ev) && AL_CAMBIAR_) { clearTimeout(CAMBIO_T_); CAMBIO_T_ = setTimeout(AL_CAMBIAR_, 600); }
      });
    });
  });
  canal.subscribe(function (estado) { if (estado === 'CHANNEL_ERROR' || estado === 'TIMED_OUT') VIEJO_ = true; });
}

/* Lo que la página pida antes de entrar con Google espera a que se haya entrado (no da error) */
var LISTO_OK_, LISTO_ = new Promise(function (ok) { LISTO_OK_ = ok; });
return {
  iniciar: function (conf, sb, alCambiar) { Object.assign(CONF, conf); CONF.email = String(CONF.email || '').toLowerCase().trim(); SB = sb; AL_CAMBIAR_ = alCambiar; VIEJO_ = true; escuchar_(); LISTO_OK_(); },
  llamar: function (fn, args) { return LISTO_.then(function () { return enFila_(function () { return ejecutar_(fn, args || [], false); }); }); },
  viejo: function () { VIEJO_ = true; },
  _prueba: { aplicarCambio: aplicarCambio_, MEM: function () { return MEM_; }, RAW: function (n, L) { RAW_[n] = L; }, preparar: function () { preparar_(); var s = SALIDA_; SALIDA_ = []; return s; }, correos: function () { return CORREOS_; } }
};
})();
