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
