/* =====================================================================
 *  🎨 Producción Europea · Nivel 2 — «el servidor dentro de la página»
 *
 *  Aquí corre en el navegador el MISMO código que la app de Apps Script (Código.gs), pero en vez de una
 *  hoja de Google trabaja con una copia en memoria de las tablas de Supabase, con el mismo aspecto que
 *  las pestañas de la hoja. Al terminar cada operación se guarda en Supabase solo lo que ha cambiado.
 *  Quién puede qué lo decide Supabase (reglas por fila y disparadores), no esta página.
 *  Este archivo lo genera build.js: no lo edites a mano.
 * ===================================================================== */
var SERVIDOR = (function () {

var CONF = { url: '', key: '', appUrl: '', email: '' };
var SB = null;                 // cliente de supabase-js (sesión, tiempo real, archivos)
var RAW_ = {};                 // filas recién descargadas de Supabase, aún sin convertir
var MEM_ = {};                 // pestañas en memoria: { cab, rows, orig }
var SALIDA_ = [];              // peticiones a Supabase pendientes de enviar
var CORREOS_ = [];             // correos que hay que dejar en la cola (los envía el ayudante de Apps Script)
var BORRAR_ARCH_ = [];         // archivos de Storage que hay que borrar tras guardar
var VIEJO_ = false;            // hay que volver a descargar todo antes de la próxima operación
var AL_CAMBIAR_ = null;        // la página quiere saber cuándo llega algo de fuera

/* ---------------- Cómo es cada pestaña en Supabase ----------------
 * tipos: int · num · date · tsT (aaaa-mm-ddThh:mm:ss) · tsS (aaaa-mm-dd hh:mm:ss) · arr (lista; sep = separador en la hoja)
 *        siNo (true/false ↔ si/no) · siVacio (true/false ↔ si/'')
 * modo: 'pk' (por clave) · 'reemplazar' (tablas pequeñas sin clave: si cambia algo se reescribe entera) · 'anadir' (solo se añaden filas)
 *       · null (solo en memoria) */
var TS_TAREA_ = { prioridad: 'int', etiquetas: 'arr', responsables: 'arr', depende: 'arr', fecha: 'date', prevista: 'date', inicio: 'date', orden: 'num',
                  creada: 'tsT', actualizada: 'tsT', completada: 'tsT' };
var SEP_ = { etiquetas: ', ', responsables: ', ', depende: ',' };
var DEF_ = {
  Tareas:      { tabla: 'tareas', modo: 'pk', pk: 'id', tipos: TS_TAREA_ },
  Archivo:     { tabla: 'archivo', modo: 'pk', pk: 'id', tipos: Object.assign({ archivada: 'tsT' }, TS_TAREA_) },
  Listas:      { tabla: 'listas', modo: 'pk', pk: 'id', tipos: { orden: 'num', inicio: 'date', entrega: 'date', inst_ini: 'date', inst_fin: 'date' } },
  Tableros:    { tabla: 'tableros', modo: 'pk', pk: 'nombre', tipos: { orden: 'num' } },
  Fases:       { tabla: 'fases', modo: 'reemplazar', tipos: { orden: 'num' } },
  Etiquetas:   { tabla: 'etiquetas', modo: 'pk', pk: 'nombre', tipos: { orden: 'num' } },
  Adjuntos:    { tabla: 'adjuntos', modo: 'pk', pk: 'id', tipos: { tamano: 'int', fecha: 'tsT' } },
  NotasLargas: { tabla: null },
  Personas:    { tabla: 'personas', modo: 'pk', pk: 'email', tipos: { activo: 'siNo' } },
  Registros:   { tabla: 'registros', modo: 'pk', pk: 'id', tipos: { inicio: 'tsS', fin: 'tsS', minutos: 'int', revisar: 'siVacio' } },
  Incidencias: { tabla: 'incidencias', modo: 'pk', pk: 'id', tipos: { creada: 'tsT', resuelta: 'tsT', actualizada: 'tsT' } },
  Avisos:      { tabla: 'avisos', modo: 'anadir', tipos: { fecha: 'tsT' } },
  Config:      { tabla: 'config', modo: 'pk', pk: 'clave', tipos: {} }
};

/* ---------------- Conversión Supabase ↔ celda de la hoja ---------------- */
function aCelda_(v, tipo, col) {
  if (v === null || v === undefined) return tipo === 'siNo' ? 'si' : '';
  switch (tipo) {
    case 'arr': return Array.isArray(v) ? v.join(SEP_[col] || ', ') : String(v);
    case 'siNo': return v ? 'si' : 'no';
    case 'siVacio': return v ? 'si' : '';
    case 'int': case 'num': return typeof v === 'number' ? v : (isNaN(+v) ? '' : +v);
    case 'date': return String(v).slice(0, 10);
    case 'tsT': return String(v).replace(' ', 'T').slice(0, 19);
    case 'tsS': return String(v).replace('T', ' ').slice(0, 19);
    default: return String(v);
  }
}
function aBase_(v, tipo, col) {
  var vacio = v === '' || v === null || v === undefined;
  switch (tipo) {
    case 'arr': return vacio ? [] : String(v).split(col === 'etiquetas' ? ',' : /[,;\s]+/).map(function (x) { x = x.trim(); return col === 'responsables' ? x.toLowerCase() : x.replace(/^#/, ''); }).filter(Boolean);
    case 'siNo': return vacio ? true : !/^(no|n|0|false|baja)$/i.test(String(v).trim());
    case 'siVacio': return vacio ? false : /^(si|sí|1|true|x|yes)$/i.test(String(v).trim());
    case 'int': { if (vacio) return null; var n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.')); return isNaN(n) ? null : Math.round(n); }
    case 'num': { if (vacio) return null; var m = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.')); return isNaN(m) ? null : m; }
    case 'date': {
      if (vacio) return null;
      if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Europe/Madrid', 'yyyy-MM-dd');
      var s = String(v).trim(), a = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (a) return a[1] + '-' + ('0' + a[2]).slice(-2) + '-' + ('0' + a[3]).slice(-2);
      a = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
      if (a) return (a[3].length === 2 ? '20' + a[3] : a[3]) + '-' + ('0' + a[2]).slice(-2) + '-' + ('0' + a[1]).slice(-2);
      return null;
    }
    case 'tsT': case 'tsS': {
      if (vacio) return null;
      if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Europe/Madrid', 'yyyy-MM-dd HH:mm:ss');
      var t = String(v).trim().replace('T', ' ');
      return /^\d{4}-\d{2}-\d{2}( \d{1,2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(t) ? t : null;
    }
    default: return vacio ? null : String(v);
  }
}
function tipo_(def, col) { return (def.tipos || {})[col] || 'text'; }
/* fila de la hoja → objeto para Supabase (solo las columnas de la pestaña) */
function filaABase_(nombre, cab, fila) {
  var def = DEF_[nombre], o = {}, vacio = true;
  cab.forEach(function (c, i) { if (!c) return; var v = fila[i]; if (v !== '' && v !== null && v !== undefined) vacio = false; o[c] = aBase_(v, tipo_(def, c), c); });
  if (vacio) return null;
  if (nombre === 'Tareas' || nombre === 'Archivo') { if (o.titulo === null) o.titulo = ''; if (o.prioridad === null) o.prioridad = 0; if (!o.estado) o.estado = 'pendiente'; }
  if (nombre === 'Listas') { if (o.nombre === null) o.nombre = ''; if (!o.tipo) o.tipo = 'lista'; }
  if (nombre === 'Incidencias' && !o.estado) o.estado = 'abierta';
  if (def.pk) { if (o[def.pk] === null || String(o[def.pk]).trim() === '') return null; o[def.pk] = String(o[def.pk]).trim(); }
  return o;
}

/* ---------------- Las pestañas en memoria, con lo justo de Sheet y Range ---------------- */
function mem_(nombre) {
  if (MEM_[nombre]) return MEM_[nombre];
  var def = DEF_[nombre];
  if (!def) throw new Error('No conozco la pestaña «' + nombre + '»');
  var cab = (typeof HOJAS !== 'undefined' && HOJAS[nombre] ? HOJAS[nombre] : ['tarea_id', 'parte', 'texto']).slice();
  var st = { nombre: nombre, cab: cab, rows: [], orig: {}, n0: 0 };
  if (def.tabla) {
    if (!RAW_[nombre]) throw new Error('FALTA:' + nombre);
    RAW_[nombre].forEach(function (r) { st.rows.push(cab.map(function (c) { return aCelda_(r[c], tipo_(def, c), c); })); });
    delete RAW_[nombre];
    huellas_(st);
    if (CREADOR_[nombre]) st.creador = CREADOR_[nombre];
  }
  MEM_[nombre] = st;
  return st;
}
/* Lo que hay ahora (para saber después qué ha cambiado). De paso, deja cada celda como saldría de Supabase */
function huellas_(st) {
  var def = DEF_[st.nombre];
  st.orig = {}; st.n0 = st.rows.length; st.ser = [];
  st.rows.forEach(function (fila, i) {
    var o = filaABase_(st.nombre, st.cab, fila);
    if (!o) { st.ser.push(null); return; }
    st.rows[i] = st.cab.map(function (c) { return c ? aCelda_(o[c], tipo_(def, c), c) : ''; });
    var s = JSON.stringify(o);
    st.ser.push(s);
    if (def.pk && st.orig[o[def.pk]] === undefined) st.orig[o[def.pk]] = s;
  });
  st.todo = JSON.stringify(st.ser);
}
function vacia_(fila) { return !fila || fila.every(function (v) { return v === '' || v === null || v === undefined; }); }
function ultFila_(st) { var n = st.rows.length; while (n > 0 && vacia_(st.rows[n - 1])) n--; return n + 1; }   // contando la cabecera

function Rango_(st, r, c, nr, nc) { this.st = st; this.r = r; this.c = c; this.nr = nr || 1; this.nc = nc || 1; }
Rango_.prototype.celda_ = function (r, c) {
  if (r === 1) return this.st.cab[c - 1] === undefined ? '' : this.st.cab[c - 1];
  var f = this.st.rows[r - 2]; if (!f) return '';
  var v = f[c - 1]; return v === undefined || v === null ? '' : v;
};
Rango_.prototype.pon_ = function (r, c, v) {
  if (v === undefined || v === null) v = '';
  if (r === 1) { while (this.st.cab.length < c) this.st.cab.push(''); this.st.cab[c - 1] = String(v); return; }
  while (this.st.rows.length < r - 1) this.st.rows.push(this.st.cab.map(function () { return ''; }));
  var f = this.st.rows[r - 2];
  while (f.length < c) f.push('');
  f[c - 1] = v;
};
Rango_.prototype.getValues = function () {
  var out = [];
  for (var i = 0; i < this.nr; i++) { var fila = []; for (var j = 0; j < this.nc; j++) fila.push(this.celda_(this.r + i, this.c + j)); out.push(fila); }
  return out;
};
Rango_.prototype.getValue = function () { return this.celda_(this.r, this.c); };
Rango_.prototype.getDisplayValues = Rango_.prototype.getValues;
Rango_.prototype.setValues = function (v) {
  if (!v || v.length !== this.nr || (v[0] || []).length !== this.nc) throw new Error('setValues: el tamaño no coincide (' + (v || []).length + 'x' + ((v || [])[0] || []).length + ' en ' + this.nr + 'x' + this.nc + ')');
  for (var i = 0; i < this.nr; i++) for (var j = 0; j < this.nc; j++) this.pon_(this.r + i, this.c + j, v[i][j]);
  return this;
};
Rango_.prototype.setValue = function (v) { for (var i = 0; i < this.nr; i++) for (var j = 0; j < this.nc; j++) this.pon_(this.r + i, this.c + j, v); return this; };
Rango_.prototype.clearContent = function () { return this.setValue(''); };
Rango_.prototype.clear = Rango_.prototype.clearContent;
Rango_.prototype.getRow = function () { return this.r; };
Rango_.prototype.getNumRows = function () { return this.nr; };
Rango_.prototype.getNumColumns = function () { return this.nc; };
['setNumberFormat', 'setFontWeight', 'setBackground', 'setFontColor', 'setHorizontalAlignment', 'setVerticalAlignment', 'setWrap', 'setFontSize', 'setBorder', 'createFilter', 'setFormula']
  .forEach(function (k) { Rango_.prototype[k] = function () { return this; }; });

function Hoja_(nombre) { this.n = nombre; }
Hoja_.prototype.st_ = function () { return mem_(this.n); };
Hoja_.prototype.getName = function () { return this.n; };
Hoja_.prototype.getLastRow = function () { return ultFila_(this.st_()); };
Hoja_.prototype.getLastColumn = function () { var c = this.st_().cab.length; while (c > 1 && !this.st_().cab[c - 1]) c--; return c; };
Hoja_.prototype.getMaxRows = function () { return Math.max(1000, this.getLastRow()); };
Hoja_.prototype.getRange = function (r, c, nr, nc) {
  if (typeof r !== 'number') throw new Error('getRange con notación A1 no está en la web');
  return new Rango_(this.st_(), r, c || 1, nr === undefined ? 1 : nr, nc === undefined ? 1 : nc);
};
Hoja_.prototype.getDataRange = function () { return this.getRange(1, 1, this.getLastRow(), this.getLastColumn()); };
Hoja_.prototype.appendRow = function (fila) {
  var st = this.st_(), n = ultFila_(st);
  st.rows.length = Math.max(0, n - 1);            // como Sheets: se escribe tras la última fila con datos
  st.rows.push(fila.slice());
  return this;
};
Hoja_.prototype.deleteRow = function (r) { if (r >= 2) this.st_().rows.splice(r - 2, 1); return this; };
Hoja_.prototype.deleteRows = function (r, n) { if (r >= 2) this.st_().rows.splice(r - 2, n); return this; };
Hoja_.prototype.insertRowsAfter = function (r, n) { var st = this.st_(), args = [Math.max(0, r - 1), 0]; for (var i = 0; i < n; i++) args.push(st.cab.map(function () { return ''; })); Array.prototype.splice.apply(st.rows, args); return this; };
['setFrozenRows', 'setTabColor', 'setColumnWidth', 'setHiddenGridlines', 'activate', 'showSheet', 'hideSheet', 'autoResizeColumns']
  .forEach(function (k) { Hoja_.prototype[k] = function () { return this; }; });

var HOJAS_WEB_ = {};
var LIBRO_ = {
  getId: function () { return 'produccion'; },
  getUrl: function () { return ''; },
  getName: function () { return 'Producción Europea'; },
  getSheetByName: function (n) { if (!DEF_[n]) return null; return HOJAS_WEB_[n] || (HOJAS_WEB_[n] = new Hoja_(n)); },
  insertSheet: function (n) { return LIBRO_.getSheetByName(n); },
  getSheets: function () { return Object.keys(DEF_).map(LIBRO_.getSheetByName); },
  deleteSheet: function () {}
};

/* ---------------- Lo justo de Apps Script para que Código.gs funcione aquí ---------------- */
var FMT_ = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
var DOW_ = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
function partes_(d) { var p = {}; FMT_.formatToParts(d).forEach(function (x) { p[x.type] = x.value; }); return p; }
/* «aaaa-mm-dd hh:mm:ss» en hora de Madrid → milisegundos */
function msMadrid_(y, mo, d, h, mi, s) {
  var guess = Date.UTC(y, mo - 1, d, h, mi, s);
  for (var k = 0; k < 2; k++) {
    var p = partes_(new Date(guess));
    var vista = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    guess += Date.UTC(y, mo - 1, d, h, mi, s) - vista;
  }
  return guess;
}
var Utilities = {
  formatDate: function (d, tz, fmt) {
    var p = partes_(d);
    var out = '', i = 0, lit = false;
    while (i < fmt.length) {
      var ch = fmt[i];
      if (ch === "'") { lit = !lit; i++; continue; }
      if (lit) { out += ch; i++; continue; }
      var j = i; while (j < fmt.length && fmt[j] === ch) j++;
      var n = j - i, tok = fmt.slice(i, j);
      if (ch === 'y') out += p.year;
      else if (ch === 'M') out += p.month;
      else if (ch === 'd') out += p.day;
      else if (ch === 'H') out += p.hour;
      else if (ch === 'm') out += p.minute;
      else if (ch === 's') out += p.second;
      else if (ch === 'u') out += String(DOW_[p.weekday] || 1);
      else out += tok;
      i = j; void n;
    }
    return out;
  },
  parseDate: function (s, tz, fmt) {
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return new Date(NaN);
    return new Date(msMadrid_(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  },
  getUuid: function () { return (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function () { return Math.floor(Math.random() * 16).toString(16); }); },
  base64Decode: function (b64) { var bin = atob(String(b64 || '')), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; },
  sleep: function () {}
};
var LockService = { getScriptLock: function () { return { waitLock: function () {}, tryLock: function () { return true; }, releaseLock: function () {}, hasLock: function () { return true; } }; } };
var CacheService = { getScriptCache: function () { return null; } };   // sin caché compartida: la copia en memoria ya es la caché
var PropertiesService = { getScriptProperties: function () { return { getProperty: function () { return null; }, setProperty: function () {}, deleteProperty: function () {} }; } };
var SpreadsheetApp = { getActive: function () { return LIBRO_; }, flush: function () {}, BorderStyle: {}, create: function () { throw new Error('En la web el informe se descarga directamente'); } };
var ScriptApp = {
  getService: function () { return { getUrl: function () { return CONF.appUrl; } }; },
  getProjectTriggers: function () { return []; }, deleteTrigger: function () {},
  newTrigger: function () { var t = { timeBased: function () { return t; }, everyDays: function () { return t; }, atHour: function () { return t; }, nearMinute: function () { return t; }, inTimezone: function () { return t; }, create: function () { return t; } }; return t; }
};
var Session = { getActiveUser: function () { return { getEmail: function () { return CONF.email; } }; }, getEffectiveUser: function () { return { getEmail: function () { return CONF.email; } }; }, getScriptTimeZone: function () { return 'Europe/Madrid'; } };
/* Los correos se dejan en la cola de Supabase (cola_correos); los manda el ayudante de Apps Script en unos minutos */
var MailApp = {
  sendEmail: function (o) { CORREOS_.push({ para: String(o.to || ''), asunto: String(o.subject || ''), html: String(o.htmlBody || o.body || '') }); },
  getRemainingDailyQuota: function () { return 100; }
};
/* Adjuntos: los nuevos están en Storage («sb:ruta»); los antiguos de Drive se quedan en Drive */
var DriveApp = {
  getFileById: function (id) { return { setTrashed: function () { id = String(id || ''); if (/^sb:/.test(id)) BORRAR_ARCH_.push(id.slice(3)); }, getParents: function () { return { hasNext: function () { return false; } }; }, moveTo: function () {} }; },
  getFolderById: function () { throw new Error('En la web no hay carpetas de Drive'); },
  getFoldersByName: function () { return { hasNext: function () { return false; } }; },
  getRootFolder: function () { throw new Error('En la web no hay carpetas de Drive'); },
  createFolder: function () { throw new Error('En la web no hay carpetas de Drive'); }
};
var UrlFetchApp = { fetch: function () { throw new Error('No disponible en la web'); }, fetchAll: function () { throw new Error('No disponible en la web'); } };
var HtmlService = {}, Charts = { ChartType: {} };

/* ===================== Código.gs (tal cual) ===================== */

/**
 * 🎨 DEPARTAMENTO DISEÑO — Tareas y control de tiempos (Europea de Estanterías)
 * Copia adaptada de «Mis Tareas». Hoja de Google + Apps Script (aplicación web).
 *
 * Instalación (una sola vez): ejecuta «setup» y luego «instalar» (crea los avisos automáticos).
 * Publicar: Implementar › Nueva implementación › Aplicación web ·
 *   Ejecutar como: «El usuario que accede a la aplicación» · Quién tiene acceso: «Cualquier usuario con cuenta de Google»
 *   (y comparte la hoja como Editor con cada persona de Personas).
 *
 * Estructura: Proyecto (tipo «espacio») › Sección (tipo «carpeta») › Mueble (tipo «lista») › tarea › subtarea
 *
 * Hoja Tareas — una fila por tarea o subtarea:
 *   id | padre | titulo | notas | enlace | prioridad | estado | etiquetas | fecha (entrega) | prevista (fin previsto) | orden | creada | actualizada | completada |
 *   origen | origen_id | fase | tablero | lista | responsables
 *   prioridad: 3 urgente · 2 alta · 1 normal · 0 sin prioridad
 *   fase:      el ESTADO de la tarea (Pendiente, En curso, Bloqueado, En espera, Revisión, Entregado…). Lo define cada proyecto (su «tablero»).
 *              La primera fase es la inicial y la última significa «terminada».
 *   estado:    se deduce de la fase (pendiente · en_curso · en_espera · hecha); lo usa la app por dentro.
 *   incidencias: texto libre (vacío = sin incidencias)
 *   responsables: correos separados por comas. Una subtarea sin responsables hereda los de su tarea.
 *   padre:     id de la tarea madre si es subtarea (un solo nivel)
 *
 * Hoja Listas — el árbol: id | nombre | tipo (espacio/carpeta/lista) | padre | orden | color | tablero
 *   («tablero» es el conjunto de estados; se hereda hacia abajo: lista › carpeta › espacio)
 * Hoja Tableros / Fases — conjuntos de estados: Fases = nombre | color | orden | tablero
 * Hoja Personas — email | nombre | rol (Admin / Jefe Dpto. / Diseño) | activo (si/no)
 * Hoja Registros — tiempos: id | email | persona | tarea_id | cliente | proyecto | tarea | inicio | fin | minutos | origen | revisar | nota
 * Hoja Adjuntos — id | tarea_id | tipo | nombre | url | file_id | mime | tamano | fecha | ambito ('' o 'inc:<id de la incidencia>')
 * Hoja Incidencias — id | tarea_id | texto | estado (abierta/resuelta) | creada | creada_por | resuelta | resuelta_por | solucion | actualizada
 *   Al resolverla no se borra nada: queda como historial. Sus fotos y documentos van en Adjuntos con ambito «inc:<id>».
 * Hoja Config — HoraParadaAuto (hh:mm, por defecto 19:00) · meses_archivo
 */

const TZ = 'Europe/Madrid';

const HOJAS = {
  Tareas:    ['id','padre','titulo','notas','enlace','prioridad','estado','etiquetas','fecha','orden','creada','actualizada','completada','origen','origen_id','fase','tablero','lista','responsables','prevista','incidencias','produccion','inicio','depende'],
  Listas:    ['id','nombre','tipo','padre','orden','color','tablero','inicio','entrega','inst_ini','inst_fin'],   // inicio/entrega: plazo del proyecto (Gantt)
  Tableros:  ['nombre','orden'],
  Fases:     ['nombre','color','orden','tablero','tipo'],   // tipo: qué significa el estado (pendiente/en_curso/en_espera/hecha); vacío = automático
  Etiquetas: ['nombre','color','orden'],
  Adjuntos:  ['id','tarea_id','tipo','nombre','url','file_id','mime','tamano','fecha','ambito'],   // ambito: '' = adjuntos de la tarea · 'inc:<id>' = fotos/documentos de esa incidencia
  NotasLargas: ['tarea_id','parte','texto'],
  Personas:  ['email','nombre','rol','activo'],
  Registros: ['id','email','persona','tarea_id','cliente','proyecto','tarea','inicio','fin','minutos','origen','revisar','nota','seccion','lote'],
  Incidencias: ['id','tarea_id','texto','estado','creada','creada_por','resuelta','resuelta_por','solucion','actualizada'],
  Avisos:    ['fecha','email','tarea_id','tipo'],   // 📧 registro de los correos enviados (aviso / resumen)
  Config:    ['clave','valor']
};
HOJAS.Archivo = HOJAS.Tareas.concat(['archivada']);
const MESES_ARCHIVO = 3;   // por defecto; se cambia desde ⚙️ (Config › meses_archivo, 0 = nunca)

const TABLERO_INICIAL = 'Diseño';
const FASES_INICIALES = [
  ['Pendiente', '#87909E'], ['En curso', '#1090E0'], ['Bloqueado', '#D33D44'],
  ['En espera', '#F8AE00'], ['Revisión', '#B660E0'], ['Entregado', '#2E9E6E']
];
const ETIQUETAS_INICIALES = [['urgente', '#DC2626'], ['planos', '#2563EB'], ['3D', '#7C3AED'], ['nesting', '#CA8A04']];
const HORA_PARADA = '19:00';

const COLS_TEXTO = ['lista','fecha','fase','tablero','etiquetas','creada','actualizada','completada','padre','id','origen_id','responsables','prevista','inicio','entrega','depende','inst_ini','inst_fin'];
const COLS_TEXTO_REG = ['id','email','tarea_id','inicio','fin','revisar'];

/* ---------------- Web app ---------------- */
function doGet(e) {
  const t = HtmlService.createTemplateFromFile('Index');
  t.qr = String((e && e.parameter && e.parameter.t) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  t.ver = String((e && e.parameter && e.parameter.v) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);   // enlace de los correos: abre la tarea sin cronómetro
  let uid = ''; try { uid = String(Session.getActiveUser().getEmail() || '').toLowerCase().trim(); } catch (x) {}
  t.uid = uid;   // la pantalla guarda aquí la última copia de datos de ESTA cuenta para abrir al instante
  return t.evaluate()
    .setTitle('Producción Europea')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------------- Instalación ---------------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(HOJAS).forEach(n => {
    const sh = hoja_(n);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HOJAS[n].length).setFontWeight('bold').setBackground('#EEF2FF');
  });
  // fechas, ids y correos como texto, para que Sheets no los convierta
  const t = hoja_('Tareas');
  COLS_TEXTO.forEach(c => {
    const col = HOJAS.Tareas.indexOf(c) + 1;
    t.getRange(1, col, t.getMaxRows(), 1).setNumberFormat('@');
  });
  const r = hoja_('Registros');
  COLS_TEXTO_REG.forEach(c => r.getRange(1, HOJAS.Registros.indexOf(c) + 1, r.getMaxRows(), 1).setNumberFormat('@'));
  const e = hoja_('Etiquetas');
  if (e.getLastRow() < 2) {
    e.getRange(2, 1, ETIQUETAS_INICIALES.length, 3)
     .setValues(ETIQUETAS_INICIALES.map((x, i) => [x[0], x[1], i + 1]));
  }
  const fa = hoja_('Fases');
  if (fa.getLastRow() < 2) {
    fa.getRange(2, 1, FASES_INICIALES.length, 4).setValues(FASES_INICIALES.map((x, i) => [x[0], x[1], i + 1, TABLERO_INICIAL]));
  }
  tableros_();
  // la persona que instala es la primera administradora
  if (!leer_('Personas').length) {
    const mi = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
    if (mi) hoja_('Personas').getRange(2, 1, 1, 4).setNumberFormat('@').setValues([[mi, 'Administrador', 'Admin', 'si']]);
  }
  const cf = hoja_('Config'); cf.getRange(1, 2, cf.getMaxRows(), 1).setNumberFormat('@');
  if (!leer_('Config').some(c => c.clave === 'HoraParadaAuto')) cf.appendRow(['HoraParadaAuto', HORA_PARADA]);
  carpetaAdjuntos_();
  ['Hoja 1', 'Sheet1', 'Hoja1'].forEach(n => { const s = ss.getSheetByName(n); if (s && ss.getSheets().length > 1) ss.deleteSheet(s); });
  return 'OK';
}

/* Crea los disparadores diarios: archivo (3:00) y parada automática de cronómetros (HoraParadaAuto) */
function instalar() {
  soloSistema_();
  ScriptApp.getProjectTriggers().forEach(t => { if (['autoParar', 'archivarAntiguas'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
  const hm = String(cfg_('HoraParadaAuto', HORA_PARADA)).split(':');
  ScriptApp.newTrigger('autoParar').timeBased().everyDays(1).atHour(parseInt(hm[0], 10) || 19).nearMinute(parseInt(hm[1], 10) || 0).inTimezone(TZ).create();
  ScriptApp.newTrigger('archivarAntiguas').timeBased().everyDays(1).atHour(3).inTimezone(TZ).create();
  return 'Listo: parada automática a las ' + cfg_('HoraParadaAuto', HORA_PARADA) + ' y archivo a las 3:00';
}

/* Rendimiento: dentro de una misma ejecución cada hoja se abre y se comprueba una sola vez; y el esquema, una vez cada 6 h */
let HOJAS_OK_ = {}, LC_ = {}, LOCK_ = null;
let CACHE_ON_ = true, DIRTYSH_ = {}, FROMC_ = {}, CABS_ = {}, PRE_ = false, VERS_ = null;
let ESQOK_ = null, FRESCO_ = {};   // FRESCO_: hojas que esta ejecución acaba de cambiar → al devolver datos se leen de la hoja, nunca de la caché
function esquemaOk_(nombre) {
  if (ESQOK_ === null) {
    ESQOK_ = {};
    try { ESQOK_ = CacheService.getScriptCache().getAll(Object.keys(HOJAS).map(n => 'esq_' + ESQ_ + '_' + n)) || {}; } catch (e) {}
  }
  return ESQOK_['esq_' + ESQ_ + '_' + nombre] === '1';
}
function marcaEsquema_(nombre) { try { CacheService.getScriptCache().put('esq_' + ESQ_ + '_' + nombre, '1', 21600); } catch (e) {} }
const ESQ_ = (function () { const t = JSON.stringify(HOJAS); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return 'v' + (h >>> 0).toString(36); })();
/* Con el bloqueo tomado se lee SIEMPRE de la hoja (nunca de la caché), porque se van a escribir filas por su número.
 * Al soltarlo, si hubo cambios, se renueva la versión de la caché compartida para que nadie lea datos viejos. */
function tomaLock_(ms) {
  const l = LockService.getScriptLock(); l.waitLock(ms);
  CACHE_ON_ = false; LC_ = {}; FROMC_ = {}; VERS_ = null;
  const w = { hasLock: () => l.hasLock(), releaseLock: () => {
    if (hayCambios_()) { FRESCO_ = Object.assign(FRESCO_, DIRTYSH_); try { SpreadsheetApp.flush(); } catch (e) {} bumpCache_(); }   // los cambios quedan escritos ANTES de que otro pueda leer
    l.releaseLock();
  } };
  LOCK_ = w; return w;
}
/* Devuelve los datos DESPUÉS de soltar el bloqueo: los demás no esperan a que se arme la respuesta */
function datosLibre_() { if (LOCK_ && LOCK_.hasLock()) LOCK_.releaseLock(); LOCK_ = null; return getData(); }
function invalida_() { LC_ = {}; }
function invalidaHoja_(n) { delete LC_[n]; DIRTYSH_[n] = true; }
function hayCambios_() { return Object.keys(DIRTYSH_).length > 0; }

/* ---- Caché compartida de las hojas (CacheService): lecturas casi instantáneas mientras nadie escriba ----
 * Cada cambio hecho desde la app renueva la «versión» y la caché anterior deja de valer. Los cambios hechos a mano en la
 * hoja de Google tardan como mucho CACHE_TTL_ segundos en verse (o al pulsar 🔄). */
const CACHE_TTL_ = 120, CACHE_TROZO_ = 45000, CACHE_MAX_ = 900000, SIN_CACHE_ = { Archivo: 1 };
function cacheSvc_() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }
/* Cada hoja tiene su propia «versión» en la caché (pe_v:Hoja): al escribir una hoja solo se renueva la suya,
 * así que tras un cambio en Tareas, por ejemplo, Registros y Personas siguen saliendo de la caché. */
function nuevaVer_() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function versiones_(nombres, crear) {
  const c = cacheSvc_(); if (!c) return {};
  VERS_ = VERS_ || {};
  const faltan = nombres.filter(n => !VERS_[n]);
  if (faltan.length) {
    try {
      const got = c.getAll(faltan.map(n => 'pe_v:' + n)), nuevo = {};
      faltan.forEach(n => { const v = got['pe_v:' + n]; if (v) VERS_[n] = v; else if (crear) { VERS_[n] = nuevaVer_(); nuevo['pe_v:' + n] = VERS_[n]; } });
      if (Object.keys(nuevo).length) c.putAll(nuevo, 21600);
    } catch (e) {}
  }
  return VERS_;
}
/* Renueva la versión de las hojas escritas (o de todas): lo que hubiera en la caché deja de valer */
function bumpCache_(todas) {
  const nombres = todas ? Object.keys(HOJAS) : Object.keys(DIRTYSH_);
  DIRTYSH_ = {};
  const c = cacheSvc_(); if (!c || !nombres.length) return;
  VERS_ = VERS_ || {};
  const o = {};
  nombres.forEach(n => { const v = nuevaVer_(); o['pe_v:' + n] = v; VERS_[n] = v; });
  try { c.putAll(o, 21600); } catch (e) {}
}
/* Trae de la caché las hojas que haya (una sola vez por ejecución) → LC_ y FROMC_.
 * El primer trozo de cada hoja empieza por «nº de trozos|», así que casi siempre basta una sola consulta. */
function precargaCache_(nombres, vs) {
  PRE_ = true;
  const c = cacheSvc_(); if (!c || !vs) return;
  try {
    const ns = nombres.filter(n => !SIN_CACHE_[n] && !LC_[n] && !FRESCO_[n] && vs[n]); if (!ns.length) return;
    const k = (n, i) => 'pe:' + n + ':' + vs[n] + ':' + i;
    const r0 = c.getAll(ns.map(n => k(n, 0))), partes = {}, pedir = [];
    ns.forEach(n => {
      const t = r0[k(n, 0)]; if (t === undefined || t === null) return;
      const i = t.indexOf('|'), cnt = parseInt(t.slice(0, i), 10); if (!(cnt > 0)) return;
      partes[n] = [t.slice(i + 1)]; partes[n].cnt = cnt;
      for (let j = 1; j < cnt; j++) pedir.push(k(n, j));
    });
    const rest = pedir.length ? c.getAll(pedir) : {};
    Object.keys(partes).forEach(n => {
      let txt = partes[n][0], ok = true;
      for (let j = 1; j < partes[n].cnt; j++) { const t = rest[k(n, j)]; if (t === undefined || t === null) { ok = false; break; } txt += t; }
      if (!ok) return;
      try { LC_[n] = JSON.parse(txt, (kk, x) => (x && typeof x === 'object' && x.__d !== undefined) ? new Date(x.__d) : x); FROMC_[n] = true; } catch (e) {}
    });
  } catch (e) {}
}
/* Guarda en la caché lo que esta ejecución leyó de la hoja (menos lo que se haya escrito mientras tanto) */
function guardaCache_() {
  const c = cacheSvc_(); if (!c || !VERS_) return;
  try {
    const put = {};
    Object.keys(LC_).forEach(n => {
      if (FROMC_[n] || SIN_CACHE_[n] || !HOJAS[n] || DIRTYSH_[n] || !VERS_[n]) return;
      const txt = JSON.stringify(LC_[n], function (k, x) { const o = this[k]; return Object.prototype.toString.call(o) === '[object Date]' ? { __d: o.getTime() } : x; });
      if (txt.length > CACHE_MAX_) return;
      const cnt = Math.max(1, Math.ceil(txt.length / CACHE_TROZO_));
      for (let i = 0; i < cnt; i++) put['pe:' + n + ':' + VERS_[n] + ':' + i] = (i === 0 ? cnt + '|' : '') + txt.slice(i * CACHE_TROZO_, (i + 1) * CACHE_TROZO_);
    });
    const ks = Object.keys(put);
    for (let i = 0; i < ks.length; i += 50) { const parte = {}; ks.slice(i, i + 50).forEach(kk => parte[kk] = put[kk]); c.putAll(parte, CACHE_TTL_); }
  } catch (e) {}
}
/* Lectura fresca (sin caché) para los casos en que se va a escribir sin bloqueo */
function leerFresco_(nombre) { delete LC_[nombre]; delete FROMC_[nombre]; const m = CACHE_ON_; CACHE_ON_ = false; try { return leer_(nombre); } finally { CACHE_ON_ = m; } }

/* Hojas «vigiladas»: cualquier escritura invalida lo memorizado de esa hoja (y la caché compartida al soltar el bloqueo) */
const ESCRIBE_SH_ = { appendRow: 1, deleteRow: 1, deleteRows: 1, insertRows: 1, insertRowsAfter: 1, insertRowsBefore: 1, insertRowAfter: 1, insertRowBefore: 1, clear: 1, clearContents: 1, sort: 1, moveRows: 1 };
const ESCRIBE_RG_ = { setValue: 1, setValues: 1, setFormula: 1, setFormulas: 1, clearContent: 1, clear: 1, copyTo: 1, sort: 1, setRichTextValue: 1, setRichTextValues: 1, insertCheckboxes: 1 };
function vigila_(sh, nombre) {
  const envRango = r => {
    const p = new Proxy(r, {
      get(t, k) {
        if (k === '__raw') return t;
        const x = t[k]; if (typeof x !== 'function') return x;
        return function () { const res = x.apply(t, arguments); if (ESCRIBE_RG_[k]) invalidaHoja_(nombre); return res === t ? p : res; };
      }
    });
    return p;
  };
  return new Proxy(sh, {
    get(t, k) {
      if (k === '__raw') return t;
      const x = t[k]; if (typeof x !== 'function') return x;
      if (k === 'getRange') return function () { return envRango(t.getRange.apply(t, arguments)); };
      return function () { const res = x.apply(t, arguments); if (ESCRIBE_SH_[k]) invalidaHoja_(nombre); return res; };
    }
  });
}
function cabDe_(sh, nombre) {
  if (!CABS_[nombre]) CABS_[nombre] = (sh.__raw || sh).getRange(1, 1, 1, (sh.__raw || sh).getLastColumn()).getValues()[0].map(String);
  return CABS_[nombre];
}
function hoja_(nombre) {
  if (HOJAS_OK_[nombre]) return HOJAS_OK_[nombre];
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(nombre);
  const cab = HOJAS[nombre];
  if (sh && esquemaOk_(nombre)) { HOJAS_OK_[nombre] = vigila_(sh, nombre); return HOJAS_OK_[nombre]; }
  if (!sh) {
    sh = ss.insertSheet(nombre);
    sh.getRange(1, 1, 1, cab.length).setValues([cab]);
    DIRTYSH_[nombre] = true;
    HOJAS_OK_[nombre] = vigila_(sh, nombre);
    return HOJAS_OK_[nombre];
  }
  // añade columnas nuevas si faltan (por si la app crece)
  const ult = Math.max(sh.getLastColumn(), 1);
  const act = sh.getRange(1, 1, 1, ult).getValues()[0].map(String);
  if (!act[0]) { sh.getRange(1, 1, 1, cab.length).setValues([cab]); DIRTYSH_[nombre] = true; HOJAS_OK_[nombre] = vigila_(sh, nombre); return HOJAS_OK_[nombre]; }
  const faltan = cab.filter(c => act.indexOf(c) < 0);
  if (faltan.length) {
    sh.getRange(1, ult + 1, 1, faltan.length).setValues([faltan]);
    faltan.forEach((c, i) => { if (COLS_TEXTO.indexOf(c) >= 0) sh.getRange(1, ult + 1 + i, sh.getMaxRows(), 1).setNumberFormat('@'); });
  }
  HOJAS_OK_[nombre] = vigila_(sh, nombre);
  marcaEsquema_(nombre);
  return HOJAS_OK_[nombre];
}

/* ---------------- Utilidades ---------------- */
function hoyStr_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function ahoraStr_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"); }
function nuevoId_() { return 't' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }

function normFecha_(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  let s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2); }
  return s;
}
function normHora_(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'HH:mm');
  const m = String(v).trim().match(/^(\d{1,2})[:.h](\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : String(v).trim();
}
function normTexto_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, "yyyy-MM-dd'T'HH:mm:ss");
  return v === null || v === undefined ? '' : String(v);
}
function listaEtiq_(v) {
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  return String(v || '').split(',').map(x => x.trim().replace(/^#/, '')).filter(Boolean);
}
function normEstado_(v) {
  const s = String(v || '').toLowerCase().trim();
  if (s === 'hecha' || s === 'hecho' || s === 'completada' || s === 'true') return 'hecha';
  if (s === 'en_curso' || s === 'en curso' || s === 'curso') return 'en_curso';
  if (s === 'en_espera' || s === 'en espera' || s === 'espera' || s === 'esperando') return 'en_espera';
  return 'pendiente';
}
function normPrio_(v) { const n = parseInt(v, 10); return n >= 0 && n <= 3 ? n : 0; }

/* Lee una hoja como lista de objetos (con _fila = número de fila real) */
function leer_(nombre) {
  if (LC_[nombre]) return LC_[nombre];
  if (CACHE_ON_ && !SIN_CACHE_[nombre] && !PRE_) { precargaCache_([nombre], versiones_([nombre], false)); PRE_ = false; if (LC_[nombre]) return LC_[nombre]; }
  const sh = hoja_(nombre);
  const datos = sh.getDataRange().getValues();
  let res = [];
  if (datos.length >= 2) {
    const cab = datos[0].map(String), nc = cab.length;
    for (let i = 1; i < datos.length; i++) {
      const r = datos[i], o = { _fila: i + 1 };
      let vacio = true;
      for (let j = 0; j < nc; j++) { const c = cab[j]; if (c) { const v = r[j]; o[c] = v; if (v !== '') vacio = false; } }
      if (!vacio) res.push(o);
    }
  }
  LC_[nombre] = res;
  return res;
}

function tareaLimpia_(o) {
  return {
    id: normTexto_(o.id),
    padre: normTexto_(o.padre),
    titulo: normTexto_(o.titulo),
    notas: normTexto_(o.notas),
    enlace: normTexto_(o.enlace),
    prioridad: normPrio_(o.prioridad),
    estado: normEstado_(o.estado),
    etiquetas: listaEtiq_(o.etiquetas),
    fecha: normFecha_(o.fecha),
    orden: Number(o.orden) || 0,
    creada: normTexto_(o.creada),
    actualizada: normTexto_(o.actualizada),
    completada: normTexto_(o.completada),
    origen: normTexto_(o.origen),
    origen_id: normTexto_(o.origen_id),
    fase: normTexto_(o.fase).trim(),
    tablero: normTexto_(o.tablero).trim(),
    lista: normTexto_(o.lista).trim(),
    responsables: listaEmails_(o.responsables),
    prevista: normFecha_(o.prevista),
    inicio: normFecha_(o.inicio),   // inicio previsto (Gantt)
    depende: String(o.depende || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean),   // ids de las tareas que tienen que terminar antes
    incidencias: normTexto_(o.incidencias),
    produccion: normTexto_(o.produccion).trim(),   // proyecto de producción creado desde este cliente
    // campos de Mis Tareas que aquí ya no existen (la ficha los ignora)
    hora: '', hora_fin: '', repetir: '', evento_id: '', foco: false, aviso: '', espera_quien: '', espera_reclamar: ''
  };
}
function listaEmails_(v) {
  if (Array.isArray(v)) v = v.join(',');
  return String(v || '').split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
}

/* Filas escritas a mano o por Claude sin id: se les pone uno */
function asegurarIds_() {
  if (!leer_('Tareas').some(f => !String(f.id || '').trim() && String(f.titulo || '').trim())) return;   // lo normal: nada que hacer
  const sh = hoja_('Tareas');
  const filas = leerFresco_('Tareas');
  const cab = cabDe_(sh, 'Tareas');
  const cId = cab.indexOf('id') + 1, cCre = cab.indexOf('creada') + 1, cEst = cab.indexOf('estado') + 1;
  filas.forEach(f => {
    if (!String(f.id || '').trim() && String(f.titulo || '').trim()) {
      invalida_();
      sh.getRange(f._fila, cId).setValue(nuevoId_());
      if (!f.creada) sh.getRange(f._fila, cCre).setValue(ahoraStr_());
      if (!f.estado) sh.getRange(f._fila, cEst).setValue('pendiente');
    }
  });
}

/* ---------- Notas largas (más de lo que cabe en una celda) ---------- */
const NOTA_MAX = 1e9, NOTA_TROZO = 40000, MARCA_NL = '§NL§';
function guardarNotaLarga_(id, texto) {
  borrarNotaLarga_([id]);
  const sh = hoja_('NotasLargas'), filas = [];
  for (let i = 0, n = 1; i < texto.length; i += NOTA_TROZO, n++) filas.push([id, n, texto.slice(i, i + NOTA_TROZO)]);
  sh.getRange(sh.getLastRow() + 1, 1, filas.length, 3).setNumberFormat('@').setValues(filas);
}
function borrarNotaLarga_(ids) {
  const set = {}; ids.forEach(i => set[String(i)] = true);
  const sh = hoja_('NotasLargas');
  leer_('NotasLargas').filter(f => set[String(f.tarea_id)]).map(f => f._fila).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
}
/* Sustituye la marca por la nota completa */
function expandirNotas_(lista) {
  if (!lista.some(t => String(t.notas).indexOf(MARCA_NL) === 0)) return lista;
  const partes = {};
  leer_('NotasLargas').forEach(f => (partes[String(f.tarea_id)] = partes[String(f.tarea_id)] || []).push([Number(f.parte), String(f.texto)]));
  lista.forEach(t => {
    if (String(t.notas).indexOf(MARCA_NL) === 0 && partes[t.id]) t.notas = partes[t.id].sort((a, b) => a[0] - b[0]).map(x => x[1]).join('');
  });
  return lista;
}

/* ⚡ Modo lote: mientras está activo, las filas NUEVAS no se escriben una a una (appendRow), se juntan y se
 * escriben todas de golpe con un solo setValues por hoja al llamar a loteFin_(). Para copias grandes (duplicar). */
let LOTE_ = null;
function loteIni_() { LOTE_ = {}; }
function loteFin_() {
  const L = LOTE_; LOTE_ = null;
  if (!L) return;
  Object.keys(L).forEach(k => { const b = L[k]; if (b.rows.length) b.raw.getRange(b.base + 1, 1, b.rows.length, b.len).setValues(b.rows); });
}
function escribirFila_(sh, fila, t) {
  const nombreSh = Object.keys(HOJAS).find(n => HOJAS_OK_[n] === sh) || '';
  const raw = sh.__raw || sh;
  const cab = cabDe_(sh, nombreSh);
  if (t.notas && String(t.notas).length > NOTA_MAX && t.id) {
    guardarNotaLarga_(t.id, String(t.notas));
    t = Object.assign({}, t, { notas: MARCA_NL + String(t.notas).slice(0, 1000) });
  }
  const fila_ = cab.map(c => {
    if (c === 'etiquetas') return (t.etiquetas || []).join(', ');
    if (c === 'responsables') return (t.responsables || []).join(', ');
    if (c === 'depende') return [].concat(t.depende || []).join(',');
    return t[c] === undefined || t[c] === null ? '' : t[c];
  });
  // se escribe sobre la hoja «sin vigilar» y se mantiene la memoria al día (así no hay que releer la hoja entera tras cada fila)
  const mem = nombreSh && LC_[nombreSh] ? LC_[nombreSh] : null;
  if (fila) {
    raw.getRange(fila, 1, 1, fila_.length).setValues([fila_]);
    if (mem) { const o = mem.find(x => x._fila === fila); if (o) cab.forEach((c, i) => { if (c) o[c] = fila_[i]; }); else delete LC_[nombreSh]; }
  } else if (LOTE_) {
    const k = nombreSh || ('_' + raw.getName());
    const b = LOTE_[k] || (LOTE_[k] = { raw: raw, base: raw.getLastRow(), len: fila_.length, rows: [] });
    b.rows.push(fila_);
    if (mem) { const o = { _fila: b.base + b.rows.length }; cab.forEach((c, i) => { if (c) o[c] = fila_[i]; }); mem.push(o); }
  } else {
    raw.appendRow(fila_);
    if (mem) { const o = { _fila: raw.getLastRow() }; cab.forEach((c, i) => { if (c) o[c] = fila_[i]; }); mem.push(o); }
  }
  if (nombreSh) DIRTYSH_[nombreSh] = true;
}


/* ---------------- Personas y permisos ---------------- */
/* Funciones de mantenimiento (instalar, disparadores…): las puede lanzar el dueño desde el editor o un disparador,
 * pero no un operario desde la app. Antes de que haya nadie en Personas (primera instalación) se dejan pasar. */
function soloSistema_() {
  if (!miCorreo_()) return;
  if (!leer_('Personas').length) return;
  const y = yo_();
  if (!y.jefe) throw new Error('Solo el Admin o el Jefe Dpto. pueden hacer esto');
}
function miCorreo_() {
  let e = '';
  try { e = Session.getActiveUser().getEmail(); } catch (x) {}
  if (!e) { try { e = Session.getEffectiveUser().getEmail(); } catch (x) {} }
  return String(e || '').toLowerCase().trim();
}
/* Quién es quien llama: {ok, email, nombre, rol, jefe} · ok=false si no está en la hoja Personas (o está de baja) */
function yo_() {
  const email = miCorreo_();
  const busca = ps => ps.find(x => String(x.email).toLowerCase().trim() === email);
  let p = busca(leer_('Personas'));
  if (!p && FROMC_['Personas']) p = busca(leerFresco_('Personas'));   // recién dada de alta a mano en la hoja: no esperes a que caduque la caché
  if (!p || /^(no|n|0|false|baja)$/i.test(String(p.activo || 'si').trim())) return { ok: false, email: email, nombre: '', rol: '', jefe: false };
  const rol = String(p.rol || 'Diseño').trim();
  return { ok: true, email: email, nombre: String(p.nombre || email), rol: rol, jefe: /^(admin|jefe)/i.test(rol) };
}
function exigeYo_() { const y = yo_(); if (!y.ok) throw new Error('Tu cuenta (' + (y.email || 'desconocida') + ') no está dada de alta en Personas'); return y; }
function exigeJefe_() { const y = exigeYo_(); if (!y.jefe) throw new Error('Solo el Admin o el Jefe Dpto. pueden hacer esto'); return y; }
/* Responsables efectivos de una tarea: los suyos o, si no tiene, los de su tarea madre */
function respEf_(f, filas, mapa) {
  let r = listaEmails_(f.responsables);
  if (!r.length && f.padre) { const m = mapa ? mapa[String(f.padre)] : filas.find(x => String(x.id) === String(f.padre)); if (m) r = listaEmails_(m.responsables); }
  return r;
}
function esMia_(f, filas, yo, mapa) { return esGen_(f) || respEf_(f, filas, mapa).indexOf(yo.email) >= 0; }
/* ---- Tareas generales con QR (Limpieza, Ayudar a un compañero…): no son de ningún proyecto, cualquiera puede cronometrarlas
 *      y solo el Admin / Jefe Dpto. las crea, renombra o borra. Se guardan en Tareas con origen «qr_general». ---- */
const ORIGEN_GEN = 'qr_general', PROY_GEN = 'Tareas generales';
function esGen_(f) { return !!f && String(f.origen || '') === ORIGEN_GEN; }
function noGenSinJefe_(f, yo) { if (esGen_(f) && !yo.jefe) throw new Error('Las tareas generales solo las cambia el Admin o el Jefe Dpto.'); }
function crearGeneral(nombre) {
  exigeJefe_();
  nombre = String(nombre || '').replace(/\s+/g, ' ').trim();
  if (!nombre) throw new Error('Escribe el nombre de la tarea (por ejemplo «Limpieza»)');
  const lock = tomaLock_(20000);
  try {
    if (leer_('Tareas').some(f => esGen_(f) && mismo_(f.titulo, nombre))) throw new Error('Ya tienes una tarea general «' + nombre + '»');
    guardarTarea_({ titulo: nombre, origen: ORIGEN_GEN, lista: '', padre: '' });
    return Object.assign(datosLibre_(), { aviso: '🔳 Creada: ' + nombre });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function guardarPersona(p) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const email = String(p.email || '').toLowerCase().trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Pon un correo de Google válido');
    // «Admin» y «Jefe Dpto.» dan permisos de jefe; cualquier otro nombre (Diseño, Montador, Lacador…) es un puesto de operario
    let rol = String(p.rol || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (/^admin$/i.test(rol)) rol = 'Admin';
    else if (/^jefe( dpto\.?)?$/i.test(rol)) rol = 'Jefe Dpto.';
    else if (/^(admin|jefe)/i.test(rol)) throw new Error('Los nombres que empiezan por «Admin» o «Jefe» están reservados a los permisos de jefe. Usa otro (por ejemplo «Encargado de montaje»).');
    else if (!rol) rol = 'Diseño';
    const sh = hoja_('Personas'), f = leer_('Personas').find(x => String(x.email).toLowerCase().trim() === String(p.antiguo || email).toLowerCase().trim());
    const fila = [email, String(p.nombre || '').trim() || email, rol, p.activo === false || /^(no|0|false)$/i.test(String(p.activo)) ? 'no' : 'si'];
    if (f) sh.getRange(f._fila, 1, 1, 4).setNumberFormat('@').setValues([fila]);
    else sh.getRange(sh.getLastRow() + 1, 1, 1, 4).setNumberFormat('@').setValues([fila]);
    if (fila[3] === 'no') cerrarAbiertos_(email, 'baja');
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function borrarPersona(email) {
  const yo = exigeJefe_();
  email = String(email || '').toLowerCase().trim();
  if (email === yo.email) throw new Error('No puedes borrarte a ti mismo');
  const lock = tomaLock_(20000);
  try {
    const f = leer_('Personas').find(x => String(x.email).toLowerCase().trim() === email);
    if (f) hoja_('Personas').deleteRow(f._fila);
    cerrarAbiertos_(email, 'baja');
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Si la hoja está recién creada y aún no se ejecutó setup: pone los estados y las etiquetas de partida */
function sembrarBase_() {
  try {
    if (!leer_('Fases').length && !leerFresco_('Fases').length) { const fa = hoja_('Fases'); fa.getRange(2, 1, FASES_INICIALES.length, 4).setValues(FASES_INICIALES.map((x, i) => [x[0], x[1], i + 1, TABLERO_INICIAL])); }
    if (!leer_('Etiquetas').length && !leerFresco_('Etiquetas').length) { const e = hoja_('Etiquetas'); e.getRange(2, 1, ETIQUETAS_INICIALES.length, 3).setValues(ETIQUETAS_INICIALES.map((x, i) => [x[0], x[1], i + 1])); }
    tableros_();
  } catch (err) { /* un diseñador sin permiso de escritura simplemente no siembra */ }
}

/* ---------------- Lectura para la app ---------------- */
function getData(forzar) {
  if (forzar) { LC_ = {}; FROMC_ = {}; VERS_ = null; bumpCache_(true); }
  CACHE_ON_ = true;
  precargaCache_(Object.keys(HOJAS), versiones_(Object.keys(HOJAS).filter(n => !SIN_CACHE_[n]), true));
  const r = getData_();
  guardaCache_();
  if (hayCambios_()) bumpCache_();   // si se escribió sin bloqueo (cronómetros vencidos, ids…), esa hoja se renueva
  return r;
}
function getData_() {
  const yo = yo_();
  if (!yo.ok) return { sinAcceso: true, email: yo.email };
  asegurarIds_();
  sembrarBase_();
  cerrarVencidos_();
  migrarIncidencias_();
  const hoy = hoyStr_();
  const filasT = leer_('Tareas');
  let todas = expandirNotas_(filasT.map(tareaLimpia_).filter(t => t.id && t.titulo));
  if (false) {
    // cada diseñador ve solo lo suyo (y la tarea madre de sus subtareas, para situarse)
    const mias = {};
    const mapaF = {}; filasT.forEach(f => mapaF[String(f.id)] = f);
    filasT.forEach(f => { if (esMia_(f, filasT, yo, mapaF)) { mias[String(f.id)] = true; if (f.padre) mias[String(f.padre)] = true; } });
    todas = todas.filter(t => mias[t.id]);
  }
  const generales = todas.filter(t => t.origen === ORIGEN_GEN && !t.padre).sort((a, b) => a.titulo.localeCompare(b.titulo, 'es'));
  todas = todas.filter(t => t.origen !== ORIGEN_GEN);
  const mapaT = {}; todas.forEach(t => mapaT[t.id] = t);
  todas.forEach(t => { t.efectivos = respEfT_(t, todas, mapaT); });
  const tareas = todas;
  const tableros = tableros_();
  const tb0 = tableros.length ? tableros[0].nombre : '';
  const fases = leer_('Fases').map(f => ({ nombre: String(f.nombre), color: String(f.color || '#64748B'), orden: Number(f.orden) || 0, tablero: String(f.tablero || tb0), tipo: tipoFase_(f.tipo) }))
    .filter(f => f.nombre).sort((a, b) => a.orden - b.orden);
  const etiquetas = leer_('Etiquetas').map(e => ({ nombre: String(e.nombre), color: String(e.color || '#64748B'), orden: Number(e.orden) || 0 }))
    .filter(e => e.nombre).sort((a, b) => a.orden - b.orden);
  const conocidas = {};
  etiquetas.forEach(e => conocidas[e.nombre.toLowerCase()] = true);
  todas.forEach(t => t.etiquetas.forEach(n => {
    if (!conocidas[n.toLowerCase()]) { conocidas[n.toLowerCase()] = true; etiquetas.push({ nombre: n, color: '#64748B', orden: 999 }); }
  }));
  const ids = {};
  tareas.forEach(t => ids[t.id] = true);
  const adjuntos = leer_('Adjuntos').filter(a => ids[String(a.tarea_id)]).map(a => ({
    id: String(a.id), tarea_id: String(a.tarea_id), tipo: String(a.tipo || 'archivo'), nombre: String(a.nombre || ''),
    url: String(a.url || ''), file_id: String(a.file_id || ''), mime: String(a.mime || ''), tamano: Number(a.tamano) || 0, fecha: normTexto_(a.fecha),
    ambito: ambito_(a.ambito)
  }));
  // horas por tarea y cronómetro en marcha
  const ahora = Date.now();
  const horas = {}, diasReal = {};
  let crono = null; const cronos = [], nLote = cuentaLotes_();
  leer_('Registros').forEach(r => {
    const mine = String(r.email).toLowerCase() === yo.email;
    const ini = toMs_(r.inicio), fin = String(r.fin || '') ? toMs_(r.fin) : null;
    const min = fin === null ? Math.max(0, (ahora - ini) / 60000) / (r.lote ? (nLote[String(r.lote)] || 1) : 1) : Number(r.minutos) || 0;
    horas[String(r.tarea_id)] = (horas[String(r.tarea_id)] || 0) + min;
    const dR = String(r.inicio || '').slice(0, 10), kR = String(r.tarea_id);
    if (dR) { const x = diasReal[kR]; if (!x) diasReal[kR] = [dR, dR]; else { if (dR < x[0]) x[0] = dR; if (dR > x[1]) x[1] = dR; } }
    if (fin === null && mine) { crono = { id: String(r.id), tarea_id: String(r.tarea_id), cliente: String(r.cliente), proyecto: String(r.proyecto), seccion: String(r.seccion || ''), tarea: String(r.tarea), inicioMs: ini, lote: String(r.lote || ''), loteN: r.lote ? (nLote[String(r.lote)] || 1) : 1 }; cronos.push(crono); }
  });
  Object.keys(horas).forEach(k => horas[k] = Math.round(horas[k]));
  const personas = leer_('Personas').map(p => ({ email: String(p.email).toLowerCase().trim(), nombre: String(p.nombre || p.email), rol: String(p.rol || 'Diseño'), activo: !/^(no|n|0|false|baja)$/i.test(String(p.activo || 'si').trim()) }));
  const urls = urls_();
  generales.forEach(t => { t.efectivos = []; });
  const incidencias = leer_('Incidencias').filter(i => ids[String(i.tarea_id)]).map(incLimpia_).filter(i => i.id);
  return { hoy: hoy, tareas: tareas, generales: generales, incidencias: incidencias, etiquetas: etiquetas, tableros: tableros, fases: fases, adjuntos: adjuntos, listas: listas_(), url: urls.u,
           mesesArchivo: mesesArchivo_(), totalHechas: todas.filter(t => t.estado === 'hecha').length,
           yo: { email: yo.email, nombre: yo.nombre, rol: yo.rol, jefe: yo.jefe }, personas: personas,
           nombres: personas.reduce((o, p) => { o[p.email] = p.nombre; return o; }, {}),
           crono: crono, cronos: cronos, multi: multiCrono_(yo), multiRoles: yo.jefe ? rolesMulti_() : [], roles: yo.jefe ? Array.from(new Set(personas.map(p => p.rol))) : [], horas: horas, diasReal: diasReal, demo: yo.jefe ? !!String(cfg_('Demo', '')).trim() : false, ahoraMs: ahora, webUrl: urls.w, horaParada: String(cfg_('HoraParadaAuto', HORA_PARADA)), avisos: yo.jefe ? cfgAvisos_() : null, avisados: yo.jefe ? avisados_() : null, creados: yo.jefe ? {} : creados_() };
}
/* Direcciones de la hoja y de la app web: no cambian, así que se guardan en la caché en vez de pedirlas cada vez */
function urls_() {
  const c = cacheSvc_();
  try { const t = c && c.get('pe_urls'); if (t) return JSON.parse(t); } catch (e) {}
  const o = { u: SpreadsheetApp.getActive().getUrl(), w: ScriptApp.getService().getUrl() || '' };
  try { if (c && o.w) c.put('pe_urls', JSON.stringify(o), 21600); } catch (e) {}
  return o;
}
function respEfT_(t, todas, mapa) {
  if (t.responsables.length || !t.padre) return t.responsables;
  const m = mapa ? mapa[t.padre] : todas.find(x => x.id === t.padre);
  return m ? m.responsables : [];
}

/* ---------------- Guardar / editar ---------------- */
function guardarTarea(t) {
  const yo = exigeYo_();
  if (!yo.jefe) { const f0 = leer_('Tareas').find(x => String(x.id) === String(t.id)); if (f0) noGenSinJefe_(f0, yo); }
  const lock = tomaLock_(20000);
  try {
    guardarTarea_(t);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function guardarTarea_(t) {
  t = ajustaAsig_(t);
  const sh = hoja_('Tareas');
  const filas = leer_('Tareas');
  const prev = t.id && !t.nueva ? filas.find(f => String(f.id) === String(t.id)) : null;
  const base = prev ? tareaLimpia_(prev) : { id: t.id || nuevoId_(), creada: ahoraStr_(), orden: Date.now(), origen: t.origen || 'app', estado: 'pendiente', prioridad: 0, etiquetas: [], fase: '', tablero: '', lista: '', responsables: [], prevista: '', produccion: '' };
  const n = Object.assign({}, base);
  ['padre','titulo','notas','enlace','origen','origen_id','produccion'].forEach(k => { if (t[k] !== undefined) n[k] = String(t[k]); });
  if (t.incidencias !== undefined) n.incidencias = String(t.incidencias || '').slice(0, 40000);
  if (t.prioridad !== undefined) n.prioridad = normPrio_(t.prioridad);
  if (t.lista !== undefined) n.lista = String(t.lista || '').trim();
  if (t.responsables !== undefined) n.responsables = listaEmails_(t.responsables);
  if (t.etiquetas !== undefined) n.etiquetas = listaEtiq_(t.etiquetas);
  if (t.fecha !== undefined) n.fecha = normFecha_(t.fecha);
  if (t.prevista !== undefined) n.prevista = normFecha_(t.prevista);
  if (t.inicio !== undefined) n.inicio = normFecha_(t.inicio);
  if (t.depende !== undefined) n.depende = [].concat(t.depende || []).join(',').split(/[,;\s]+/).map(x => x.trim()).filter(x => x && x !== String(n.id));
  if (t.orden !== undefined && t.orden !== '') n.orden = Number(t.orden) || n.orden;
  n.titulo = String(n.titulo || '').trim();
  if (!n.titulo) throw new Error('La tarea necesita un título');
  // estado = fase: la fase manda; si solo llega el estado (casilla ✓), se busca la fase que le toca
  n.tablero = tableroDeTarea_(n, filas);
  const fs = fasesDe_(n.tablero);
  const faseOk = t.fase !== undefined && fs.some(f => mismo_(f.nombre, t.fase));
  if (faseOk) { n.fase = fs.find(f => mismo_(f.nombre, t.fase)).nombre; n.estado = estadoDeFase_(n.fase, fs); }
  else if (t.estado !== undefined) { n.estado = normEstado_(t.estado); n.fase = faseDeEstado_(n.estado, n.fase, fs); }
  else if ((!n.fase || !fs.some(f => mismo_(f.nombre, n.fase))) && fs.length) { n.fase = faseDeEstado_(n.estado, '', fs); n.estado = estadoDeFase_(n.fase, fs); }
  else if (n.fase) n.estado = estadoDeFase_(n.fase, fs);
  if (n.estado === 'hecha' && !n.completada) n.completada = ahoraStr_();
  if (n.estado !== 'hecha') n.completada = '';
  n.actualizada = t._actualizada || ahoraStr_();
  if (t._creada) n.creada = t._creada;
  if (t._completada && n.estado === 'hecha') n.completada = t._completada;
  // las subtareas heredan etiquetas de la madre si no traen
  if (n.padre && !n.etiquetas.length) {
    const madre = filas.find(f => String(f.id) === n.padre);
    if (madre) n.etiquetas = listaEtiq_(madre.etiquetas);
  }
  const eraLarga = prev && String(prev.notas).indexOf(MARCA_NL) === 0;
  escribirFila_(sh, prev ? prev._fila : null, n);
  if (eraLarga && t.notas !== undefined && String(n.notas).length <= NOTA_MAX) borrarNotaLarga_([n.id]);
  altaEtiquetas_(n.etiquetas);
  // subtareas nuevas que vengan en la misma tarea
  if (Array.isArray(t.subtareasNuevas)) {
    const fs0 = fasesDe_(n.tablero);
    t.subtareasNuevas.forEach((s, i) => {
      if (String(s || '').trim()) escribirFila_(sh, null, Object.assign({}, n, {
        id: nuevoId_(), padre: n.id, titulo: String(s).trim(), notas: '', enlace: '', prioridad: 0, estado: 'pendiente', fecha: '', prevista: '', inicio: '', depende: [], incidencias: '', produccion: '', orden: Date.now() + i,
        creada: ahoraStr_(), completada: '', origen: 'app', origen_id: '', fase: fs0.length ? fs0[0].nombre : '', responsables: [], lista: ''
      }));
    });
  }
  return n.id;
}

/* ---- Estados = fases del proyecto ---- */
// tablero (conjunto de estados) que le toca a una tarea: el de su proyecto, y si no, el primero
function tableroDeTarea_(t, filas) {
  let l = String(t.lista || '').trim();
  if (!l && t.padre) { const m = filas.find(f => String(f.id) === String(t.padre)); if (m) l = String(m.lista || '').trim(); }
  const todos = leer_('Listas');
  let nodo = l ? todos.find(x => String(x.id) === l) : null, k = 0, tb = '';
  while (nodo && k++ < 6) { tb = String(nodo.tablero || '').trim(); if (tb) break; nodo = todos.find(x => String(x.id) === String(nodo.padre)); }
  const existe = tb && leer_('Tableros').some(x => mismo_(x.nombre, tb));
  return existe ? leer_('Tableros').find(x => mismo_(x.nombre, tb)).nombre : tableroInicial_();
}
function fasesDe_(tablero) {
  return leer_('Fases').filter(f => mismo_(f.tablero || tableroInicial_(), tablero)).map(f => ({ nombre: String(f.nombre), orden: Number(f.orden) || 0, tipo: tipoFase_(f.tipo) })).sort((a, b) => a.orden - b.orden);
}
const TIPOS_FASE = ['pendiente', 'en_curso', 'en_espera', 'hecha'];
function tipoFase_(v) { v = String(v || '').trim().toLowerCase(); return TIPOS_FASE.indexOf(v) >= 0 ? v : ''; }
// la primera fase es «pendiente», la última «hecha»; Bloqueado/En espera → en_espera; el resto → en_curso
function estadoDeFase_(fase, fs) {
  const i = fs.findIndex(f => mismo_(f.nombre, fase));
  if (i >= 0 && fs[i].tipo) return fs[i].tipo;   // significado elegido en ⚙️ Estados
  if (i < 0 || !fs.length) return 'pendiente';
  if (i === 0) return 'pendiente';
  if (fs.length > 1 && i === fs.length - 1) return 'hecha';
  return /espera|bloquea/i.test(fase) ? 'en_espera' : 'en_curso';
}
function faseDeEstado_(estado, actual, fs) {
  if (!fs.length) return actual || '';
  if (actual && estadoDeFase_(actual, fs) === estado) return actual;
  if (estado === 'hecha') { const h = fs.find(f => estadoDeFase_(f.nombre, fs) === 'hecha'); return (h || fs[fs.length - 1]).nombre; }
  if (estado === 'pendiente') { const p = fs.find(f => estadoDeFase_(f.nombre, fs) === 'pendiente'); return (p || fs[0]).nombre; }
  if (actual && estadoDeFase_(actual, fs) === estado) return actual;
  const c = fs.find(f => estadoDeFase_(f.nombre, fs) === estado);
  return c ? c.nombre : (fs[1] || fs[0]).nombre;
}

/* Añadir varias de golpe (barra rápida, dictado o Claude) */
function anadirVarias(lista) {
  exigeYo_();
  const lock = tomaLock_(20000);
  try {
    // si la tarea ya existe (por ejemplo, se editó antes de terminar de guardarse) no se pisa
    const existen = {};
    leer_('Tareas').forEach(f => existen[String(f.id)] = true);
    (lista || []).forEach((t, i) => {
      if (t && String(t.titulo || '').trim() && !(t.id && existen[String(t.id)])) guardarTarea_(Object.assign({ orden: Date.now() + i }, t));
    });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ---------------- Estados, repeticiones ---------------- */
function cambiarEstado(id, estado) {
  const yo = exigeYo_();
  if (!yo.jefe) { const filas = leer_('Tareas'), f = filas.find(x => String(x.id) === String(id)); if (f) noGenSinJefe_(f, yo); }
  const lock = tomaLock_(20000);
  try {
    const aviso = cambiarEstado_(id, estado);
    return aviso ? Object.assign(datosLibre_(), { aviso: aviso }) : datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Cambia el estado de una tarea (sin bloqueo ni getData). Devuelve un aviso o '' */
function cambiarEstado_(id, estado) {
  {
    const sh = hoja_('Tareas');
    const filas = leer_('Tareas');
    const f = filas.find(x => String(x.id) === String(id));
    if (!f) throw new Error('No encuentro la tarea');
    const t = expandirNotas_([tareaLimpia_(f)])[0];
    estado = normEstado_(estado);
    const ahora = ahoraStr_();

    const fsx = fasesDe_(tableroDeTarea_(t, filas));
    t.estado = estado; t.fase = faseDeEstado_(estado, t.fase, fsx); t.tablero = tableroDeTarea_(t, filas); t.actualizada = ahora;
    t.completada = estado === 'hecha' ? ahora : '';
    escribirFila_(sh, f._fila, t);
    // completar una madre completa sus subtareas
    if (estado === 'hecha' && !t.padre) {
      filas.filter(x => String(x.padre) === t.id && normEstado_(x.estado) !== 'hecha').forEach(s => {
        const st = tareaLimpia_(s); st.estado = 'hecha'; st.fase = faseDeEstado_('hecha', st.fase, fsx); st.completada = ahora; st.actualizada = ahora;
        escribirFila_(sh, s._fila, st);
      });
    }
    // reabrir una subtarea reabre la madre
    if (estado !== 'hecha' && t.padre) {
      const m = filas.find(x => String(x.id) === t.padre);
      if (m && normEstado_(m.estado) === 'hecha') {
        const mt = tareaLimpia_(m); mt.estado = 'pendiente'; mt.fase = faseDeEstado_('pendiente', mt.fase, fsx); mt.completada = ''; mt.actualizada = ahora;
        escribirFila_(sh, m._fila, mt);
      }
    }
    return '';
  }
}

/* Cambios a varias tareas de golpe (selección múltiple).
 * cambios: { prioridad, fecha ('' = sin fecha), etiquetaMas, etiquetaMenos, estado } — solo los que vengan */
function cambiarVarias(ids, cambios) {
  const yoCV = exigeYo_();
  if (!yoCV.jefe && cambios && (cambios.responsables !== undefined || cambios.respMas || cambios.respMenos)) throw new Error('Solo el Admin o el Jefe Dpto. pueden asignar tareas');
  ids = [].concat(ids || []).map(String).filter(Boolean);
  cambios = cambios || {};
  const lock = tomaLock_(30000);
  try {
    let n = 0;
    ids.forEach(id => {
      const f = leer_('Tareas').find(x => String(x.id) === id);
      if (!f) return;
      if (cambios.estado !== undefined) {
        if (normEstado_(f.estado) !== normEstado_(cambios.estado)) cambiarEstado_(id, cambios.estado);
        n++; return;
      }
      const t = { id: id };
      if (cambios.prioridad !== undefined) t.prioridad = cambios.prioridad;
      if (cambios.lista !== undefined) t.lista = cambios.lista;
      if (cambios.fecha !== undefined) t.fecha = cambios.fecha;
      if (cambios.fase !== undefined) t.fase = cambios.fase;
      if (cambios.responsables !== undefined) t.responsables = cambios.responsables;
      if (cambios.respMas || cambios.respMenos) {
        let l = listaEmails_(f.responsables);
        const mas = String(cambios.respMas || '').toLowerCase().trim(), menos = String(cambios.respMenos || '').toLowerCase().trim();
        if (mas && l.indexOf(mas) < 0) l.push(mas);
        if (menos) l = l.filter(x => x !== menos);
        t.responsables = l;
      }
      if (cambios.etiquetaMas || cambios.etiquetaMenos) {
        let l = listaEtiq_(f.etiquetas);
        const mas = String(cambios.etiquetaMas || '').trim(), menos = String(cambios.etiquetaMenos || '').trim().toLowerCase();
        if (mas && !l.some(x => x.toLowerCase() === mas.toLowerCase())) l.push(mas);
        if (menos) l = l.filter(x => x.toLowerCase() !== menos);
        t.etiquetas = l;
      }
      guardarTarea_(t);
      n++;
    });
    return Object.assign(datosLibre_(), { aviso: '✔ ' + (n === 1 ? '1 tarea cambiada' : n + ' tareas cambiadas') });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Borra varias tareas de golpe (con sus subtareas, adjuntos y notas largas). Los tiempos ya apuntados se conservan en Registros */
function borrarVarias(ids) {
  ids = [].concat(ids || []).map(String).filter(Boolean);
  exigeBorrar_('Tareas', conHijas_(ids), 'las tareas');
  if (!ids.length) return datosLibre_();
  const lock = tomaLock_(30000);
  try {
    const set = {}; ids.forEach(i => set[i] = true);
    const sh = hoja_('Tareas');
    const filas = leer_('Tareas').filter(f => set[String(f.id)] || set[String(f.padre)]);
    filas.map(f => f._fila).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    borrarAdjuntosDe_(filas.map(f => String(f.id)));
    borrarNotaLarga_(filas.map(f => String(f.id)));
    borrarIncDe_(filas.map(f => String(f.id)));
    const n = filas.filter(f => set[String(f.id)]).length;
    return Object.assign(datosLibre_(), { aviso: '🗑 ' + (n === 1 ? 'Tarea borrada' : n + ' tareas borradas') });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Cambios rápidos desde la lista (prioridad, fecha, etiquetas…) */
function cambiarCampo(id, campo, valor) {
  return guardarTarea({ id: id, [campo]: valor });
}

function borrarTarea(id) {
  exigeBorrar_('Tareas', conHijas_([String(id)]), 'las tareas');
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Tareas');
    const filas = leer_('Tareas').filter(f => String(f.id) === String(id) || String(f.padre) === String(id));
    filas.map(f => f._fila).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    borrarAdjuntosDe_(filas.map(f => String(f.id)));
    borrarNotaLarga_(filas.map(f => String(f.id)));
    borrarIncDe_(filas.map(f => String(f.id)));
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function duplicarTarea(id) {
  exigeYo_();
  const lock = tomaLock_(20000);
  try {
    const filas = leer_('Tareas');
    const f = filas.find(x => String(x.id) === String(id));
    if (!f) throw new Error('No encuentro la tarea');
    const t = expandirNotas_([tareaLimpia_(f)])[0];
    const nuevo = guardarTarea_(Object.assign({}, t, { id: '', titulo: t.titulo + ' (copia)', estado: 'pendiente', incidencias: '', produccion: '', origen: 'app', origen_id: '' }));
    filas.filter(x => String(x.padre) === t.id).forEach(s => {
      const st = tareaLimpia_(s);
      guardarTarea_(Object.assign({}, st, { id: '', padre: nuevo, estado: 'pendiente', origen: 'app', origen_id: '' }));
    });
    // los adjuntos se comparten (mismo archivo de Drive, no se duplica)
    const shA = hoja_('Adjuntos');
    leer_('Adjuntos').filter(a => String(a.tarea_id) === t.id && !ambito_(a.ambito)).forEach(a => {   // las incidencias no se copian
      shA.appendRow([nuevoId_(), nuevo, a.tipo, a.nombre, a.url, '', a.mime, a.tamano, ahoraStr_(), ambito_(a.ambito)]);
    });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function borrarHechas() {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Tareas');
    const filas = leer_('Tareas');
    const madresAbiertas = {};
    filas.forEach(f => { if (!f.padre && normEstado_(f.estado) !== 'hecha') madresAbiertas[f.id] = true; });
    const fuera = filas.filter(f => normEstado_(f.estado) === 'hecha' && !(f.padre && madresAbiertas[f.padre]));
    fuera.map(f => f._fila).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    borrarAdjuntosDe_(fuera.map(f => String(f.id)));
    borrarNotaLarga_(fuera.map(f => String(f.id)));
    borrarIncDe_(fuera.map(f => String(f.id)));
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}


/* Un jefe puede tocar cualquier tarea; un diseñador, solo las suyas */
function permisoTarea_(id) {
  const yo = exigeYo_();
  if (yo.jefe) return yo;
  const filas = leer_('Tareas'), f = filas.find(x => String(x.id) === String(id));
  if (!f) throw new Error('No encuentro la tarea');
  noGenSinJefe_(f, yo);
  return yo;
}

/* Asigna a un nodo (normalmente un proyecto = carpeta) el conjunto de estados que usa; lo heredan sus secciones. Sus tareas pasan a los estados equivalentes */
function asignarTablero(listaId, tablero) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Listas'), f = leer_('Listas').find(x => String(x.id) === String(listaId));
    if (!f) throw new Error('No encuentro ese proyecto');
    tablero = String(tablero || '').trim();
    if (tablero && !leer_('Tableros').some(x => mismo_(x.nombre, tablero))) throw new Error('No existe ese conjunto de estados');
    const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    sh.getRange(f._fila, cab.indexOf('tablero') + 1).setValue(tablero);
    // tareas del proyecto: mismo nombre de estado si existe, si no el equivalente
    const ts = hoja_('Tareas'), filas = leer_('Tareas'), cabT = cabDe_(ts, 'Tareas'), cT = cabT.indexOf('tablero') + 1, cF = cabT.indexOf('fase') + 1, cE = cabT.indexOf('estado') + 1;
    const bajo = {}; bajo[String(listaId)] = 1;
    for (let i = 0, ch = true; ch && i < 6; i++) { ch = false; leer_('Listas').forEach(x => { if (!bajo[String(x.id)] && bajo[String(x.padre)]) { bajo[String(x.id)] = 1; ch = true; } }); }
    filas.forEach(t => {
      let l = String(t.lista || '').trim();
      if (!l && t.padre) { const m = filas.find(x => String(x.id) === String(t.padre)); if (m) l = String(m.lista || '').trim(); }
      if (!l || !bajo[l]) return;
      const tb = tableroDeTarea_(t, filas), fs = fasesDe_(tb), est = normEstado_(t.estado);
      const fase = fs.some(x => mismo_(x.nombre, t.fase)) ? fs.find(x => mismo_(x.nombre, t.fase)).nombre : faseDeEstado_(est, '', fs);
      ts.getRange(t._fila, cT).setValue(tb); ts.getRange(t._fila, cF).setValue(fase); ts.getRange(t._fila, cE).setValue(estadoDeFase_(fase, fs));
    });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ---------------- Cronómetro ---------------- */
function pad2_(n) { return ('0' + n).slice(-2); }
function ahoraReg_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function toMs_(str) {
  const s = String(str || '').trim(); if (!s) return 0;
  const f = s.length <= 16 ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd HH:mm:ss';
  return Utilities.parseDate(s.replace('T', ' '), TZ, f).getTime();
}
function msAStr_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function horaParadaDe_(dia) {   // dia 'yyyy-MM-dd' → ms de la hora de parada de ese día
  const hm = String(cfg_('HoraParadaAuto', HORA_PARADA)).match(/^(\d{1,2}):(\d{2})/);
  return toMs_(dia + ' ' + pad2_(hm ? +hm[1] : 19) + ':' + (hm ? hm[2] : '00') + ':00');
}
function colReg_(c) { return HOJAS.Registros.indexOf(c) + 1; }

/* Cierra un registro abierto en «finMs» (nunca antes de su inicio) */
function cerrarReg_(sh, r, finMs, origen) {
  const ini = toMs_(r.inicio);
  finMs = Math.max(ini, finMs);
  let min = Math.round((finMs - ini) / 60000);
  if (r.lote) {   // trabajo en lote (varias tareas a la vez): el tiempo se reparte a partes iguales entre las tareas del lote
    const hs = leer_('Registros').filter(x => String(x.lote || '') === String(r.lote)).sort((a, b) => a._fila - b._fila);
    const n = hs.length || 1, idx = Math.max(0, hs.findIndex(x => x._fila === r._fila));
    min = Math.floor(min / n) + (idx < min % n ? 1 : 0);
  }
  sh.getRange(r._fila, colReg_('fin'), 1, 1).setValue(msAStr_(finMs));
  sh.getRange(r._fila, colReg_('minutos'), 1, 1).setValue(min);
  if (origen) {
    sh.getRange(r._fila, colReg_('origen'), 1, 1).setValue(origen);
    if (origen === 'auto' || origen === 'baja') sh.getRange(r._fila, colReg_('revisar'), 1, 1).setValue('si');
  }
}
function cerrarAbiertos_(email, origen) {
  const sh = hoja_('Registros'), ahora = Date.now();
  let n = 0;
  leer_('Registros').forEach(r => { if (!String(r.fin || '') && (!email || String(r.email).toLowerCase() === String(email).toLowerCase())) { cerrarReg_(sh, r, ahora, origen); n++; } });
  return n;
}
/* Cronómetros olvidados de días anteriores (o de hoy pasada la hora de parada): se cierran a la hora de parada y quedan «para revisar» */
function cerrarVencidos_() {
  const ahora = Date.now(), hoy = hoyStr_();
  const decide = r => {
    if (String(r.fin || '')) return null;
    const ini = toMs_(r.inicio), dia = String(r.inicio).slice(0, 10), corte = horaParadaDe_(dia);
    if (ini < corte && ahora >= corte) return corte;
    if (ini >= corte && dia < hoy) return ini;            // se arrancó pasada la hora y se olvidó: 0 min, a revisar
    return null;
  };
  if (!leer_('Registros').some(r => decide(r) !== null)) return;      // lo normal: nada vencido (y sin tocar la hoja)
  const sh = hoja_('Registros');
  // si ya hay un bloqueo tomado en esta ejecución se escribe dentro de él; si no, se pide uno corto para no pisar filas de otro
  let l = null; if (!(LOCK_ && LOCK_.hasLock())) { l = LockService.getScriptLock(); if (!l.tryLock(5000)) return; }
  try { leerFresco_('Registros').forEach(r => { const fin = decide(r); if (fin !== null) cerrarReg_(sh, r, fin, 'auto'); }); }
  finally { if (l) { try { SpreadsheetApp.flush(); } catch (e) {} l.releaseLock(); } }
}
/* Disparador diario (instalar): cierra todo lo que siga corriendo */
function autoParar() {
  soloSistema_();
  const lock = tomaLock_(30000);
  try {
    const sh = hoja_('Registros'), ahora = Date.now();
    leer_('Registros').forEach(r => { if (!String(r.fin || '')) cerrarReg_(sh, r, Math.min(ahora, Math.max(toMs_(r.inicio), horaParadaDe_(hoyStr_()))), 'auto'); });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Cliente (espacio) › proyecto (carpeta) › [sección ›] tarea, para guardar en el registro */
function rutaTarea_(t, filas) {
  const listas = leer_('Listas');
  let l = String(t.lista || '').trim(), titulo = String(t.titulo);
  if (t.padre) { const m = filas.find(x => String(x.id) === String(t.padre)); if (m) { if (!l) l = String(m.lista || '').trim(); titulo = String(m.titulo) + ' › ' + titulo; } }
  if (esGen_(t)) return { cliente: '', proyecto: PROY_GEN, seccion: '', tarea: titulo };
  const nodo = id => listas.find(x => String(x.id) === String(id));
  const cadena = []; let n = nodo(l), k = 0;
  while (n && k++ < 6) { cadena.unshift(n); n = nodo(n.padre); }
  if (!cadena.length) return { cliente: '', proyecto: '(sin asignar)', seccion: '', tarea: titulo };
  // Proyecto (1.er nivel) › Sección › Mueble: cliente queda vacío; sección = lo que hay debajo del proyecto (Sección › Mueble)
  return { cliente: '', proyecto: String(cadena[0].nombre), seccion: cadena.slice(1).map(x => String(x.nombre)).join(' › '), tarea: titulo };
}

/* ▶ Empieza a contar en una tarea. Si ya había otra corriendo, se para (y se queda apuntada) */
// con tiempo apuntado, una tarea que estaba en el primer estado (pendiente) pasa a en curso; la madre también.
// Solo ocurre al apuntar tiempo: si después se cambia a mano, se respeta.
function subirAEnCurso_(f, filas) {
  if (esGen_(f)) return;   // las tareas generales se quedan siempre igual
  const subir = x => {
      const t = tareaLimpia_(x), fs = fasesDe_(tableroDeTarea_(t, filas));
      if (fs.length > 1 && estadoDeFase_(t.fase || fs[0].nombre, fs) === 'pendiente') { t.fase = fs[1].nombre; t.estado = estadoDeFase_(t.fase, fs); t.tablero = tableroDeTarea_(t, filas); t.actualizada = ahoraStr_(); escribirFila_(hoja_('Tareas'), x._fila, t); }
    };
  subir(f);
  if (f.padre) { const m = filas.find(x => String(x.id) === String(f.padre)); if (m) subir(m); }
}
function iniciar(tareaId) {
  const yo = exigeYo_();
  const lock = tomaLock_(20000);
  try {
    const filas = leer_('Tareas');
    const f = filas.find(x => String(x.id) === String(tareaId));
    if (!f) throw new Error('No encuentro esa tarea');
    if (!yo.jefe && !esMia_(f, filas, yo)) throw new Error('Esa tarea no está asignada a ti');
    if (filas.some(x => String(x.padre) === String(tareaId))) throw new Error('Esta tarea tiene subtareas: el cronómetro se pone en una subtarea');
    if (normEstado_(f.estado) === 'hecha') throw new Error('Esta tarea ya está terminada: cámbiale el estado antes de contar tiempo');
    cerrarVencidos_();
    const sh = hoja_('Registros'), ahora = Date.now();
    const abiertos = leer_('Registros').filter(r => !String(r.fin || '') && String(r.email).toLowerCase() === yo.email);
    if (abiertos.some(r => String(r.tarea_id) === String(tareaId))) return Object.assign(datosLibre_(), { aviso: '⏱ Ya estabas contando en esta tarea' });
    if (!multiCrono_(yo)) abiertos.forEach(r => cerrarReg_(sh, r, ahora, ''));      // de uno en uno: al empezar otra, se cierra la anterior
    const ruta = rutaTarea_(tareaLimpia_(f), filas);
    sh.getRange(sh.getLastRow() + 1, 1, 1, HOJAS.Registros.length).setNumberFormat('@').setValues([[
      'r' + nuevoId_().slice(1), yo.email, yo.nombre, String(tareaId), ruta.cliente, ruta.proyecto, ruta.tarea, msAStr_(ahora), '', '', 'cronometro', '', '', ruta.seccion, '']]);
    // si estaba en el primer estado, pasa al segundo (empezar a trabajar = en curso); la madre también
    subirAEnCurso_(f, filas);
    return Object.assign(datosLibre_(), { aviso: '▶ Contando: ' + ruta.tarea });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* nº de tareas de cada lote (para repartir el tiempo de los que siguen en marcha) */
function cuentaLotes_() {
  const c = {};
  leer_('Registros').forEach(r => { const l = String(r.lote || ''); if (l) c[l] = (c[l] || 0) + 1; });
  return c;
}
/* ▶ Empieza un solo cronómetro para varias tareas a la vez (p. ej. cortar a la vez el mismo color de varios muebles).
 * Al parar, el tiempo se reparte a partes iguales entre las tareas; después se puede corregir cada registro a mano. */
function iniciarLote(ids) {
  const yo = exigeYo_();
  ids = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String)));
  if (ids.length === 1) return iniciar(ids[0]);
  if (ids.length < 2) throw new Error('Elige al menos dos tareas');
  const lock = tomaLock_(20000);
  try {
    const filas = leer_('Tareas');
    const fs = ids.map(id => {
      const f = filas.find(x => String(x.id) === id);
      if (!f) throw new Error('No encuentro una de las tareas');
      if (!yo.jefe && !esMia_(f, filas, yo)) throw new Error('«' + f.titulo + '» no es tuya');
      if (filas.some(x => String(x.padre) === id)) throw new Error('«' + f.titulo + '» tiene subtareas: el cronómetro se pone en una subtarea');
      if (normEstado_(f.estado) === 'hecha') throw new Error('«' + f.titulo + '» ya está terminada');
      return f;
    });
    cerrarVencidos_();
    const sh = hoja_('Registros'), ahora = Date.now();
    const abiertos = leer_('Registros').filter(r => !String(r.fin || '') && String(r.email).toLowerCase() === yo.email);
    const yaEn = abiertos.find(r => ids.indexOf(String(r.tarea_id)) >= 0);
    if (yaEn) throw new Error('«' + yaEn.tarea + '» ya está en marcha: páralo antes de juntarlo con otras');
    if (!multiCrono_(yo)) abiertos.forEach(r => cerrarReg_(sh, r, ahora, ''));
    const lote = 'l' + nuevoId_().slice(1), ini = msAStr_(ahora), base = nuevoId_().slice(1);
    const rows = fs.map((f, k) => { const ruta = rutaTarea_(tareaLimpia_(f), filas); return ['r' + base + k.toString(36), yo.email, yo.nombre, String(f.id), ruta.cliente, ruta.proyecto, ruta.tarea, ini, '', '', 'cronometro', '', '', ruta.seccion, lote]; });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, HOJAS.Registros.length).setNumberFormat('@').setValues(rows);
    fs.forEach(f => subirAEnCurso_(f, filas));
    return Object.assign(datosLibre_(), { aviso: '▶ Contando juntas: ' + fs.length + ' tareas (el tiempo se reparte a partes iguales)' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* ⏹ Para el cronómetro de quien llama */
function parar(tareaId) {
  const yo = exigeYo_();
  const lock = tomaLock_(20000);
  try {
    let n = 0;
    if (tareaId) {      // solo el cronómetro de esa tarea (con varios a la vez)
      const sh = hoja_('Registros'), ahora = Date.now();
      const abiertos = leer_('Registros').filter(r => !String(r.fin || '') && String(r.email).toLowerCase() === yo.email);
      const lotes = {}; abiertos.forEach(r => { if (String(r.tarea_id) === String(tareaId) && r.lote) lotes[String(r.lote)] = true; });
      abiertos.forEach(r => { if (String(r.tarea_id) === String(tareaId) || (r.lote && lotes[String(r.lote)])) { cerrarReg_(sh, r, ahora, ''); n++; } });   // si es de un lote, se para todo el lote
    } else n = cerrarAbiertos_(yo.email, '');
    return Object.assign(datosLibre_(), { aviso: n ? '⏹ Parado' : 'No había nada en marcha' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ---------------- Informes ---------------- */
/* f = { desde, hasta, email, q } (fechas aaaa-mm-dd). Un diseñador solo ve lo suyo. */
function informe(f) {
  const yo = exigeYo_();
  f = f || {};
  CACHE_ON_ = true;
  versiones_(['Registros', 'Personas', 'Tareas', 'Listas'], true);
  cerrarVencidos_();
  const desde = f.desde || '0000-00-00', hasta = f.hasta || '9999-99-99', ahora = Date.now();
  const nLote = cuentaLotes_();
  const q = String(f.q || '').toLowerCase().trim();
  const filas = [];
  leer_('Registros').forEach(r => {
    const email = String(r.email).toLowerCase();
    if (f.email && email !== String(f.email).toLowerCase()) return;
    const dia = String(r.inicio).slice(0, 10);
    if (dia < desde || dia > hasta) return;
    if (q && (String(r.cliente) + ' ' + r.proyecto + ' ' + (r.seccion || '') + ' ' + r.tarea + ' ' + r.persona + ' ' + r.nota).toLowerCase().indexOf(q) < 0) return;
    const abierto = !String(r.fin || '');
    filas.push({ id: String(r.id), email: email, persona: String(r.persona), tarea_id: String(r.tarea_id), cliente: String(r.cliente), proyecto: String(r.proyecto), seccion: String(r.seccion || ''), tarea: String(r.tarea),
      inicio: String(r.inicio), fin: String(r.fin || ''), minutos: abierto ? Math.round((ahora - toMs_(r.inicio)) / 60000 / (r.lote ? (nLote[String(r.lote)] || 1) : 1)) : Number(r.minutos) || 0,
      origen: String(r.origen || ''), revisar: /^(si|sí|1|true)$/i.test(String(r.revisar || '')), nota: String(r.nota || ''), abierto: abierto, lote: String(r.lote || ''), loteN: r.lote ? (nLote[String(r.lote)] || 1) : 1 });
  });
  filas.sort((a, b) => b.inicio.localeCompare(a.inicio));
  guardaCache_();
  if (hayCambios_()) bumpCache_();
  return { filas: filas.slice(0, 3000), total: filas.length, hoy: hoyStr_() };
}
/* 📊 Gantt y 📅 Calendario: cambia las fechas de varias tareas a la vez (al arrastrar una barra o un proyecto entero).
 * lista = [{ id, inicio?, prevista?, fecha?, depende? }] (solo se tocan los campos que vengan) · nodos = [{ id, inicio?, entrega? }] plazo de proyectos */
function moverFechas(lista, nodos) {
  exigeYo_();
  lista = [].concat(lista || []).filter(x => x && x.id);
  nodos = [].concat(nodos || []).filter(x => x && x.id);
  const lock = tomaLock_(30000);
  try {
    if (nodos.length) {
      const sh = hoja_('Listas'), filas = leer_('Listas'), cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      nodos.forEach(x => {
        const f = filas.find(y => String(y.id) === String(x.id)); if (!f) return;
        ['inicio', 'entrega', 'inst_ini', 'inst_fin'].forEach(k => { if (x[k] !== undefined && cab.indexOf(k) >= 0) { const c = sh.getRange(f._fila, cab.indexOf(k) + 1); c.setNumberFormat('@'); c.setValue(normFecha_(x[k])); } });
      });
    }
    lista.forEach(x => {
      const t = { id: String(x.id) };
      ['inicio', 'prevista', 'fecha', 'depende'].forEach(k => { if (x[k] !== undefined) t[k] = x[k]; });
      guardarTarea_(t);
    });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* 🧭 Panel de Dirección (solo jefes): quién trabaja ahora y horas por persona (hoy, semana y mes, con su periodo anterior para comparar) */
function panelDireccion(f) {
  f = f || {};
  exigeYo_();
  CACHE_ON_ = true;
  versiones_(['Registros', 'Personas'], true);
  cerrarVencidos_();
  const hoy = hoyStr_(), ahora = Date.now(), nLote = cuentaLotes_();
  const dia = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dow = (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7;            // 0 = lunes
  const lunes = dia(hoy, -dow), lunesAnt = dia(lunes, -7), hoyAnt = dia(hoy, -7);
  const mes1 = hoy.slice(0, 8) + '01';
  const dm = new Date(mes1 + 'T12:00:00Z'); dm.setUTCMonth(dm.getUTCMonth() - 1);
  const mesAnt1 = dm.toISOString().slice(0, 10), mesAntHasta = mesAnt1.slice(0, 8) + hoy.slice(8);   // mismo trozo de mes, para comparar igual con igual
  const horaYa = Utilities.formatDate(new Date(), TZ, 'HH:mm:ss');
  // periodo elegido (como en Informes) y el anterior de la misma duración, para comparar
  const pDesde = String(f.desde || ''), pHasta = String(f.hasta || '') || hoy;
  const nDias = d => Math.round((new Date(d + 'T12:00:00Z') - new Date(pDesde + 'T12:00:00Z')) / 864e5);
  const largo = pDesde ? nDias(pHasta) + 1 : 0;
  // con qué se compara: los mismos días de la semana o del mes anterior (como lo comparas tú), o el tramo anterior igual de largo
  const mesAntDe = (f, n) => { const d = new Date(f.slice(0, 8) + '01T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };
  const ultDia = f => { const d = new Date(f.slice(0, 8) + '01T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  let aDesde = '', aHasta = '';
  if (pDesde) {
    const tipo = String(f.r || '');
    if (tipo === 'hoy' || tipo === 'semana') { aDesde = dia(pDesde, -7); aHasta = dia(pHasta, -7); }
    else if (tipo === 'mes') { aDesde = mesAntDe(pDesde, 1); const u = ultDia(aDesde); aHasta = aDesde.slice(0, 8) + pHasta.slice(8); if (aHasta > u) aHasta = u; }
    else if (tipo === 'mesant') { aDesde = mesAntDe(pDesde, 1); aHasta = ultDia(aDesde); }
    else { aDesde = dia(pDesde, -largo); aHasta = dia(pDesde, -1); }
  }
  let perMin = 0, perAntMin = 0, primerDia = '';
  const per = {}, abiertos = [], ultimo = {};
  let hoyMin = 0, hoyAntMin = 0, revisar = 0;
  const P = e => per[e] || (per[e] = { hoy: 0, sem: 0, semAnt: 0, mes: 0, mesAnt: 0, semP: {}, mesP: {}, per: 0, perAnt: 0, perP: {} });
  leer_('Registros').forEach(r => {
    const email = String(r.email).toLowerCase().trim(); if (!email) return;
    const ini = String(r.inicio || ''), d = ini.slice(0, 10); if (!d) return;
    if (!primerDia || d < primerDia) primerDia = d;
    const enPer = (!pDesde || d >= pDesde) && d <= pHasta, enAnt = pDesde && d >= aDesde && d <= aHasta;
    if (!enPer && !enAnt && d < mesAnt1 && d < lunesAnt) return;
    const abierto = !String(r.fin || '');
    const min = abierto ? Math.max(0, (ahora - toMs_(ini)) / 60000) / (r.lote ? (nLote[String(r.lote)] || 1) : 1) : Number(r.minutos) || 0;
    const pj = String(r.cliente || r.proyecto || 'Sin proyecto');
    const o = P(email);
    if (d === hoy) { o.hoy += min; hoyMin += min; }
    if (d === hoyAnt && ini.slice(11) <= horaYa) hoyAntMin += min;
    if (d >= lunes && d <= hoy) { o.sem += min; o.semP[pj] = (o.semP[pj] || 0) + min; }
    if (d >= lunesAnt && d <= hoyAnt) o.semAnt += min;
    if (d >= mes1 && d <= hoy) { o.mes += min; o.mesP[pj] = (o.mesP[pj] || 0) + min; }
    if (d >= mesAnt1 && d <= mesAntHasta) o.mesAnt += min;
    if (enPer) { o.per += min; o.perP[pj] = (o.perP[pj] || 0) + min; perMin += min; }
    if (enAnt) { o.perAnt += min; perAntMin += min; }
    if (/^(si|sí|1|true)$/i.test(String(r.revisar || ''))) revisar++;
    if (abierto) abiertos.push({ email: email, persona: String(r.persona || ''), tarea_id: String(r.tarea_id), cliente: String(r.cliente || ''), proyecto: String(r.proyecto || ''), seccion: String(r.seccion || ''), tarea: String(r.tarea || ''), inicioMs: toMs_(ini), loteN: r.lote ? (nLote[String(r.lote)] || 1) : 1 });
    else if (d === hoy) { const f = String(r.fin).slice(11, 16); if (!ultimo[email] || f > ultimo[email]) ultimo[email] = f; }
  });
  const red = x => Math.round(x);
  Object.keys(per).forEach(e => { const o = per[e]; ['hoy', 'sem', 'semAnt', 'mes', 'mesAnt', 'per', 'perAnt'].forEach(k => o[k] = red(o[k])); ['semP', 'mesP', 'perP'].forEach(k => Object.keys(o[k]).forEach(j => o[k][j] = red(o[k][j]))); });
  const personas = leer_('Personas').map(p => ({ email: String(p.email).toLowerCase().trim(), nombre: String(p.nombre || p.email), rol: String(p.rol || ''), activo: !/^(no|n|0|false|baja)$/i.test(String(p.activo || 'si').trim()) }))
    .filter(p => p.email && p.activo);
  guardaCache_();
  if (hayCambios_()) bumpCache_();
  return { ultDia: ultDiaReg_(), hoy: hoy, ahoraMs: ahora, lunes: lunes, mes1: mes1, personas: personas, abiertos: abiertos, ultimo: ultimo, per: per, hoyMin: red(hoyMin), hoyAntMin: red(hoyAntMin), revisar: revisar,
    periodo: { desde: pDesde || primerDia, hasta: pHasta, todo: !pDesde, min: red(perMin), antMin: red(perAntMin), antDesde: aDesde, antHasta: aHasta } };
}
/* Historial de tiempos de una tarea (y de sus subtareas). El jefe ve los de todos; un diseñador, solo los suyos y en sus tareas */
function registrosTarea(id) {
  const yo = exigeYo_();
  const filasT = leer_('Tareas'), ids = {};
  ids[String(id)] = true;
  filasT.forEach(f => { if (String(f.padre) === String(id)) ids[String(f.id)] = true; });
  const ahora = Date.now(), filas = [], nLote = cuentaLotes_();
  leer_('Registros').forEach(r => {
    if (!ids[String(r.tarea_id)]) return;
    const email = String(r.email).toLowerCase();
    const abierto = !String(r.fin || '');
    filas.push({ id: String(r.id), email: email, persona: String(r.persona), tarea_id: String(r.tarea_id), cliente: String(r.cliente), proyecto: String(r.proyecto), seccion: String(r.seccion || ''), tarea: String(r.tarea),
      inicio: String(r.inicio), fin: String(r.fin || ''), minutos: abierto ? Math.round((ahora - toMs_(r.inicio)) / 60000 / (r.lote ? (nLote[String(r.lote)] || 1) : 1)) : Number(r.minutos) || 0,
      origen: String(r.origen || ''), revisar: /^(si|sí|1|true)$/i.test(String(r.revisar || '')), nota: String(r.nota || ''), abierto: abierto, lote: String(r.lote || ''), loteN: r.lote ? (nLote[String(r.lote)] || 1) : 1 });
  });
  filas.sort((a, b) => b.inicio.localeCompare(a.inicio));
  return { filas: filas.slice(0, 500), total: filas.length };
}
function formReg_(s) {
  s = String(s || '').trim().replace('T', ' ');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) throw new Error('Fecha u hora no válida (aaaa-mm-dd hh:mm)');
  return s.length === 16 ? s + ':00' : s;
}
/* Corregir un registro (solo Admin/Jefe Dpto.): o = { id, inicio, fin, nota } */
function corregirRegistro(o) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Registros'), r = leer_('Registros').find(x => String(x.id) === String(o.id));
    if (!r) throw new Error('No encuentro ese registro');
    const ini = formReg_(o.inicio), fin = formReg_(o.fin);
    if (toMs_(fin) < toMs_(ini)) throw new Error('El fin es anterior al inicio');
    sh.getRange(r._fila, colReg_('inicio'), 1, 1).setValue(ini);
    sh.getRange(r._fila, colReg_('fin'), 1, 1).setValue(fin);
    // en un lote, los minutos son la parte de esta tarea (se pueden ajustar a mano); si no se indican, es todo el tramo
    const minC = (o.minutos !== undefined && o.minutos !== null && String(o.minutos) !== '' && !isNaN(+o.minutos)) ? Math.max(0, Math.round(+o.minutos)) : Math.round((toMs_(fin) - toMs_(ini)) / 60000);
    sh.getRange(r._fila, colReg_('minutos'), 1, 1).setValue(minC);
    sh.getRange(r._fila, colReg_('revisar'), 1, 1).setValue('');
    sh.getRange(r._fila, colReg_('origen'), 1, 1).setValue('corregido');
    if (o.nota !== undefined) sh.getRange(r._fila, colReg_('nota'), 1, 1).setValue(String(o.nota || ''));
    return true;
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function borrarRegistro(id) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const r = leer_('Registros').find(x => String(x.id) === String(id));
    if (r) hoja_('Registros').deleteRow(r._fila);
    return true;
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Añadir horas a mano: o = { email, tarea_id, inicio, fin, nota }
 * El Admin/Jefe Dpto. puede hacerlo para cualquier persona; un diseñador, solo para sí mismo y sobre sus propias tareas. */
function registroManual(o) {
  const yo = exigeYo_();
  const lock = tomaLock_(20000);
  try {
    const filas = leer_('Tareas'), f = filas.find(x => String(x.id) === String(o.tarea_id));
    if (!f) throw new Error('Elige una tarea');
    let email = String(o.email || '');
    if (!yo.jefe) {
      if (!esMia_(f, filas, yo)) throw new Error('Esa tarea no está asignada a ti');
      email = yo.email;
    }
    const p = leer_('Personas').find(x => String(x.email).toLowerCase().trim() === email.toLowerCase().trim());
    if (!p) throw new Error('Elige una persona');
    const ini = formReg_(o.inicio), fin = formReg_(o.fin);
    if (toMs_(fin) < toMs_(ini)) throw new Error('El fin es anterior al inicio');
    if (!yo.jefe && toMs_(fin) > Date.now() + 10 * 60000) throw new Error('No puedes apuntar horas que aún no has trabajado');
    const ruta = rutaTarea_(tareaLimpia_(f), filas), sh = hoja_('Registros');
    sh.getRange(sh.getLastRow() + 1, 1, 1, HOJAS.Registros.length).setNumberFormat('@').setValues([[
      'r' + nuevoId_().slice(1), String(p.email).toLowerCase().trim(), String(p.nombre), String(o.tarea_id), ruta.cliente, ruta.proyecto, ruta.tarea, ini, fin,
      Math.round((toMs_(fin) - toMs_(ini)) / 60000), 'manual', '', String(o.nota || ''), ruta.seccion, '']]);
    if (normEstado_(f.estado) !== 'hecha') subirAEnCurso_(f, filas);
    return true;
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ---------------- Incidencias ----------------
 * Cada tarea puede tener varias. Los operarios crean incidencias y añaden texto, fotos y documentos en sus tareas;
 * solo el Admin / Jefe Dpto. las resuelve, reabre o borra. Resolver no borra nada: queda como historial. */
function incLimpia_(i) {
  return { id: normTexto_(i.id).trim(), tarea_id: normTexto_(i.tarea_id).trim(), texto: normTexto_(i.texto), estado: String(i.estado || '') === 'resuelta' ? 'resuelta' : 'abierta',
    creada: normTexto_(i.creada), creada_por: normTexto_(i.creada_por), resuelta: normTexto_(i.resuelta), resuelta_por: normTexto_(i.resuelta_por), solucion: normTexto_(i.solucion), actualizada: normTexto_(i.actualizada) };
}
function sello_(yo) { return '[' + Utilities.formatDate(new Date(), TZ, 'dd/MM HH:mm') + ' ' + String(yo.nombre || yo.email || '').split(' ')[0] + ']'; }
function filaInc_(o) { return HOJAS.Incidencias.map(c => o[c] === undefined || o[c] === null ? '' : String(o[c])); }
function escribeInc_(o, fila) {
  const sh = hoja_('Incidencias'), v = [filaInc_(o)];
  if (fila) sh.getRange(fila, 1, 1, v[0].length).setNumberFormat('@').setValues(v);
  else sh.getRange(sh.getLastRow() + 1, 1, 1, v[0].length).setNumberFormat('@').setValues(v);
}
function incPorId_(id) { const f = leer_('Incidencias').find(x => String(x.id) === String(id)); if (!f) throw new Error('No encuentro esa incidencia'); return f; }
/* El texto antiguo de la columna «incidencias» de cada tarea pasa a ser una incidencia abierta (con las fotos que ya tuviera) */
function migrarIncidencias_() {
  if (!leer_('Tareas').some(f => String(f.incidencias || '').trim())) return;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(10000)) return;
  try {
    const ts = hoja_('Tareas'), cI = cabDe_(ts, 'Tareas').indexOf('incidencias') + 1;
    if (!cI) return;
    const shA = hoja_('Adjuntos'), cAm = cabDe_(shA, 'Adjuntos').indexOf('ambito') + 1, adj = leerFresco_('Adjuntos');
    leerFresco_('Tareas').forEach(f => {
      const txt = String(f.incidencias || '').trim(); if (!txt) return;
      const id = 'i' + nuevoId_().slice(1);
      escribeInc_({ id: id, tarea_id: String(f.id), texto: txt, estado: 'abierta', creada: normTexto_(f.actualizada) || ahoraStr_(), creada_por: '', actualizada: ahoraStr_() });
      if (cAm) adj.filter(a => String(a.tarea_id) === String(f.id) && String(a.ambito || '') === 'incidencia').forEach(a => shA.getRange(a._fila, cAm).setValue('inc:' + id));
      ts.getRange(f._fila, cI).setValue('');
    });
    leerFresco_('Tareas'); leerFresco_('Incidencias');
  } finally { lock.releaseLock(); }
}
function crearIncidencia(tareaId, texto) {
  const yo = permisoTarea_(tareaId);
  texto = String(texto || '').trim();
  if (!texto) throw new Error('Describe qué ha pasado');
  const lock = tomaLock_(20000);
  try {
    if (!leer_('Tareas').some(x => String(x.id) === String(tareaId))) throw new Error('No encuentro la tarea');
    escribeInc_({ id: 'i' + nuevoId_().slice(1), tarea_id: String(tareaId), texto: sello_(yo) + ' ' + texto.slice(0, 40000), estado: 'abierta', creada: ahoraStr_(), creada_por: yo.nombre, actualizada: ahoraStr_() });
    return Object.assign(datosLibre_(), { aviso: '⚠️ Incidencia apuntada' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Añadir texto a una incidencia abierta (queda con fecha y nombre); el jefe también a las resueltas */
function anadirAIncidencia(id, texto) {
  texto = String(texto || '').trim(); if (!texto) throw new Error('Escribe lo que quieres añadir');
  const f0 = incPorId_(id), yo = permisoTarea_(f0.tarea_id);
  if (!yo.jefe && String(f0.estado) === 'resuelta') throw new Error('Esta incidencia ya está resuelta');
  const lock = tomaLock_(20000);
  try {
    const f = incPorId_(id), o = incLimpia_(f);
    o.texto = (o.texto.replace(/\s+$/, '') + '\n' + sello_(yo) + ' ' + texto).slice(0, 45000); o.actualizada = ahoraStr_();
    escribeInc_(o, f._fila);
    return Object.assign(datosLibre_(), { aviso: '＋ Añadido a la incidencia' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function resolverIncidencia(id, solucion) {
  const yo = exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const f = incPorId_(id), o = incLimpia_(f);
    o.estado = 'resuelta'; o.resuelta = ahoraStr_(); o.resuelta_por = yo.nombre; o.solucion = String(solucion || '').trim().slice(0, 20000); o.actualizada = ahoraStr_();
    escribeInc_(o, f._fila);
    return Object.assign(datosLibre_(), { aviso: '✅ Incidencia resuelta (queda en el historial)' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function reabrirIncidencia(id) {
  const yo = exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const f = incPorId_(id), o = incLimpia_(f);
    o.texto = o.texto.replace(/\s+$/, '') + '\n' + sello_(yo) + ' ↩ Reabierta' + (o.solucion ? ' (se había resuelto el ' + o.resuelta.slice(8, 10) + '/' + o.resuelta.slice(5, 7) + ' por ' + o.resuelta_por + ': ' + o.solucion + ')' : '');
    o.estado = 'abierta'; o.resuelta = ''; o.resuelta_por = ''; o.solucion = ''; o.actualizada = ahoraStr_();
    escribeInc_(o, f._fila);
    return Object.assign(datosLibre_(), { aviso: '↩ Incidencia reabierta' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Borrar del todo (para las apuntadas por error): también sus fotos y documentos */
function borrarIncidencia(id) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const f = leer_('Incidencias').find(x => String(x.id) === String(id));
    if (f) hoja_('Incidencias').deleteRow(f._fila);
    borrarAdjAmbito_('inc:' + id);
    return Object.assign(datosLibre_(), { aviso: '🗑 Incidencia borrada' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function borrarAdjAmbito_(ambito) {
  const sh = hoja_('Adjuntos'), lista = leer_('Adjuntos').filter(a => String(a.ambito || '') === ambito);
  lista.forEach(a => { if (a.file_id) { try { DriveApp.getFileById(String(a.file_id)).setTrashed(true); } catch (e) {} } });
  lista.map(a => a._fila).sort((x, y) => y - x).forEach(r => sh.deleteRow(r));
}
/* Al borrar tareas para siempre, sus incidencias se van con ellas */
function borrarIncDe_(ids) {
  if (!ids.length) return;
  const set = {}; ids.forEach(i => set[String(i)] = true);
  const sh = hoja_('Incidencias');
  leer_('Incidencias').filter(i => set[String(i.tarea_id)]).map(i => i._fila).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
}

/* ---------------- Adjuntos ---------------- */
const MAX_MB = 25;

/* Carpeta "Diseño – adjuntos" junto a la hoja (en Mis Apps) */
function carpetaAdjuntos_() {
  const ss = SpreadsheetApp.getActive();
  const cfg = leer_('Config').find(c => c.clave === 'carpeta_adjuntos');
  if (cfg && cfg.valor) { try { const f = DriveApp.getFolderById(String(cfg.valor)); if (!f.isTrashed()) return f; } catch (e) {} }
  const padres = DriveApp.getFileById(ss.getId()).getParents();
  const madre = padres.hasNext() ? padres.next() : DriveApp.getRootFolder();
  const ex = madre.getFoldersByName('Diseño – adjuntos');
  const carpeta = ex.hasNext() ? ex.next() : madre.createFolder('Diseño – adjuntos');
  const sh = hoja_('Config');
  if (cfg) sh.getRange(cfg._fila, 2).setValue(carpeta.getId());
  else sh.appendRow(['carpeta_adjuntos', carpeta.getId()]);
  return carpeta;
}

function ambito_(v) { v = String(v || ''); return /^inc:[A-Za-z0-9_-]{1,40}$/.test(v) ? v : ''; }
/* ambito: '' = adjuntos normales de la tarea · 'inc:<id>' = fotos y documentos de esa incidencia (golpes, acabados…) */
function compruebaAmbito_(tareaId, ambito) {
  if (!ambito) return;
  const i = leer_('Incidencias').find(x => 'inc:' + String(x.id) === ambito);
  if (!i || String(i.tarea_id) !== String(tareaId)) throw new Error('Esa incidencia no es de esta tarea');
}
function subirAdjunto(tareaId, nombre, mime, base64, ambito) {
  permisoTarea_(tareaId);
  ambito = ambito_(ambito); compruebaAmbito_(tareaId, ambito);
  if (!tareaId) throw new Error('Guarda antes la tarea');
  const bytes = Utilities.base64Decode(base64);
  if (bytes.length > MAX_MB * 1024 * 1024) throw new Error('El archivo pasa de ' + MAX_MB + ' MB');
  const carpeta = carpetaAdjuntos_();
  const tarea = leer_('Tareas').find(f => String(f.id) === String(tareaId));
  const pref = (ambito ? 'INCIDENCIA – ' : '') + (tarea ? String(tarea.titulo).slice(0, 40).replace(/[\\/:*?"<>|]/g, ' ').trim() + ' – ' : '');
  const archivo = carpeta.createFile(Utilities.newBlob(bytes, mime || 'application/octet-stream', pref + nombre));
  const lock = tomaLock_(20000);
  try {
    hoja_('Adjuntos').appendRow([nuevoId_(), tareaId, 'archivo', nombre, archivo.getUrl(), archivo.getId(), mime || '', bytes.length, ahoraStr_(), ambito]);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function anadirEnlace(tareaId, url, nombre, ambito) {
  permisoTarea_(tareaId);
  ambito = ambito_(ambito); compruebaAmbito_(tareaId, ambito);
  url = String(url || '').trim();
  if (!url) throw new Error('Pega un enlace');
  if (!/^[a-z]+:\/\//i.test(url)) url = 'https://' + url;
  const lock = tomaLock_(20000);
  try {
    hoja_('Adjuntos').appendRow([nuevoId_(), tareaId, 'enlace', String(nombre || '').trim() || nombreEnlace_(url), url, '', '', 0, ahoraStr_(), ambito]);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function nombreEnlace_(url) {
  if (/mail\.google\./.test(url)) return 'Correo de Gmail';
  if (/drive\.google\.|docs\.google\./.test(url)) return 'Archivo de Drive';
  const m = url.match(/^[a-z]+:\/\/(?:www\.)?([^\/?#]+)/i);
  return m ? m[1] : url;
}

function borrarAdjunto(id) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Adjuntos');
    const a = leer_('Adjuntos').find(x => String(x.id) === String(id));
    if (a) {
      if (a.file_id) { try { DriveApp.getFileById(String(a.file_id)).setTrashed(true); } catch (e) {} }
      sh.deleteRow(a._fila);
    }
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Al borrar tareas, sus archivos van a la papelera de Drive (30 días para recuperarlos) */
function borrarAdjuntosDe_(ids) {
  if (!ids.length) return;
  const set = {}; ids.forEach(i => set[i] = true);
  const sh = hoja_('Adjuntos');
  const lista = leer_('Adjuntos').filter(a => set[String(a.tarea_id)]);
  lista.forEach(a => { if (a.file_id) { try { DriveApp.getFileById(String(a.file_id)).setTrashed(true); } catch (e) {} } });
  lista.map(a => a._fila).sort((x, y) => y - x).forEach(r => sh.deleteRow(r));
}


/* ---------------- Árbol de listas (Proyecto › Sección › Mueble) ---------------- */
function listas_() {
  return leer_('Listas').map(l => ({
    id: normTexto_(l.id).trim(), nombre: normTexto_(l.nombre).trim(), tipo: ['espacio', 'carpeta', 'lista'].indexOf(String(l.tipo)) >= 0 ? String(l.tipo) : 'lista',
    padre: normTexto_(l.padre).trim(), orden: Number(l.orden) || 0, color: normTexto_(l.color), tablero: normTexto_(l.tablero).trim(),
    inicio: normFecha_(l.inicio), entrega: normFecha_(l.entrega), inst_ini: normFecha_(l.inst_ini), inst_fin: normFecha_(l.inst_fin)
  })).filter(l => l.id && l.nombre).sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));
}
/* Crear o renombrar: o = { id?, nombre, tipo, padre } */
function guardarNodo(o) {
  exigeYo_();
  const lock = tomaLock_(20000);
  try {
    const nombre = String(o.nombre || '').trim();
    if (!nombre) throw new Error('Pon un nombre');
    const sh = hoja_('Listas'), filas = leer_('Listas');
    if (o.id) {
      const f = filas.find(x => String(x.id) === String(o.id));
      if (!f) throw new Error('No encuentro esa lista');
      const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      sh.getRange(f._fila, cab.indexOf('nombre') + 1).setValue(nombre);
    } else {
      const tipo = ['espacio', 'carpeta', 'lista'].indexOf(o.tipo) >= 0 ? o.tipo : 'lista';
      const padre = tipo === 'espacio' ? '' : String(o.padre || '');
      if (tipo !== 'espacio' && !filas.some(x => String(x.id) === padre)) throw new Error('Elige dónde crearla');
      const hermanos = filas.filter(x => String(x.padre || '') === padre);
      const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      const fila = { id: 'n' + nuevoId_().slice(1), nombre: nombre, tipo: tipo, padre: padre, orden: hermanos.length + 1, color: '', tablero: '' };
      sh.appendRow(cab.map(c => fila[c] === undefined ? '' : fila[c]));
    }
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Borrar un espacio/carpeta/lista con todo lo que cuelga; sus tareas no se borran, se quedan «Sin lista» */
function borrarNodo(id) {
  exigeBorrar_('Listas', ramaDe_(id), 'los proyectos');
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Listas'), filas = leer_('Listas');
    const fuera = {}; fuera[String(id)] = true;
    let mas = true;
    while (mas) { mas = false; filas.forEach(f => { if (fuera[String(f.padre)] && !fuera[String(f.id)]) { fuera[String(f.id)] = true; mas = true; } }); }
    const ts = hoja_('Tareas'), cab = ts.getRange(1, 1, 1, ts.getLastColumn()).getValues()[0].map(String), cL = cab.indexOf('lista') + 1;
    const afect = cL ? leer_('Tareas').filter(f => fuera[String(f.lista || '')]) : [];
    if (afect.length) {   // la columna «lista» de una vez
      const n = ts.getLastRow() - 1, col = ts.getRange(2, cL, n, 1).getValues();
      afect.forEach(f => { if (f._fila >= 2 && f._fila - 2 < n) col[f._fila - 2][0] = ''; });
      ts.getRange(2, cL, n, 1).setValues(col);
    }
    // borrar las filas: los tramos seguidos de una vez (de abajo arriba)
    const rs = filas.filter(f => fuera[String(f.id)]).map(f => f._fila).sort((a, b) => b - a);
    for (let i = 0; i < rs.length;) { let j = i; while (j + 1 < rs.length && rs[j + 1] === rs[j] - 1) j++; sh.deleteRows(rs[j], i === j ? 1 : rs[i] - rs[j] + 1); i = j + 1; }
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Duplicar un cliente, proyecto o sección con todo lo que cuelga (ramas y tareas con sus subtareas).
 * La copia queda justo detrás de la original con «(copia)» en el nombre. Las tareas copiadas empiezan en
 * Pendiente y sin fechas; los adjuntos se comparten (mismo archivo de Drive); las horas apuntadas NO se copian. */
function duplicarNodo(id) {
  exigeYo_();
  const lock = tomaLock_(30000);
  try {
    const nomCopia = duplicarNodo_(id, '').nombre;
    return Object.assign(datosLibre_(), { nuevoNombre: nomCopia });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Copia una rama con todo lo que cuelga (sin bloqueo). nombreDado = nombre para la copia ('' = «X (copia)»). Devuelve { id, nombre } */
function duplicarNodo_(id, nombreDado, ajuste) {
  {
    const sh = hoja_('Listas'), filas = leer_('Listas');
    const raiz = filas.find(f => String(f.id) === String(id));
    if (!raiz) throw new Error('No encuentro esa rama');
    const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    // ramas a copiar: la raíz y todo lo que cuelga (en orden, padres antes que hijos)
    const ramas = [raiz], vistas = {}; vistas[String(raiz.id)] = 1;
    for (let i = 0; i < ramas.length; i++) {
      filas.filter(f => String(f.padre || '') === String(ramas[i].id) && !vistas[String(f.id)])
        .sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0))
        .forEach(f => { vistas[String(f.id)] = 1; ramas.push(f); });
    }
    const mapa = {};
    ramas.forEach(f => { mapa[String(f.id)] = 'n' + nuevoId_().slice(1) + Math.floor(Math.random() * 1296).toString(36); });
    // nombre de la copia: «X (copia)», y si ya existe, «X (copia 2)», «X (copia 3)»… (entre sus hermanos)
    const base = nombreDado ? String(nombreDado).trim() : String(raiz.nombre).trim().replace(/\s*\(copia(?:\s+\d+)?\)$/i, '');
    const usados = {}; filas.filter(f => String(f.padre || '') === String(raiz.padre || '')).forEach(f => usados[String(f.nombre).trim().toLowerCase()] = 1);
    let nomCopia = nombreDado ? base : base + ' (copia)';
    for (let k = 2; usados[nomCopia.toLowerCase()]; k++) nomCopia = nombreDado ? base + ' (' + k + ')' : base + ' (copia ' + k + ')';
    const nuevas = ramas.map(f => {
      const esRaiz = String(f.id) === String(raiz.id);
      const fila = {
        id: mapa[String(f.id)], nombre: esRaiz ? nomCopia : String(f.nombre).trim(), tipo: f.tipo,
        padre: esRaiz ? String(f.padre || '') : mapa[String(f.padre)], orden: esRaiz ? (Number(f.orden) || 0) + 0.5 : Number(f.orden) || 0,
        color: f.color || '', tablero: f.tablero || ''
      };
      return cab.map(c => fila[c] === undefined ? '' : fila[c]);
    });
    sh.getRange(sh.getLastRow() + 1, 1, nuevas.length, cab.length).setValues(nuevas);
    // tareas de esas ramas (con sus subtareas)
    const todas = leer_('Tareas');
    const principales = todas.filter(f => mapa[String(f.lista || '')] && !String(f.padre || '').trim())
      .sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0));
    const subDe = {}; todas.forEach(f => { const p = String(f.padre || '').trim(); if (p) (subDe[p] = subDe[p] || []).push(f); });
    const limpias = expandirNotas_(principales.map(tareaLimpia_));
    const shA = hoja_('Adjuntos'), adj = leer_('Adjuntos'), adjNuevos = [];
    const porTareaAdj = {}; adj.forEach(a => { if (!ambito_(a.ambito)) (porTareaAdj[String(a.tarea_id)] = porTareaAdj[String(a.tarea_id)] || []).push(a); });
    const copia = (t, extra) => Object.assign({}, t, { id: '', estado: 'pendiente', fase: '', completada: '', fecha: '', prevista: '', inicio: '', depende: [], incidencias: '', origen: 'app', origen_id: '', produccion: '' }, extra);
    const copiaAdj = (viejo, nuevo) => (porTareaAdj[String(viejo)] || []).forEach(a => {   // las incidencias no se copian
      adjNuevos.push([nuevoId_() + adjNuevos.length.toString(36), nuevo, a.tipo, a.nombre, a.url, '', a.mime, a.tamano, ahoraStr_(), ambito_(a.ambito)]);
    });
    const subsDe = {}; Object.keys(subDe).forEach(k => { subDe[k] = subDe[k].slice().sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0)); });
    let nId = 0;
    const idUnico = () => nuevoId_() + (nId++).toString(36);   // en lote van muy rápido: que no se repitan
    const idT = {}; limpias.forEach(t => { idT[String(t.id)] = idUnico(); });   // ids nuevos por adelantado: así las dependencias se copian apuntando a las tareas nuevas
    loteIni_();
    try {
    limpias.forEach(t => {
      const aj = ajuste ? (ajuste(t) || {}) : {};
      const dep = (aj.depende || t.depende || []).map(x => idT[String(x)]).filter(Boolean);
      const nid = guardarTarea_(copia(t, Object.assign({}, aj, { id: idT[String(t.id)], nueva: true, lista: mapa[String(t.lista)], depende: dep })));
      copiaAdj(t.id, nid);
      (subDe[t.id] || []).forEach(sf => {
        const st = expandirNotas_([tareaLimpia_(sf)])[0];
        const ajS = aj.sub ? aj.sub(st) : {};
        const sid = guardarTarea_(copia(st, Object.assign({}, ajS, { id: idUnico(), nueva: true, padre: nid, lista: '' })));
        copiaAdj(st.id, sid);
      });
    });
    } finally { loteFin_(); }
    if (adjNuevos.length) {   // todos los adjuntos copiados en una sola escritura
      const anchoA = Math.max(shA.getLastColumn(), adjNuevos[0].length);
      const filasA = adjNuevos.map(r => r.concat(new Array(anchoA - r.length).fill('')));
      shA.getRange(shA.getLastRow() + 1, 1, filasA.length, anchoA).setValues(filasA);
    }
    return { id: mapa[String(raiz.id)], nombre: nomCopia, idT: idT, mapa: mapa };
  }
}
/* 🏭 Pasar a producción: el cliente aceptado crea su proyecto copiando un modelo (con sus secciones, muebles y tareas).
 * La tarea del cliente guarda el proyecto creado (columna «produccion») y pasa al estado «Aceptado» si existe. */
function pasarAProduccion(tareaId, modeloId, nombre) {
  exigeYo_();
  const lock = tomaLock_(30000);
  try {
    const filas = leer_('Tareas'), f = filas.find(x => String(x.id) === String(tareaId));
    if (!f) throw new Error('No encuentro el cliente');
    const ya = String(f.produccion || '').trim();
    if (ya && leer_('Listas').some(x => String(x.id) === ya)) throw new Error('Este cliente ya se pasó a producción');
    if (!leer_('Listas').some(x => String(x.id) === String(modeloId))) throw new Error('Elige el modelo a copiar');
    const nom = String(nombre || f.titulo || '').replace(/\s+/g, ' ').trim();
    if (!nom) throw new Error('Pon el nombre del proyecto');
    const r = duplicarNodo_(modeloId, nom);
    const t = { id: String(tareaId), produccion: r.id };
    const fs = fasesDe_(tableroDeTarea_(f, filas)), ac = fs.find(x => /acept/i.test(x.nombre));
    if (ac) t.fase = ac.nombre;
    guardarTarea_(t);
    return Object.assign(datosLibre_(), { aviso: '🏭 Creado el proyecto «' + r.nombre + '»', nuevoProyecto: r.id });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Prepara de una vez el proyecto «Presupuestos» con sus estados (se puede ejecutar varias veces: no duplica nada) */
function montarPresupuestos() {
  soloSistema_();
  const lock = tomaLock_(30000);
  try {
    const TB = 'Presupuestos';
    const est = [['🆕 Nuevo', '#87909E', 'pendiente'], ['🗣️ Hablar con decoradora', '#1090E0', 'en_curso'], ['✏️ Haciendo presupuesto', '#B660E0', 'en_curso'],
                 ['📨 Enviado · en espera de OK', '#F8AE00', 'en_espera'], ['✅ Aceptado → producción', '#2E9E6E', 'hecha'], ['❌ Rechazado', '#D33D44', 'hecha']];
    const shT = hoja_('Tableros');
    if (!leer_('Tableros').some(x => mismo_(x.nombre, TB))) shT.appendRow([TB, leer_('Tableros').length + 1]);
    const shF = hoja_('Fases'), cab = cabDe_(shF, 'Fases');
    est.forEach((e, i) => {
      if (leer_('Fases').some(x => mismo_(x.nombre, e[0]) && mismo_(x.tablero, TB))) return;
      const o = { nombre: e[0], color: e[1], orden: i + 1, tablero: TB, tipo: e[2] };
      shF.appendRow(cab.map(k => o[k] === undefined ? '' : o[k]));
    });
    const shL = hoja_('Listas'), cabL = cabDe_(shL, 'Listas'), ls = leer_('Listas');
    let p = ls.find(x => String(x.tipo) === 'espacio' && mismo_(x.nombre, TB));
    if (!p) {
      const o = { id: 'n' + nuevoId_().slice(1), nombre: TB, tipo: 'espacio', padre: '', orden: 0, color: '', tablero: TB };
      shL.appendRow(cabL.map(k => o[k] === undefined ? '' : o[k]));
    } else if (!String(p.tablero || '').trim()) shL.getRange(p._fila, cabL.indexOf('tablero') + 1).setValue(TB);
    return 'Listo: proyecto «Presupuestos» con sus estados';
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ===================== 🧪 DATOS DE PRUEBA =====================
 * crearDemo(): proyectos «Druni Toledo» y «Concept Cartagena» (copiando tus modelos si existen), con plazo, fechas encadenadas,
 * dependencias, operarios inventados, horas apuntadas, cronómetros en marcha e incidencias; y clientes en Presupuestos.
 * Todo queda apuntado en Config › Demo para que borrarDemo() lo quite de golpe sin tocar nada tuyo. */
const DEMO_OPS = [['antonio', 'Antonio Ruiz', 'Taller'], ['paco', 'Paco Gil', 'Montaje'], ['lorena', 'Lorena Sanz', 'Diseño'], ['jose', 'José Martínez', 'Taller'], ['maria', 'María López', 'Montaje']];
const DEMO_DOM = '@demo.europea.test';
function diaMas_(f, n) { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function crearDemo() {
  exigeJefe_();
  if (String(cfg_('Demo', '')).trim()) throw new Error('Ya hay datos de prueba. Bórralos antes de crear otros');
  if (!leer_('Listas').some(x => String(x.tipo) === 'espacio' && mismo_(x.tablero, 'Presupuestos'))) { montarPresupuestos(); LC_ = {}; CABS_ = {}; }
  const lock = tomaLock_(30000);
  try {
    const hoy = hoyStr_(), D = n => diaMas_(hoy, n);
    const ops = DEMO_OPS.map(o => ({ email: o[0] + DEMO_DOM, nombre: o[1], rol: o[2] }));
    const opsDe = rol => ops.filter(o => o.rol === rol);
    const reg = { raices: [], tareas: [], personas: ops.map(o => o.email) };
    // 1) operarios
    const shP = hoja_('Personas'), ya = leer_('Personas').map(x => String(x.email).toLowerCase());
    const nuevosP = ops.filter(o => ya.indexOf(o.email) < 0).map(o => [o.email, o.nombre, o.rol, 'si']);
    if (nuevosP.length) shP.getRange(shP.getLastRow() + 1, 1, nuevosP.length, 4).setNumberFormat('@').setValues(nuevosP);
    // 2) proyectos (copiando el modelo) con un plan de fechas
    const PROY = [
      { nombre: 'Druni Toledo', modelo: /druni/i, ini: -18, ent: 12, tarde: 2 },
      { nombre: 'Concept Cartagena', modelo: /concept/i, ini: -6, ent: 26, tarde: 0 }
    ];
    const registros = [], abiertos = [];
    let nReg = 0; const rid = () => 'rdemo' + Date.now().toString(36) + (nReg++).toString(36);
    const ahora = Date.now();
    PROY.forEach((P, ip) => {
      const ls = leer_('Listas');
      const modelo = ls.filter(x => String(x.tipo) === 'espacio' && P.modelo.test(String(x.nombre)))
        .sort((a, b) => (/modelo/i.test(b.nombre) ? 1 : 0) - (/modelo/i.test(a.nombre) ? 1 : 0))[0];
      const raizId = modelo ? String(modelo.id) : estructuraDemo_(P.nombre);
      if (!modelo) { ls.length = 0; leer_('Listas').forEach(x => ls.push(x)); }   // la estructura base recién creada
      // ramas del modelo (en orden de árbol) y sus tareas principales
      const ramas = [raizId];
      for (let i = 0; i < ramas.length; i++) ls.filter(x => String(x.padre) === ramas[i]).sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0)).forEach(x => ramas.push(String(x.id)));
      const todas = leer_('Tareas');
      const porL = {}; todas.filter(t => !String(t.padre || '').trim() && ramas.indexOf(String(t.lista)) >= 0).forEach(t => (porL[String(t.lista)] = porL[String(t.lista)] || []).push(t));
      Object.keys(porL).forEach(k => porL[k].sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0)));
      const nodoDe = id => ls.find(x => String(x.id) === id) || leer_('Listas').find(x => String(x.id) === id);
      const listasCon = ramas.filter(id => porL[id]);
      const esObra = id => /instal|montaje en obra|obra|transporte/i.test(String((nodoDe(id) || {}).nombre || ''));
      const fab = listasCon.filter(id => !esObra(id)), obra = listasCon.filter(esObra);
      const ini = D(P.ini), ent = D(P.ent), span = P.ent - P.ini;
      const tb = tableroDeTarea_({ lista: listasCon[0] || raizId }, todas), fs = fasesDe_(tb);
      const fPor = e => (fs.find(f => estadoDeFase_(f.nombre, fs) === e) || {}).nombre;
      const fHecha = fs.filter(f => estadoDeFase_(f.nombre, fs) === 'hecha').map(f => f.nombre).slice(-1)[0] || fPor('hecha'), fCurso = fPor('en_curso'), fPend = fs.length ? fs[0].nombre : '';
      const plan = {};
      // cada mueble: cadena de tareas (una empieza al acabar la anterior); los muebles arrancan escalonados y se solapan
      fab.forEach((lid, j) => {
        const ts = porL[lid], arranque = Math.round(j * span * 0.45 / Math.max(1, fab.length));
        const dur = Math.max(1, Math.round(span * 0.5 / Math.max(1, ts.length)));
        let d0 = P.ini + arranque;
        ts.forEach((t, k) => {
          const a = d0, z = d0 + dur - 1 + (k % 3 === 2 ? 1 : 0);
          const rol = /plano|diseñ|despiece|document|3d|medic/i.test(t.titulo) ? 'Diseño' : 'Taller';
          const quien = opsDe(rol)[(j + k) % opsDe(rol).length];
          plan[String(t.id)] = { a: a, z: z, quien: quien, dep: k ? [String(ts[k - 1].id)] : [] };
          d0 = z + 1;
        });
      });
      // instalación al final: empieza cuando acaba el último mueble; la última tarea se pasa 1 día de la entrega (para ver el aviso)
      const finFab = Object.keys(plan).reduce((m, k) => Math.max(m, plan[k].z), P.ini);
      obra.forEach(lid => {
        let d0 = Math.min(finFab + 1, P.ent - 4);
        porL[lid].forEach((t, k, arr) => {
          const z = k === arr.length - 1 ? P.ent + (P.tarde ? 1 : 0) : d0 + 1;
          const quien = opsDe('Montaje')[k % opsDe('Montaje').length];
          const ultFab = fab.map(l => porL[l][porL[l].length - 1]).filter(Boolean).map(x => String(x.id));
          plan[String(t.id)] = { a: d0, z: Math.max(d0, z), quien: quien, dep: k ? [String(arr[k - 1].id)] : ultFab };
          d0 = Math.max(d0, z) + 1;
        });
      });
      // estado según la fecha de hoy (y algunas atrasadas en Druni)
      let atrasadas = 0;
      Object.keys(plan).forEach(id => {
        const x = plan[id];
        if (x.z < 0) { if (atrasadas < P.tarde && x.z >= -5) { x.e = 'en_curso'; atrasadas++; } else x.e = 'hecha'; }
        else if (x.a <= 0) x.e = 'en_curso'; else x.e = 'pendiente';
      });
      const ajuste = t => {
        const x = plan[String(t.id)]; if (!x) return {};
        const fase = x.e === 'hecha' ? fHecha : x.e === 'en_curso' ? fCurso : fPend;
        return {
          inicio: D(x.a), prevista: D(x.z), fase: fase, estado: x.e, responsables: [x.quien.email], depende: x.dep,
          _completada: x.e === 'hecha' ? D(x.z) + 'T17:30:00' : '', _creada: D(P.ini - 3) + 'T09:00:00',
          sub: st => ({ fase: x.e === 'hecha' ? fHecha : fPend, estado: x.e === 'hecha' ? 'hecha' : 'pendiente', responsables: [x.quien.email], _completada: x.e === 'hecha' ? D(x.z) + 'T16:00:00' : '' })
        };
      };
      const r = duplicarNodo_(raizId, P.nombre, ajuste);
      if (!modelo) borraRamas_([raizId]);   // la estructura base provisional ya no hace falta
      reg.raices.push(r.id);
      // plazo del proyecto
      const shL = hoja_('Listas'), cabL = shL.getRange(1, 1, 1, shL.getLastColumn()).getValues()[0].map(String);
      const fl = leer_('Listas').find(x => String(x.id) === r.id);
      const instI = D(P.ent - 2), instF = ent;   // instalación: los 3 últimos días
      if (fl) [['inicio', ini], ['entrega', ent], ['inst_ini', instI], ['inst_fin', instF]].forEach(kv => { const c = cabL.indexOf(kv[0]); if (c >= 0) shL.getRange(fl._fila, c + 1).setNumberFormat('@').setValue(kv[1]); });
      // horas apuntadas: cada día de las tareas hechas o en curso, entre 2 y 6 h de su operario
      const ruta = (tid) => rutaTarea_(tareaLimpia_(leer_('Tareas').find(x => String(x.id) === tid) || {}), leer_('Tareas'));
      Object.keys(plan).forEach((oid, n) => {
        const x = plan[oid], nid = r.idT[oid]; if (!nid || x.e === 'pendiente') return;
        const ru = ruta(nid);
        for (let d = x.a; d <= Math.min(x.z, -1); d++) {
          const wd = new Date(D(d) + 'T12:00:00Z').getUTCDay(); if (wd === 0) continue;
          const md = (x, m) => ((x % m) + m) % m;   // resto siempre positivo (los días van hacia atrás: d es negativo)
          const h0 = 8 + md(n + d, 3), min = 120 + md(n * 37 + d * 53, 240);
          const i0 = D(d) + ' ' + ('0' + h0).slice(-2) + ':' + ('0' + md(n * 7, 50)).slice(-2) + ':00';
          const f0 = msAStr_(toMs_(i0) + min * 60000);
          registros.push([rid(), x.quien.email, x.quien.nombre, nid, ru.cliente, ru.proyecto, ru.tarea, i0, f0, min, 'cronometro', '', '', ru.seccion, '']);
        }
        if (x.e === 'en_curso' && x.z >= 0 && abiertos.length < 3 && !abiertos.some(a => a.email === x.quien.email)) abiertos.push({ email: x.quien.email, nombre: x.quien.nombre, nid: nid, ru: ru, min: 35 + abiertos.length * 45 });
      });
      // incidencias
      const ids = Object.keys(plan).map(k => r.idT[k]).filter(Boolean);
      if (ip === 0 && ids.length > 3) {
        escribeInc_({ id: 'idemo1' + Date.now().toString(36), tarea_id: ids[Math.floor(ids.length / 2)], texto: '[' + D(-3).slice(8) + '/' + D(-3).slice(5, 7) + ' Paco] Falta herraje de cierre del mostrador: el proveedor no lo ha servido', estado: 'abierta', creada: D(-3) + 'T10:15:00', creada_por: 'Paco Gil', actualizada: D(-3) + 'T10:15:00' });
        escribeInc_({ id: 'idemo2' + Date.now().toString(36), tarea_id: ids[1], texto: '[' + D(-1).slice(8) + '/' + D(-1).slice(5, 7) + ' Antonio] Tablero lacado con un golpe en el canto, hay que repetirlo', estado: 'abierta', creada: D(-1) + 'T12:40:00', creada_por: 'Antonio Ruiz', actualizada: D(-1) + 'T12:40:00' });
      }
      if (ip === 1 && ids.length) escribeInc_({ id: 'idemo3' + Date.now().toString(36), tarea_id: ids[0], texto: '[Lorena] Medidas de la pared distintas a las del plano', estado: 'resuelta', creada: D(-4) + 'T09:00:00', creada_por: 'Lorena Sanz', resuelta: D(-3) + 'T13:00:00', resuelta_por: 'Jefe', solucion: 'Se vuelve a medir en obra y se corrige el despiece', actualizada: D(-3) + 'T13:00:00' });
    });
    // cronómetros en marcha ahora mismo (para ver «Ahora mismo en el taller»)
    abiertos.forEach(a => registros.push([rid(), a.email, a.nombre, a.nid, a.ru.cliente, a.ru.proyecto, a.ru.tarea, msAStr_(ahora - a.min * 60000), '', '', 'cronometro', '', '', a.ru.seccion, '']));
    // un tiempo «por revisar» (cronómetro que se cerró solo)
    if (registros.length) registros[Math.floor(registros.length / 3)][11] = 'si';
    if (registros.length) { const shR = hoja_('Registros'); shR.getRange(shR.getLastRow() + 1, 1, registros.length, registros[0].length).setNumberFormat('@').setValues(registros.map(r => r.map(v => typeof v === 'number' ? String(v) : v))); }
    // 3) presupuestos
    const ls2 = leer_('Listas'), pres = ls2.find(x => String(x.tipo) === 'espacio' && mismo_(x.tablero, 'Presupuestos'));
    if (pres) {
      let destino = ls2.find(x => String(x.padre) === String(pres.id) && String(x.tipo) === 'lista');
      if (!destino) { const id = 'ndemo' + Date.now().toString(36); hoja_('Listas').appendRow(cabDe_(hoja_('Listas'), 'Listas').map(c => ({ id: id, nombre: 'Clientes', tipo: 'lista', padre: String(pres.id), orden: 1 })[c] || '')); LC_ = {}; destino = { id: id }; reg.raices.push(id); }
      const fsP = fasesDe_('Presupuestos'), fx = re => (fsP.find(f => re.test(f.nombre)) || fsP[0] || {}).nombre;
      const CLI = [['Farmacia Ortega (Toledo)', /nuevo/i, -1], ['Óptica Visión Sur', /nuevo/i, 0], ['Perfumería Lys', /hablar|decor/i, -2], ['Clínica Dental Mar', /haciendo|presup/i, -3], ['Librería Central', /haciendo|presup/i, -1],
                   ['Bar La Plaza', /enviado|espera/i, -12], ['Panadería Sol', /enviado|espera/i, -3], ['Hotel Mar Menor', /acept/i, -6], ['Tienda Molina Moda', /acept/i, -14], ['Zapatería Paso', /rechaz/i, -9]];
      loteIni_();
      try {
        CLI.forEach((c, i) => {
          const id = 'tdemo' + Date.now().toString(36) + i.toString(36), fase = fx(c[1]);
          guardarTarea_({ id: id, nueva: true, titulo: c[0], lista: String(destino.id), fase: fase, prioridad: i % 4 === 0 ? 2 : 0, responsables: [ops[2].email], notas: 'Cliente de prueba 🧪',
            _creada: D(c[2] - 5) + 'T09:00:00', _actualizada: D(c[2]) + 'T11:00:00', _completada: D(c[2]) + 'T11:00:00', orden: i + 1 });
          reg.tareas.push(id);
        });
      } finally { loteFin_(); }
    }
    setCfg_('Demo', JSON.stringify(reg));
    return Object.assign(datosLibre_(), { aviso: '🧪 Datos de prueba creados: Druni Toledo, Concept Cartagena y 10 presupuestos' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
// por si no hay modelo: estructura base provisional (se copia y luego se borra)
function estructuraDemo_(nombre) {
  const shL = hoja_('Listas'), cab = cabDe_(shL, 'Listas'), base = 'ndemoB' + Date.now().toString(36);
  const otro = leer_('Listas').find(x => String(x.tipo) === 'espacio' && String(x.tablero || '').trim() && !mismo_(x.tablero, 'Presupuestos'));
  const tbBase = otro ? String(otro.tablero) : '';   // mismos estados que tus otros proyectos
  const nodos = [[base, nombre + ' (base)', 'espacio', '', 99], [base + 'f', 'Fabricación', 'carpeta', base, 1], [base + 'm1', 'Mostrador caja', 'lista', base + 'f', 1], [base + 'm2', 'Lineal perfumería', 'lista', base + 'f', 2], [base + 'm3', 'Góndola central', 'lista', base + 'f', 3], [base + 'i', 'Instalación', 'lista', base, 2]];
  shL.getRange(shL.getLastRow() + 1, 1, nodos.length, cab.length).setValues(nodos.map(n => cab.map(c => ({ id: n[0], nombre: n[1], tipo: n[2], padre: n[3], orden: n[4], tablero: n[2] === 'espacio' ? tbBase : '' })[c] || '')));
  LC_ = {};
  const TAR = { m1: ['Despiece y planos', 'CNC', 'Canteado', 'Montaje en taller', 'Embalaje'], m2: ['Despiece y planos', 'CNC', 'Lacado', 'Montaje en taller', 'Embalaje'], m3: ['Despiece y planos', 'CNC', 'Canteado', 'Embalaje'], i: ['Transporte a obra', 'Montaje en obra', 'Remates y entrega'] };
  loteIni_();
  try { Object.keys(TAR).forEach(k => TAR[k].forEach((t, i) => guardarTarea_({ id: 'tdemoB' + Date.now().toString(36) + k + i, nueva: true, titulo: t, lista: base + k, orden: i + 1 }))); } finally { loteFin_(); }
  return base;
}
// quita filas de una hoja de una vez (reescribe lo que queda)
function quitaFilas_(nombre, fuera) {
  const sh = hoja_(nombre), raw = sh.__raw || sh, n = raw.getLastRow();
  if (n < 2) return 0;
  const nc = raw.getLastColumn(), cab = raw.getRange(1, 1, 1, nc).getValues()[0].map(String), datos = raw.getRange(2, 1, n - 1, nc).getValues();
  const quedan = datos.filter(r => { const o = {}; cab.forEach((c, i) => o[c] = r[i]); return !fuera(o); });
  const quitadas = datos.length - quedan.length;
  if (!quitadas) return 0;
  if (quedan.length) raw.getRange(2, 1, quedan.length, nc).setValues(quedan);
  raw.deleteRows(2 + quedan.length, quitadas);
  delete LC_[nombre]; DIRTYSH_[nombre] = true;
  return quitadas;
}
function borraRamas_(raices) {
  const ls = leer_('Listas'), fuera = {}; raices.forEach(r => fuera[String(r)] = 1);
  let mas = true; while (mas) { mas = false; ls.forEach(f => { if (fuera[String(f.padre)] && !fuera[String(f.id)]) { fuera[String(f.id)] = 1; mas = true; } }); }
  const tFuera = {}; leer_('Tareas').forEach(t => { if (fuera[String(t.lista)]) tFuera[String(t.id)] = 1; });
  leer_('Tareas').forEach(t => { if (tFuera[String(t.padre)]) tFuera[String(t.id)] = 1; });
  quitaFilas_('Tareas', o => tFuera[String(o.id)]);
  quitaFilas_('Listas', o => fuera[String(o.id)]);
  return tFuera;
}
function borrarDemo() {
  exigeJefe_();
  const lock = tomaLock_(30000);
  try {
    let reg = {}; try { reg = JSON.parse(String(cfg_('Demo', '')) || '{}'); } catch (e) {}
    const tFuera = borraRamas_(reg.raices || []);
    (reg.tareas || []).forEach(id => tFuera[String(id)] = 1);
    quitaFilas_('Tareas', o => tFuera[String(o.id)] || /^tdemo/.test(String(o.id)));
    const emails = {}; (reg.personas || DEMO_OPS.map(o => o[0] + DEMO_DOM)).forEach(e => emails[String(e).toLowerCase()] = 1);
    const nR = quitaFilas_('Registros', o => tFuera[String(o.tarea_id)] || emails[String(o.email).toLowerCase()] || /^rdemo/.test(String(o.id)));
    quitaFilas_('Incidencias', o => tFuera[String(o.tarea_id)] || /^idemo/.test(String(o.id)));
    quitaFilas_('Adjuntos', o => tFuera[String(o.tarea_id)]);
    quitaFilas_('Avisos', o => tFuera[String(o.tarea_id)] || emails[String(o.email).toLowerCase()]);
    quitaFilas_('NotasLargas', o => tFuera[String(o.tarea_id)]);
    quitaFilas_('Personas', o => emails[String(o.email).toLowerCase()]);
    quitaFilas_('Listas', o => /^ndemo/.test(String(o.id)));
    quitaFilas_('Config', o => String(o.clave) === 'Demo');
    return Object.assign(datosLibre_(), { aviso: '🗑 Datos de prueba borrados (' + Object.keys(tFuera).length + ' tareas y ' + nR + ' tiempos)' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Mover y ordenar: pone el nodo dentro de «padre» ('' = arriba del todo) en la posición «indice» (0 = el primero).
 * Reglas: espacios solo arriba; carpetas dentro de un espacio; listas dentro de un espacio o de una carpeta */
function moverNodo(id, padre, indice) {
  exigeYo_();
  const lock = tomaLock_(20000);
  try {
    padre = String(padre || '');
    const sh = hoja_('Listas'), filas = leer_('Listas');
    const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    const cP = cab.indexOf('padre') + 1, cO = cab.indexOf('orden') + 1;
    const n = filas.find(f => String(f.id) === String(id));
    if (!n) throw new Error('No encuentro esa rama');
    const p = padre ? filas.find(f => String(f.id) === padre) : null;
    if (padre && !p) throw new Error('No encuentro el destino');
    const ok = n.tipo === 'espacio' ? !p : n.tipo === 'carpeta' ? (p && p.tipo === 'espacio') : (p && p.tipo !== 'lista');
    if (!ok) throw new Error(n.tipo === 'espacio' ? 'Los espacios van siempre arriba del todo' : n.tipo === 'carpeta' ? 'Una carpeta solo puede ir dentro de un espacio' : 'Una lista va dentro de un espacio o de una carpeta');
    const hermanos = filas.filter(f => String(f.padre || '') === padre && String(f.id) !== String(id))
      .sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0));
    const i = Math.max(0, Math.min(hermanos.length, parseInt(indice, 10) || 0));
    hermanos.splice(i, 0, n);
    sh.getRange(n._fila, cP).setValue(padre);
    const nO = sh.getLastRow() - 1, colO = sh.getRange(2, cO, nO, 1).getValues();
    hermanos.forEach((f, k) => { if (f._fila >= 2 && f._fila - 2 < nO) colO[f._fila - 2][0] = k + 1; });
    sh.getRange(2, cO, nO, 1).setValues(colO);   // todos los «orden» en una sola escritura
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* ---------------- Tableros y fases ---------------- */
// lista de tableros; la primera vez crea «Clientes» con las fases que ya hubiera
function tableros_() {
  const tab = () => leer_('Tableros').map(x => ({ nombre: String(x.nombre).trim(), orden: Number(x.orden) || 0 })).filter(x => x.nombre).sort((a, b) => a.orden - b.orden);
  let lista = tab();
  if (!lista.length) {
    leerFresco_('Tableros');
    lista = tab();
    if (!lista.length) { hoja_('Tableros').appendRow([TABLERO_INICIAL, 1]); lista = [{ nombre: TABLERO_INICIAL, orden: 1 }]; }
  }
  // fases y tareas antiguas sin tablero → al primero
  const tb0 = lista[0].nombre;
  if (leer_('Fases').some(f => f.nombre && !String(f.tablero || '').trim())) {
    const fs = hoja_('Fases'), cF = cabDe_(fs, 'Fases').indexOf('tablero') + 1;
    leerFresco_('Fases').forEach(f => { if (f.nombre && !String(f.tablero || '').trim()) fs.getRange(f._fila, cF).setValue(tb0); });
  }
  return lista;
}
function tableroInicial_() { const l = tableros_(); return l.length ? l[0].nombre : TABLERO_INICIAL; }
function mismo_(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }
function tbDe_(tb) { return String(tb || '').trim() || tableroInicial_(); }

function guardarTablero(nombre, antiguo, fasesNuevas) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    nombre = String(nombre || '').trim();
    if (!nombre) throw new Error('Pon un nombre al tablero');
    const sh = hoja_('Tableros'), lista = leer_('Tableros');
    const otro = lista.find(x => mismo_(x.nombre, nombre));
    if (antiguo) {
      const t = lista.find(x => mismo_(x.nombre, antiguo));
      if (!t) throw new Error('No encuentro ese tablero');
      if (otro && otro !== t) throw new Error('Ya hay un tablero con ese nombre');
      sh.getRange(t._fila, 1).setValue(nombre);
      cambiarEnColumna_('Fases', 'tablero', antiguo, nombre);
      cambiarEnColumna_('Tareas', 'tablero', antiguo, nombre);
    } else {
      if (otro) throw new Error('Ya hay un tablero con ese nombre');
      sh.appendRow([nombre, lista.length + 1]);
      const colores = ['#87909E', '#1090E0', '#F8AE00', '#B660E0', '#3DB88B', '#E93D82', '#D33D44', '#2E9E6E'];
      const fs = hoja_('Fases');
      (fasesNuevas || []).map(x => String(x || '').trim()).filter(String).forEach((f, i) => fs.appendRow([f, colores[i % colores.length], i + 1, nombre]));
    }
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function borrarTablero(nombre) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Tableros'), lista = leer_('Tableros');
    if (lista.length <= 1) throw new Error('Tiene que quedar al menos un tablero');
    const t = lista.find(x => mismo_(x.nombre, nombre));
    if (t) sh.deleteRow(t._fila);
    const fs = hoja_('Fases');
    leer_('Fases').filter(f => mismo_(f.tablero, nombre)).map(f => f._fila).sort((a, b) => b - a).forEach(r => fs.deleteRow(r));
    // sus tareas siguen existiendo, pero salen del tablero
    const ts = hoja_('Tareas'), cab = ts.getRange(1, 1, 1, ts.getLastColumn()).getValues()[0].map(String);
    const cT = cab.indexOf('tablero') + 1, cF = cab.indexOf('fase') + 1;
    leer_('Tareas').forEach(f => { if (mismo_(f.tablero, nombre)) { ts.getRange(f._fila, cT).setValue(''); ts.getRange(f._fila, cF).setValue(''); } });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function ordenarTableros(nombres) {
  exigeJefe_();
  const sh = hoja_('Tableros');
  leer_('Tableros').forEach(t => { const i = nombres.indexOf(String(t.nombre)); if (i >= 0) sh.getRange(t._fila, 2).setValue(i + 1); });
  return datosLibre_();
}

function guardarFase(nombre, color, antiguo, tablero) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    nombre = String(nombre || '').trim();
    if (!nombre) throw new Error('Pon un nombre a la fase');
    const tb = tbDe_(tablero);
    const sh = hoja_('Fases'), lista = leer_('Fases').filter(x => mismo_(x.tablero || tableroInicial_(), tb));
    const f = lista.find(x => mismo_(x.nombre, antiguo || nombre));
    if (f) sh.getRange(f._fila, 1, 1, 2).setValues([[nombre, color || f.color || '#64748B']]);
    else sh.appendRow([nombre, color || '#64748B', lista.length + 1, tb]);
    if (antiguo && antiguo !== nombre) cambiarFaseEnTareas_(antiguo, nombre, tb);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function borrarFase(nombre, tablero) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const tb = tbDe_(tablero);
    const sh = hoja_('Fases');
    const f = leer_('Fases').find(x => mismo_(x.nombre, nombre) && mismo_(x.tablero || tableroInicial_(), tb));
    if (f) sh.deleteRow(f._fila);
    cambiarFaseEnTareas_(nombre, '', tb);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
/* Qué significa un estado: '' (automático) · pendiente · en_curso · en_espera · hecha. Sus tareas se recolocan al momento */
function tipoFase(nombre, tipo, tablero) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const tb = tbDe_(tablero);
    const sh = hoja_('Fases'), cab = cabDe_(sh, 'Fases'), cT = cab.indexOf('tipo') + 1;
    const f = leer_('Fases').find(x => mismo_(x.nombre, nombre) && mismo_(x.tablero || tableroInicial_(), tb));
    if (!f) throw new Error('No encuentro ese estado');
    sh.getRange(f._fila, cT).setValue(tipoFase_(tipo));
    invalidaHoja_('Fases');
    const fs = fasesDe_(tb), ts = hoja_('Tareas'), filas = leer_('Tareas'), ahora = ahoraStr_();
    filas.forEach(x => {
      if (!mismo_(x.fase, nombre) || !mismo_(tableroDeTarea_(x, filas), tb)) return;
      const t = tareaLimpia_(x), est = estadoDeFase_(t.fase, fs);
      if (t.estado === est) return;
      t.estado = est; t.completada = est === 'hecha' ? (t.completada || ahora) : ''; t.actualizada = ahora;
      escribirFila_(ts, x._fila, t);
    });
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function ordenarFases(nombres, tablero) {
  exigeJefe_();
  const tb = tbDe_(tablero);
  const sh = hoja_('Fases');
  leer_('Fases').forEach(f => { if (!mismo_(f.tablero || tableroInicial_(), tb)) return; const i = nombres.indexOf(String(f.nombre)); if (i >= 0) sh.getRange(f._fila, 3).setValue(i + 1); });
  return datosLibre_();
}
function cambiarFaseEnTareas_(antigua, nueva, tablero) {
  const tb = tbDe_(tablero), tb0 = tableroInicial_();
  const sh = hoja_('Tareas');
  const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const col = cab.indexOf('fase') + 1, cT = cab.indexOf('tablero') + 1;
  if (!col) return;
  leer_('Tareas').forEach(f => {
    if (!mismo_(f.fase, antigua) || !mismo_(f.tablero || tb0, tb)) return;
    sh.getRange(f._fila, col).setValue(nueva);
    if (!nueva && cT) sh.getRange(f._fila, cT).setValue('');
  });
}
function cambiarEnColumna_(hoja, campo, antes, despues) {
  const sh = hoja_(hoja);
  const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const c = cab.indexOf(campo) + 1; if (!c) return;
  leer_(hoja).forEach(f => { if (mismo_(f[campo], antes)) sh.getRange(f._fila, c).setValue(despues); });
}

/* ---------------- Etiquetas ---------------- */
function altaEtiquetas_(lista) {
  if (!lista || !lista.length) return;
  const sh = hoja_('Etiquetas');
  const act = leer_('Etiquetas').map(e => String(e.nombre).toLowerCase());
  const colores = ['#2563EB','#7C3AED','#16A34A','#DB2777','#0891B2','#EA580C','#65A30D','#CA8A04','#DC2626','#4F46E5','#0D9488','#9333EA'];
  let n = act.length;
  lista.forEach(nom => {
    if (act.indexOf(nom.toLowerCase()) < 0) {
      sh.appendRow([nom, colores[n % colores.length], n + 1]);
      act.push(nom.toLowerCase()); n++;
    }
  });
}

function guardarEtiqueta(nombre, color, antiguo) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    nombre = String(nombre || '').trim().replace(/^#/, '').replace(/,/g, ' ');
    if (!nombre) throw new Error('Pon un nombre a la etiqueta');
    const sh = hoja_('Etiquetas');
    const lista = leer_('Etiquetas');
    const buscar = String(antiguo || nombre).toLowerCase();
    const f = lista.find(e => String(e.nombre).toLowerCase() === buscar);
    if (f) sh.getRange(f._fila, 1, 1, 2).setValues([[nombre, color || f.color || '#64748B']]);
    else sh.appendRow([nombre, color || '#64748B', lista.length + 1]);
    if (antiguo && antiguo !== nombre) renombrarEnTareas_(antiguo, nombre);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function borrarEtiqueta(nombre) {
  exigeJefe_();
  const lock = tomaLock_(20000);
  try {
    const sh = hoja_('Etiquetas');
    const f = leer_('Etiquetas').find(e => String(e.nombre).toLowerCase() === String(nombre).toLowerCase());
    if (f) sh.deleteRow(f._fila);
    renombrarEnTareas_(nombre, null);
    return datosLibre_();
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function ordenarEtiquetas(nombres) {
  exigeJefe_();
  const sh = hoja_('Etiquetas');
  leer_('Etiquetas').forEach(e => {
    const i = nombres.indexOf(String(e.nombre));
    if (i >= 0) sh.getRange(e._fila, 3).setValue(i + 1);
  });
  return datosLibre_();
}

function renombrarEnTareas_(antiguo, nuevo) {
  const sh = hoja_('Tareas');
  const cab = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const col = cab.indexOf('etiquetas') + 1;
  leer_('Tareas').forEach(f => {
    const l = listaEtiq_(f.etiquetas);
    const i = l.findIndex(x => x.toLowerCase() === String(antiguo).toLowerCase());
    if (i >= 0) {
      if (nuevo) l[i] = nuevo; else l.splice(i, 1);
      const unicas = l.filter((x, j) => l.findIndex(y => y.toLowerCase() === x.toLowerCase()) === j);
      sh.getRange(f._fila, col).setValue(unicas.join(', '));
    }
  });
}
/* ---------------- 📧 Avisos por correo a los operarios ----------------
 * 1) A mano: el jefe decide cuándo avisar (botón 📧 de la ficha, o varias tareas seleccionadas → un solo correo por persona).
 *    Al asignar NO sale ningún correo. Sale de la cuenta de quien avisa. La app marca a quién se ha avisado ya (hoja Avisos).
 * 2) Resumen diario: cada mañana (por defecto 6:30, de lunes a viernes) cada operario con tareas pendientes recibe las suyas,
 *    con lo avisado en las últimas 24 h marcado como 🆕. Lo envía la cuenta de quien lo activó en ⚙️ Opciones.
 * Config: ResumenDiario (si/no) · ResumenHora (hh:mm) · ResumenDias (lv/todos)
 * Hoja Avisos: registro de lo enviado (fecha | email | tarea_id | tipo) */
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
let AVISOS_ = {};
function esDemoMail_(e) { return /@demo\.europea\.test$/i.test(String(e || '')); }   // los operarios inventados no reciben correos
function anotaAviso_(emails, tareaId) {
  (emails || []).forEach(e => { e = String(e || '').toLowerCase().trim(); if (!e || esDemoMail_(e)) return; (AVISOS_[e] = AVISOS_[e] || []); if (AVISOS_[e].indexOf(String(tareaId)) < 0) AVISOS_[e].push(String(tareaId)); });
}
function cfgAvisos_() {
  return { resumen: String(cfg_('ResumenDiario', 'no')) === 'si', hora: String(cfg_('ResumenHora', '06:30')), dias: String(cfg_('ResumenDias', 'lv')) === 'todos' ? 'todos' : 'lv' };
}
function enlaceTarea_(id) { const w = urls_().w; return w ? w + '?v=' + encodeURIComponent(id) : ''; }
function filaMail_(t, filas, nueva) {
  const r = rutaTarea_(tareaLimpia_(t), filas), url = enlaceTarea_(String(t.id));
  const fe = normFecha_(t.fecha), pv = normFecha_(t.prevista), hoy = hoyStr_();
  const f = d => d ? d.slice(8, 10) + '/' + d.slice(5, 7) : '';
  const fechas = (fe ? '<span style="color:' + (fe < hoy ? '#B91C1C' : '#475569') + '">📅 entrega ' + f(fe) + (fe < hoy ? ' (atrasada)' : '') + '</span>' : '') + (pv ? ' <span style="color:#475569">' + (fe ? '· ' : '') + '🎯 prevista ' + f(pv) + '</span>' : '');
  return '<tr><td style="padding:10px 12px;border-bottom:1px solid #E5E7EB">' +
    '<div style="font-size:15px;font-weight:700;color:#111827">' + (nueva ? '🆕 ' : '') + esc_(r.tarea) + '</div>' +
    '<div style="font-size:13px;color:#6B7280;margin-top:2px">📁 ' + esc_(r.proyecto) + (r.seccion ? ' › ' + esc_(r.seccion) : '') + '</div>' +
    (fechas ? '<div style="font-size:13px;margin-top:2px">' + fechas + '</div>' : '') +
    (url ? '<div style="margin-top:8px"><a href="' + url + '" style="display:inline-block;background:#4F46E5;color:#fff;text-decoration:none;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:600">Abrir en la app</a></div>' : '') +
    '</td></tr>';
}
function mailBase_(titulo, intro, filasHtml, pie) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;color:#111827">' +
    '<div style="background:#4F46E5;color:#fff;padding:14px 16px;border-radius:12px 12px 0 0;font-size:18px;font-weight:700">🎨 Producción Europea</div>' +
    '<div style="border:1px solid #E5E7EB;border-top:0;border-radius:0 0 12px 12px;padding:14px 16px">' +
    '<div style="font-size:16px;font-weight:700;margin-bottom:4px">' + titulo + '</div><div style="font-size:14px;color:#374151;margin-bottom:10px">' + intro + '</div>' +
    '<table style="border-collapse:collapse;width:100%">' + filasHtml + '</table>' +
    '<div style="font-size:12px;color:#9CA3AF;margin-top:12px">' + (pie || 'Correo de la app Producción Europea.') + '</div></div></div>';
}
function registraAviso_(filas) {
  try { if (filas.length) { const sh = hoja_('Avisos'); sh.getRange(sh.getLastRow() + 1, 1, filas.length, 4).setNumberFormat('@').setValues(filas); } } catch (e) { console.error('Avisos: ' + e); }
}
/* Envía los avisos anotados. Devuelve el texto para el aviso de la pantalla ('' si no se envió nada) */
function enviaAvisos_(yo) {
  const pend = AVISOS_; AVISOS_ = {};
  const emails = Object.keys(pend);
  if (!emails.length) return '';
  const filas = leer_('Tareas'), pers = leer_('Personas'), ok = [], fallo = [], log = [], ahora = ahoraStr_(); let motivo = '';
  emails.forEach(e => {
    const p = pers.find(x => String(x.email).toLowerCase().trim() === e);
    if (!p || /^(no|n|0|false|baja)$/i.test(String(p.activo || 'si').trim())) return;
    const ts = pend[e].map(id => filas.find(f => String(f.id) === id)).filter(t => t && normEstado_(t.estado) !== 'hecha');
    if (!ts.length) return;
    const nombre = String(p.nombre || e).split(' ')[0];
    const titulo = ts.length === 1 ? '👋 ' + esc_(nombre) + ', tienes una tarea' : '👋 ' + esc_(nombre) + ', tienes ' + ts.length + ' tareas';
    const html = mailBase_(titulo, esc_(String(yo.nombre || 'El jefe de sección')) + ' te ha asignado:', ts.map(t => filaMail_(t, filas, false)).join(''),
      'Al abrirla desde aquí no se pone en marcha el cronómetro: pulsa ▶ en la app (o escanea su QR) cuando empieces.');
    try {
      MailApp.sendEmail({ to: e, subject: (ts.length === 1 ? '🆕 Tarea: ' + String(ts[0].titulo).slice(0, 80) : '🆕 ' + ts.length + ' tareas para ti'), htmlBody: html, name: 'Producción Europea' });
      ok.push(nombre); ts.forEach(t => log.push([ahora, e, String(t.id), 'aviso']));
    } catch (err) { fallo.push(nombre); motivo = motivoMail_(err, e); console.error('Correo a ' + e + ': ' + err); }
  });
  registraAviso_(log);
  return (ok.length ? '📧 Avisado por correo: ' + ok.join(', ') : '') + (fallo.length ? (ok.length ? ' · ' : '') + '⚠️ No se pudo avisar a ' + fallo.join(', ') + ' — ' + motivo : '');
}
/* A quién se ha avisado ya de cada tarea: { tarea_id: { email: 'yyyy-MM-ddTHH:mm:ss' (el último) } } */
function avisados_() {
  const m = {};
  leer_('Avisos').forEach(a => {
    const t = String(a.tarea_id || ''), e = String(a.email || '').toLowerCase().trim(), f = normTexto_(a.fecha);
    if (!t || !e || String(a.tipo) === 'resumen') return;
    m[t] = m[t] || {}; if (!m[t][e] || f > m[t][e]) m[t][e] = f;
  });
  return m;
}
/* 📧 Botón de la ficha: avisa a los responsables que se indiquen (por defecto, a todos los de la tarea) */
function avisarAhora(id, emails) {
  const yo = exigeJefe_();
  const filas = leer_('Tareas'), f = filas.find(x => String(x.id) === String(id));
  if (!f) throw new Error('No encuentro la tarea');
  let r = respEf_(f, filas);
  if (!r.length) throw new Error('La tarea no tiene operarios asignados');
  if (Array.isArray(emails) && emails.length) { const q = emails.map(x => String(x).toLowerCase().trim()); r = r.filter(e => q.indexOf(e) >= 0); }
  AVISOS_ = {}; anotaAviso_(r, id);
  const msg = enviaAvisos_(yo);
  return Object.assign(getData(), { aviso: msg || 'No se ha enviado nada (¿operarios de baja, inventados o tarea terminada?)' });
}
/* 📧 Varias tareas seleccionadas: a cada persona aún sin avisar, UN solo correo con todas las suyas */
function avisarVarias(ids, todos) {
  const yo = exigeJefe_();
  ids = [].concat(ids || []).map(String);
  const filas = leer_('Tareas'), mapa = {}; filas.forEach(f => mapa[String(f.id)] = f);
  const ya = avisados_(); AVISOS_ = {};
  ids.forEach(id => {
    const f = mapa[id]; if (!f || normEstado_(f.estado) === 'hecha') return;
    const fuente = String(f.responsables || '').trim() || !f.padre ? id : String(f.padre);
    const r = respEf_(f, filas, mapa).filter(e => e !== yo.email && (todos || !(ya[fuente] || {})[e] && !(ya[id] || {})[e]));
    anotaAviso_(r, id);
  });
  if (!Object.keys(AVISOS_).length) return Object.assign(getData(), { aviso: todos ? 'Esas tareas no tienen operarios asignados' : '📧 Ya estaban todos avisados (nada que enviar)' });
  const msg = enviaAvisos_(yo);
  return Object.assign(getData(), { aviso: msg || 'No se ha enviado nada' });
}
/* Resumen diario (disparador): a cada operario con tareas pendientes */
function resumenDiario() {
  soloSistema_();
  const c = cfgAvisos_();
  if (!c.resumen) return 'Resumen desactivado';
  const dow = Number(Utilities.formatDate(new Date(), TZ, 'u'));   // 1 = lunes … 7 = domingo
  if (c.dias === 'lv' && dow > 5) return 'Fin de semana';
  return enviaResumen_();
}
function enviaResumen_() {
  CACHE_ON_ = false; LC_ = {};
  const filas = leer_('Tareas'), mapa = {}; filas.forEach(f => mapa[String(f.id)] = f);
  const hoy = hoyStr_(), ayer = Date.now() - 864e5, recientes = {};
  leer_('Avisos').forEach(a => { const ms = Date.parse(String(a.fecha).replace(' ', 'T')); if (ms >= ayer) recientes[String(a.email).toLowerCase() + '|' + a.tarea_id] = true; });
  const conHijas = {}; filas.forEach(f => { if (String(f.padre || '')) conHijas[String(f.padre)] = true; });
  const log = [], ahora = ahoraStr_(); let n = 0, fallos = 0, motivo = '';
  leer_('Personas').forEach(p => {
    const e = String(p.email || '').toLowerCase().trim();
    if (!e || esDemoMail_(e) || /^(no|n|0|false|baja)$/i.test(String(p.activo || 'si').trim()) || /^(admin|jefe)/i.test(String(p.rol || ''))) return;
    // sus tareas pendientes: las que se trabajan (sin subtareas), suyas o heredadas de la tarea madre
    const ts = filas.filter(f => normEstado_(f.estado) !== 'hecha' && !esGen_(f) && !conHijas[String(f.id)] && respEf_(f, filas, mapa).indexOf(e) >= 0);
    if (!ts.length) return;
    const fe = t => normFecha_(t.fecha) || normFecha_(t.prevista) || '9999';
    ts.sort((a, b) => fe(a).localeCompare(fe(b)));
    const atr = ts.filter(t => fe(t) < hoy), hoyL = ts.filter(t => fe(t) === hoy), resto = ts.filter(t => fe(t) > hoy);
    const bloque = (tit, L) => L.length ? '<tr><td style="padding:12px 12px 4px;font-size:13px;font-weight:700;color:#4F46E5;text-transform:uppercase">' + tit + ' (' + L.length + ')</td></tr>' + L.map(t => filaMail_(t, filas, recientes[e + '|' + t.id])).join('') : '';
    const nombre = String(p.nombre || e).split(' ')[0];
    const nuevas = ts.filter(t => recientes[e + '|' + t.id]).length;
    const html = mailBase_('☀️ Buenos días, ' + esc_(nombre), 'Tienes <b>' + ts.length + (ts.length === 1 ? ' tarea pendiente' : ' tareas pendientes') + '</b>' + (nuevas ? ', ' + nuevas + ' nueva' + (nuevas === 1 ? '' : 's') + ' 🆕' : '') + '.',
      bloque('⚠️ Atrasadas', atr) + bloque('📅 Para hoy', hoyL) + bloque('📋 Pendientes', resto));
    try {
      MailApp.sendEmail({ to: e, subject: '☀️ Tus tareas de hoy (' + ts.length + ')' + (nuevas ? ' · ' + nuevas + ' 🆕' : ''), htmlBody: html, name: 'Producción Europea' });
      n++; log.push([ahora, e, '', 'resumen']);
    } catch (err) { fallos++; motivo = motivoMail_(err, e); console.error('Resumen a ' + e + ': ' + err); }
  });
  registraAviso_(log);
  if (fallos) return (n ? 'Resumen enviado a ' + n + ' · ' : '') + '⚠️ ' + fallos + ' sin enviar — ' + motivo;
  return n ? 'Resumen enviado a ' + n + (n === 1 ? ' persona' : ' personas') : 'Nadie tenía tareas pendientes';
}
/* ⚙️ Opciones: o = { resumen, hora, dias } */
function setAvisos(o) {
  exigeJefe_();
  o = o || {};
  const lock = tomaLock_(20000);
  try {
    const hora = /^\d{1,2}:\d{2}$/.test(String(o.hora || '')) ? ('0' + o.hora).slice(-5) : cfgAvisos_().hora;
    if (o.resumen !== undefined) setCfg_('ResumenDiario', o.resumen ? 'si' : 'no');
    if (o.hora !== undefined) setCfg_('ResumenHora', hora);
    if (o.dias !== undefined) setCfg_('ResumenDias', o.dias === 'todos' ? 'todos' : 'lv');
    invalidaHoja_('Config');
  } finally { if (lock.hasLock()) lock.releaseLock(); }
  // el disparador del resumen: se crea (o se quita) a nombre de quien lo activa
  const c = cfgAvisos_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'resumenDiario').forEach(t => ScriptApp.deleteTrigger(t));
  if (c.resumen) { const hm = c.hora.split(':'); ScriptApp.newTrigger('resumenDiario').timeBased().everyDays(1).atHour(parseInt(hm[0], 10)).nearMinute(parseInt(hm[1], 10) || 0).inTimezone(TZ).create(); }
  return Object.assign(getData(), { aviso: c.resumen ? '📧 Resumen diario a las ' + c.hora + (c.dias === 'lv' ? ' (lunes a viernes)' : ' (todos los días)') : (o.resumen === false ? '📧 Resumen diario desactivado' : '📧 Avisos guardados') });
}
/* El motivo de un correo que no ha salido, dicho en claro */
function motivoMail_(err, email) {
  const m = String((err && err.message) || err || '');
  if (/permis|authoriz|autoriz|script\.send_mail|MailApp/i.test(m)) return 'falta dar permiso para enviar correos: en el editor de Apps Script ejecuta la función autorizarCorreo y acepta';
  if (/invalid|no v[aá]lid|recipient|destinatario/i.test(m)) return 'su correo no es válido (' + email + '): revísalo en ⚙️ Opciones › Personas';
  if (/limit|quota|cuota|too many/i.test(m)) return 'se ha llegado al límite diario de correos de Gmail; mañana se puede volver a enviar';
  return m.slice(0, 160);
}
/* ▶ Ejecutar UNA VEZ desde el editor (y desde la cuenta que publica la app) para dar el permiso de enviar correos */
function autorizarCorreo() {
  const q = MailApp.getRemainingDailyQuota();
  ScriptApp.getProjectTriggers();
  console.log('✅ Permiso para enviar correos concedido. Te quedan ' + q + ' correos hoy.');
  return q;
}
function enviarResumenAhora() { exigeJefe_(); return Object.assign(getData(), { aviso: '📧 ' + enviaResumen_() }); }

/* ---------------- Configuración ---------------- */
function cfg_(clave, defecto) {
  const f = leer_('Config').find(c => String(c.clave) === clave);
  return f && f.valor !== '' ? f.valor : defecto;
}
function setCfg_(clave, valor) {
  const sh = hoja_('Config');
  const f = leer_('Config').find(c => String(c.clave) === clave);
  if (f) sh.getRange(f._fila, 2).setValue(valor); else sh.appendRow([clave, valor]);
}
/* Varios cronómetros a la vez: roles (separados por comas) que pueden tener más de uno en marcha; vacío = todos de uno en uno */
function rolesMulti_() { return String(cfg_('MultiCronoRoles', '')).split(/[,;|]/).map(x => x.trim().toLowerCase()).filter(Boolean); }
function multiCrono_(yo) { return rolesMulti_().indexOf(String(yo.rol || '').trim().toLowerCase()) >= 0; }
/* Solo Admin/Jefe: elige los roles que pueden llevar varios cronómetros a la vez (lista de nombres de rol) */
function setMultiCrono(roles) {
  exigeJefe_();
  const l = (Array.isArray(roles) ? roles : []).map(x => String(x).trim()).filter(Boolean);
  const lock = tomaLock_(20000);
  try {
    setCfg_('MultiCronoRoles', l.join(','));
    invalidaHoja_('Config');
    return Object.assign(datosLibre_(), { aviso: l.length ? '⏱ Varios cronómetros a la vez: ' + l.join(', ') : '⏱ Cronómetros de uno en uno para todos' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function mesesArchivo_() { const n = parseInt(cfg_('meses_archivo', MESES_ARCHIVO), 10); return isNaN(n) ? MESES_ARCHIVO : n; }
function setMesesArchivo(n) {
  exigeJefe_();
  n = parseInt(n, 10); if (isNaN(n) || n < 0) n = MESES_ARCHIVO;
  setCfg_('meses_archivo', n);
  return Object.assign(datosLibre_(), { aviso: n ? '🗄️ Se archivarán solas las hechas de hace más de ' + n + (n === 1 ? ' mes' : ' meses') : '🗄️ Archivado automático apagado: solo archivas tú' });
}

/* ---------------- Archivo ---------------- */
/* Mueve a la pestaña Archivo las filas que decida "elegir(filas, col)" (devuelve un mapa de ids) + sus subtareas */
function moverAlArchivo_(elegir) {
  const sh = hoja_('Tareas');
  const datos = sh.getDataRange().getValues();
  if (datos.length < 2) return 0;
  const cab = datos[0].map(String), filas = datos.slice(1);
  const c = n => cab.indexOf(n);
  const fuera = elegir(filas, c) || {};
  filas.forEach(r => { if (fuera[String(r[c('padre')] || '')]) fuera[String(r[c('id')])] = true; });  // con sus subtareas
  const mover = filas.filter(r => fuera[String(r[c('id')])]);
  if (!mover.length) return 0;
  const quedan = filas.filter(r => !fuera[String(r[c('id')])] && r.some(v => v !== ''));
  const ar = hoja_('Archivo');
  const cabA = ar.getRange(1, 1, 1, ar.getLastColumn()).getValues()[0].map(String);
  const ahora = ahoraStr_();
  const nuevas = mover.map(r => cabA.map(k => k === 'archivada' ? ahora : (c(k) >= 0 ? r[c(k)] : '')));
  ar.getRange(ar.getLastRow() + 1, 1, nuevas.length, cabA.length).setValues(nuevas);
  sh.getRange(2, 1, filas.length, cab.length).clearContent();
  if (quedan.length) sh.getRange(2, 1, quedan.length, cab.length).setValues(quedan);
  return mover.filter(r => !String(r[c('padre')] || '') || !fuera[String(r[c('padre')])]).length;
}

/* Cada noche: hechas de hace más de X meses (X en ⚙️; 0 = nunca) */
function archivarAntiguas() {
  soloSistema_();
  const meses = mesesArchivo_();
  if (!meses) return 0;
  const lock = tomaLock_(30000);
  try {
    const d = new Date(); d.setMonth(d.getMonth() - meses);
    const corte = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
    return moverAlArchivo_((filas, c) => {
      const ids = {}, fuera = {};
      filas.forEach(r => ids[String(r[c('id')])] = true);
      filas.forEach(r => {
        const comp = normTexto_(r[c('completada')]).slice(0, 10), padre = String(r[c('padre')] || '');
        if (normEstado_(r[c('estado')]) === 'hecha' && comp && comp < corte && (!padre || !ids[padre])) fuera[String(r[c('id')])] = true;
      });
      return fuera;
    });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function archivarAhora() {
  exigeJefe_();
  const meses = mesesArchivo_();
  const n = archivarAntiguas();
  return Object.assign(datosLibre_(), { aviso: !meses ? 'El archivado automático está apagado: archiva desde ✅ Hechas' : n ? '🗄️ ' + n + ' tareas pasadas a Archivadas' : 'No hay hechas de hace más de ' + meses + (meses === 1 ? ' mes' : ' meses') });
}

/* Archivar a mano: las tareas que elijas (con sus subtareas) */
function archivarTareas(ids) {
  exigeJefe_();
  ids = [].concat(ids || []).map(String);
  const lock = tomaLock_(30000);
  try {
    const set = {}; ids.forEach(i => set[i] = true);
    const n = moverAlArchivo_(() => Object.assign({}, set));
    return Object.assign(datosLibre_(), { aviso: '🗄️ ' + (n === 1 ? 'Tarea archivada' : n + ' tareas archivadas') });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Consulta del archivo: f = { q, desde, hasta } (fechas de completada aaaa-mm-dd) */
function buscarArchivo(f) {
  exigeJefe_();
  if (typeof f !== 'object' || f === null) f = { q: f };
  const sinTildes = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const q = sinTildes(f.q).trim();
  const desde = f.desde || '0000', hasta = f.hasta || '9999';
  const todas = expandirNotas_(leer_('Archivo').map(o => Object.assign(tareaLimpia_(o), { archivada: normTexto_(o.archivada) })));
  const porId = {}, hijas = {};
  todas.forEach(t => porId[t.id] = t);
  todas.forEach(t => { if (t.padre && porId[t.padre]) (hijas[t.padre] = hijas[t.padre] || []).push(t); });
  const adj = {};
  leer_('Adjuntos').forEach(a => { const k = String(a.tarea_id); if (porId[k]) (adj[k] = adj[k] || []).push({ id: String(a.id), tipo: String(a.tipo || 'archivo'), nombre: String(a.nombre || ''), url: String(a.url || ''), file_id: String(a.file_id || ''), mime: String(a.mime || '') }); });
  const lista = todas.filter(t => !t.padre || !porId[t.padre]).filter(t => {
    const fc = (t.completada || t.archivada).slice(0, 10);
    if (fc < desde || fc > hasta) return false;
    if (!q) return true;
    // t: delante = solo en los títulos (de la tarea y de sus subtareas)
    const soloTit = /^\s*t:\s*/i.test(q), qq = q.replace(/^\s*t:\s*/i, '');
    const txt = soloTit ? sinTildes(t.titulo + ' ' + (hijas[t.id] || []).map(s => s.titulo).join(' '))
      : sinTildes(t.titulo + ' ' + t.notas + ' ' + t.etiquetas.join(' ') + ' ' + (hijas[t.id] || []).map(s => s.titulo).join(' ') + ' ' + (adj[t.id] || []).map(a => a.nombre).join(' '));
    // "frase exacta" entre comillas y -palabra para quitar lo que la tenga
    const partes = [], re = /(-?)"([^"]*)"?|(\S+)/g; let m;
    while ((m = re.exec(qq))) { let neg = !!m[1], w = m[2] !== undefined ? m[2] : m[3]; if (m[2] === undefined && w.length > 1 && w[0] === '-') { neg = true; w = w.slice(1); } w = w.replace(/"/g, '').replace(/\s+/g, ' ').trim(); if (w && w !== '-') partes.push({ w, neg }); }
    const plano = txt.replace(/\s+/g, ' ');
    return partes.every(p => (plano.indexOf(p.w) >= 0) !== p.neg);
  }).sort((a, b) => (b.completada || b.archivada).localeCompare(a.completada || a.archivada));
  return {
    total: lista.length,
    lista: lista.slice(0, 300).map(t => ({
      id: t.id, titulo: t.titulo, notas: t.notas, etiquetas: t.etiquetas, prioridad: t.prioridad, fecha: t.fecha,
      completada: t.completada, archivada: t.archivada, estado: t.estado,
      subtareas: (hijas[t.id] || []).map(s => ({ titulo: s.titulo, estado: s.estado })), adjuntos: adj[t.id] || []
    }))
  };
}

/* Sacar del archivo: modo 'pendiente' (reabrir) o 'hecha' (volver a Hechas) */
function reabrirArchivada(id, modo) {
  exigeJefe_();
  const lock = tomaLock_(30000);
  try {
    const ar = hoja_('Archivo');
    const filas = leer_('Archivo').filter(f => String(f.id) === String(id) || String(f.padre) === String(id));
    if (!filas.length) throw new Error('No la encuentro en Archivadas');
    const sh = hoja_('Tareas');
    filas.forEach(f => {
      const t = tareaLimpia_(f);
      if (t.id === String(id) && modo !== 'hecha') { t.estado = 'pendiente'; t.completada = ''; }
      if (t.id === String(id) && modo === 'hecha') { t.estado = 'hecha'; t.completada = t.completada || ahoraStr_(); }
      t.actualizada = ahoraStr_();
      escribirFila_(sh, null, t);
    });
    filas.map(f => f._fila).sort((a, b) => b - a).forEach(r => ar.deleteRow(r));
    return Object.assign(datosLibre_(), { aviso: modo === 'hecha' ? '✅ Devuelta a Hechas' : '↩ Reabierta: vuelve a tus pendientes' });
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

/* Borrar para siempre del archivo (sus archivos van a la papelera de Drive) */
function borrarArchivada(id) {
  exigeJefe_();
  const lock = tomaLock_(30000);
  try {
    const ar = hoja_('Archivo');
    const filas = leer_('Archivo').filter(f => String(f.id) === String(id) || String(f.padre) === String(id));
    filas.map(f => f._fila).sort((a, b) => b - a).forEach(r => ar.deleteRow(r));
    borrarAdjuntosDe_(filas.map(f => String(f.id)));
    borrarNotaLarga_(filas.map(f => String(f.id)));
    borrarIncDe_(filas.map(f => String(f.id)));
    return true;
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function activarArchivo() {
  soloSistema_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'archivarAntiguas').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('archivarAntiguas').timeBased().everyDays(1).atHour(3).inTimezone(TZ).create();
  return 'Archivo automático activado (cada noche a las 3)';
}

/* ---------------- Informe en hoja de cálculo ---------------- */
/* Recibe del cliente el informe ya filtrado (p) y crea un libro de Google Sheets bonito, con varias pestañas, en la carpeta
 * «Informes de horas» de tu Drive. Solo Admin / Jefe Dpto. Devuelve los enlaces para abrirlo o bajarlo como Excel. */
function informeExcel(p) {
  const yo = exigeJefe_();
  p = p || {};
  const AZUL = '#4F46E5', CLARO = '#EEF2FF', GRIS = '#F3F4F6', ROJO = '#B91C1C';
  const ss = SpreadsheetApp.create('Informe de horas · ' + (p.generado || hoyStr_()));
  const num = v => Number(v) || 0;
  const aFecha = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : String(s || ''); };

  const titulo = (sh, txt, sub) => {
    sh.getRange(1, 1).setValue(txt).setFontSize(16).setFontWeight('bold').setFontColor(AZUL);
    if (sub) sh.getRange(2, 1).setValue(sub).setFontColor('#6B7280');
    sh.setHiddenGridlines(true);
  };
  const cabecera = (sh, fila, n) => sh.getRange(fila, 1, 1, n).setBackground(AZUL).setFontColor('#FFFFFF').setFontWeight('bold').setVerticalAlignment('middle').setHorizontalAlignment('left');
  const bandas = (sh, fila, filas, n) => { for (let i = 0; i < filas; i += 2) sh.getRange(fila + i, 1, 1, n).setBackground(CLARO); };
  const pie = (sh, fila, n) => sh.getRange(fila, 1, 1, n).setFontWeight('bold').setBackground(GRIS).setBorder(true, null, null, null, null, null, AZUL, SpreadsheetApp.BorderStyle.SOLID_MEDIUM);

  /* ---- Resumen ---- */
  const r = ss.getSheets()[0]; r.setName('Resumen'); r.setTabColor(AZUL);
  titulo(r, '📊 Informe de horas', 'Generado el ' + (p.generado || '') + ' por ' + yo.nombre);
  const fl = p.filtros || {};
  const datos = [['Periodo', p.periodo || ''], ['Proyectos', fl.proyectos || 'Todos'], ['Personas', fl.personas || 'Todos'], ['Tareas', fl.tareas || 'Todas']];
  r.getRange(4, 1, datos.length, 2).setValues(datos);
  r.getRange(4, 1, datos.length, 1).setFontWeight('bold').setBackground(CLARO);
  r.getRange(4, 2, datos.length, 1).setWrap(true);
  const t = p.totales || {};
  r.getRange(9, 1, 1, 2).setValues([['TOTALES', '']]); cabecera(r, 9, 2);
  r.getRange(10, 1, 4, 2).setValues([['Total horas', num(t.min) / 60], ['Total (h:mm)', num(t.min) / 1440], ['Registros', num(t.reg)], ['Registros para revisar', num(t.rev)]]);
  r.getRange(10, 1, 4, 1).setFontWeight('bold').setBackground(CLARO);
  r.getRange(10, 2).setNumberFormat('0.00 "h"').setFontSize(14).setFontWeight('bold');
  r.getRange(11, 2).setNumberFormat('[h]:mm');
  r.getRange(13, 2).setFontColor(num(t.rev) ? ROJO : '#111827');
  r.getRange(10, 2, 4, 1).setHorizontalAlignment('left');
  const rl = p.real || null;
  if (rl) {   // tiempo real trabajado: lo solapado (varios cronómetros a la vez) cuenta una sola vez
    r.getRange(14, 1, 1, 2).setValues([['Tiempo real trabajado', num(rl.total) / 60]]);
    r.getRange(14, 1).setFontWeight('bold').setBackground(CLARO);
    r.getRange(14, 2).setNumberFormat('0.00 "h  (sin contar dos veces lo solapado)"').setHorizontalAlignment('left');
  }
  r.setColumnWidth(1, 190); r.setColumnWidth(2, 520);
  r.getRange(16, 1).setValue('Pestañas: Proyectos · Secciones · Tareas · Personas · Días · Registros' + ((p.incidencias || []).length ? ' · Incidencias' : '')).setFontColor('#6B7280');

  /* ---- Pestañas de totales (con gráfico) ---- */
  const grupo = (nombre, tit, col1, lista, color, tipo) => {
    const sh = ss.insertSheet(nombre); sh.setTabColor(color);
    titulo(sh, tit, 'Según los filtros del informe');
    const n = lista.length, f0 = 4, fT = f0 + n;
    sh.getRange(3, 1, 1, 6).setValues([[col1, 'Registros', 'Minutos', 'Horas', 'Horas (h:mm)', '% del total']]); cabecera(sh, 3, 6);
    if (n) {
      sh.getRange(f0, 1, n, 6).setValues(lista.map((x, i) => [String(x.n), num(x.c), num(x.min), '=C' + (f0 + i) + '/60', '=C' + (f0 + i) + '/1440', '=IF(C$' + fT + '=0,0,C' + (f0 + i) + '/C$' + fT + ')']));
      bandas(sh, f0, n, 6);
    }
    sh.getRange(fT, 1, 1, 6).setValues([['TOTAL', '=SUM(B' + f0 + ':B' + (fT - 1) + ')', '=SUM(C' + f0 + ':C' + (fT - 1) + ')', '=C' + fT + '/60', '=C' + fT + '/1440', '=SUM(F' + f0 + ':F' + (fT - 1) + ')']]);
    pie(sh, fT, 6);
    sh.getRange(f0, 4, n + 1, 1).setNumberFormat('0.00');
    sh.getRange(f0, 5, n + 1, 1).setNumberFormat('[h]:mm');
    sh.getRange(f0, 6, n + 1, 1).setNumberFormat('0.0%');
    sh.getRange(f0, 2, n + 1, 5).setHorizontalAlignment('right');
    sh.setColumnWidth(1, 380); [2, 3, 4, 5, 6].forEach(c => sh.setColumnWidth(c, 105));
    sh.setFrozenRows(3);
    if (n) {
      const k = Math.min(n, 15);
      const ch = sh.newChart().setChartType(tipo === 'col' ? Charts.ChartType.COLUMN : Charts.ChartType.BAR)
        .addRange(sh.getRange(3, 1, k + 1, 1)).addRange(sh.getRange(3, 4, k + 1, 1)).setNumHeaders(1)
        .setOption('title', tit.replace(/^\S+\s/, '') + (n > k ? ' (las ' + k + ' con más horas)' : '')).setOption('legend', { position: 'none' })
        .setOption('colors', [color]).setOption('width', 620).setOption('height', 60 + k * 28)
        .setPosition(3, 8, 0, 0).build();
      sh.insertChart(ch);
    }
    return sh;
  };
  const g = p.grupos || {};
  grupo('Proyectos', '📁 Horas por proyecto', 'Proyecto', g.proy || [], '#4F46E5');
  grupo('Secciones', '📄 Horas por sección / mueble', 'Sección', g.sec || [], '#0EA5E9');
  grupo('Tareas', '✅ Horas por tarea', 'Tarea', g.tar || [], '#22B07D');
  const shP = grupo('Personas', '👤 Horas por persona', 'Persona', g.per || [], '#F59E0B');
  if (rl && (g.per || []).length) {   // junto a las horas imputadas, el tiempo real de cada persona
    const mapa = {}; (rl.per || []).forEach(x => { mapa[String(x.n)] = num(x.min); });
    const nP = g.per.length, fT = 4 + nP;
    shP.getRange(3, 7).setValue('Tiempo real (h)').setBackground(AZUL).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('right');
    shP.getRange(4, 7, nP, 1).setValues(g.per.map(x => [(mapa[String(x.n)] || 0) / 60]));
    shP.getRange(fT, 7).setFormula('=SUM(G4:G' + (fT - 1) + ')');
    shP.getRange(4, 7, nP + 1, 1).setNumberFormat('0.00').setHorizontalAlignment('right');
    shP.getRange(fT, 7).setFontWeight('bold').setBackground(GRIS);
    for (let i = 0; i < nP; i += 2) shP.getRange(4 + i, 7).setBackground(CLARO);
    shP.setColumnWidth(7, 125);
  }
  const dias = (g.dia || []).map(x => ({ n: aFecha(x.n), min: x.min, c: x.c }));
  const shD = grupo('Días', '📅 Horas por día', 'Día', dias.map(x => ({ n: '', min: x.min, c: x.c })), '#8B5CF6', 'col');
  // los días como fechas reales (para que se ordenen y se vean bien)
  if (dias.length) { shD.getRange(4, 1, dias.length, 1).setValues(dias.map(x => [x.n])).setNumberFormat('ddd dd/mm/yyyy').setHorizontalAlignment('left'); }

  /* ---- Registros ---- */
  const rg = p.registros || [];
  const sh = ss.insertSheet('Registros'); sh.setTabColor('#64748B');
  const cab = ['Día', 'Inicio', 'Fin', 'Persona', 'Cliente', 'Proyecto', 'Sección / mueble', 'Tarea', 'Minutos', 'Horas', 'Origen', 'Revisar', 'Nota'];
  sh.getRange(1, 1, 1, cab.length).setValues([cab]); cabecera(sh, 1, cab.length);
  if (rg.length) {
    sh.getRange(2, 1, rg.length, cab.length).setValues(rg.map((x, i) => [aFecha(x.dia), String(x.ini || ''), String(x.fin || ''), String(x.persona || ''), String(x.cliente || ''), String(x.proyecto || ''), String(x.seccion || ''), String(x.tarea || ''), num(x.min), '=I' + (i + 2) + '/60', String(x.origen || ''), x.revisar ? 'sí' : '', String(x.nota || '')]));
    bandas(sh, 2, rg.length, cab.length);
    sh.getRange(2, 1, rg.length, 1).setNumberFormat('ddd dd/mm/yyyy');
    sh.getRange(2, 2, rg.length, 2).setHorizontalAlignment('center');
    sh.getRange(2, 10, rg.length, 1).setNumberFormat('0.00');
    sh.getRange(2, 12, rg.length, 1).setFontColor(ROJO).setFontWeight('bold').setHorizontalAlignment('center');
  }
  const fT = 2 + rg.length;
  sh.getRange(fT, 1, 1, cab.length).setValues([['TOTAL', '', '', '', '', '', '', '', '=SUM(I2:I' + (fT - 1) + ')', '=SUM(J2:J' + (fT - 1) + ')', '', '', '']]);
  pie(sh, fT, cab.length); sh.getRange(fT, 10).setNumberFormat('0.00');
  [100, 60, 60, 120, 150, 190, 160, 230, 75, 70, 90, 70, 280].forEach((w, i) => sh.setColumnWidth(i + 1, w));
  sh.getRange(1, 13, fT, 1).setWrap(true);
  sh.setFrozenRows(1);
  if (rg.length) sh.getRange(1, 1, rg.length + 1, cab.length).createFilter();

  /* ---- Incidencias ---- */
  const inc = p.incidencias || [];
  if (inc.length) {
    const si = ss.insertSheet('Incidencias'); si.setTabColor('#DC2626');
    titulo(si, '⚠️ Incidencias', p.incTitulo || 'Según los filtros de proyecto, persona y tarea');
    const ci = ['Estado', 'Proyecto', 'Sección / mueble', 'Tarea', 'Operarios', 'Incidencia', 'Apuntada', 'Resuelta', 'Resuelta por', 'Solución', 'Fotos / docs'];
    si.getRange(3, 1, 1, ci.length).setValues([ci]); cabecera(si, 3, ci.length).setBackground(ROJO);
    si.getRange(4, 1, inc.length, ci.length).setValues(inc.map(x => [x.estado === 'resuelta' ? '✅ Resuelta' : '🔴 Abierta', String(x.proyecto || ''), String(x.seccion || ''), String(x.tarea || ''), String(x.ops || ''), String(x.texto || ''),
      String(x.creada || ''), String(x.resuelta || ''), String(x.resuelta_por || ''), String(x.solucion || ''), num(x.adj)]));
    si.getRange(4, 1, inc.length, ci.length).setVerticalAlignment('top').setWrap(true);
    inc.forEach((x, i) => si.getRange(4 + i, 1).setFontColor(x.estado === 'resuelta' ? '#15803D' : ROJO).setFontWeight('bold'));
    [105, 200, 150, 190, 150, 380, 95, 95, 110, 300, 80].forEach((w, i) => si.setColumnWidth(i + 1, w));
    si.setFrozenRows(3);
  }

  // carpeta «Informes de horas» en el Drive de quien lo genera
  try {
    const it = DriveApp.getFoldersByName('Informes de horas');
    const carpeta = it.hasNext() ? it.next() : DriveApp.createFolder('Informes de horas');
    const f = DriveApp.getFileById(ss.getId());
    f.moveTo(carpeta);
  } catch (e) {}
  ss.setActiveSheet(ss.getSheetByName('Resumen'));
  SpreadsheetApp.flush();
  return { url: ss.getUrl(), xlsx: 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx', nombre: ss.getName() };
}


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
