// ===================== 🎨 Producción Europea (nivel 2): entrar con Google y hablar directamente con Supabase =====================
// Entra quien esté dado de alta (y activo) en ⚙️ Opciones › Personas: lo decide la base de datos.
var SB_URL = 'https://uzysczflikxipirafpbp.supabase.co';
var SB_KEY = 'sb_publishable_Pnjw_fbcnIa_P_ei-MYExA_bHTmThcO';   // clave pública: está pensada para ir en la web (los datos los protege Supabase)
var SBC = supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'pe-auth' } });
var YO_WEB = '';
var ICONO_G = '<svg viewBox="0 0 48 48" width="20" height="20"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

/* Enlaces de los QR (?t=) y de los correos (?v=): se guardan por si hay que pasar antes por Google */
(function () {
  try {
    var q = new URLSearchParams(location.search);
    ['t', 'v'].forEach(function (k) { var x = String(q.get(k) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40); if (x) sessionStorage.setItem('pe_' + k, x); });
  } catch (e) {}
})();
function paramWeb(k) {
  try { return sessionStorage.getItem('pe_' + k) || ''; } catch (e) { return ''; }
}

function $w(id) { return document.getElementById(id); }
function escW(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function pantallaEntrarWeb() {
  var e = $w('entrada'); e.style.display = '';
  e.innerHTML = '<div style="font-size:54px">🎨</div><h1>Producción Europea</h1><p>Entra con la cuenta de Google con la que te dieron de alta.</p>' +
    '<button class="google" id="bG">' + ICONO_G + 'Entrar con Google</button>';
  $w('bG').onclick = function () {
    SBC.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
  };
}
function pantallaSinAccesoWeb(email, motivo) {
  var e = $w('entrada'); e.style.display = '';
  e.innerHTML = '<div style="font-size:54px">🔒</div><h1>Sin acceso</h1><p>La cuenta <b>' + escW(email) + '</b> no está dada de alta en Producción Europea (o está de baja).' +
    ' Pide al Admin o al Jefe Dpto. que te añada en ⚙️ Opciones › Personas.</p>' + (motivo ? '<p style="font-size:12px">' + escW(motivo) + '</p>' : '') +
    '<button class="sec" id="bS">Entrar con otra cuenta</button>';
  $w('bS').onclick = function () { SBC.auth.signOut().then(function () { location.href = location.origin + location.pathname; }); };
}
/* Algo ha cambiado fuera (otra persona): se vuelve a pintar, sin molestar si estás escribiendo */
var REF_T = null;
function refrescoDeFuera() {
  clearTimeout(REF_T);
  REF_T = setTimeout(function () {
    if (typeof run !== 'function' || typeof setData !== 'function') return;
    if ((typeof ED !== 'undefined' && ED) || (typeof UI !== 'undefined' && UI.cargando)) { refrescoDeFuera(); return; }
    run('getData').then(setData, function () {});
  }, 400);
}
function arrancarWeb(arranque) {
  SBC.auth.getSession().then(function (r) {
    var s = r.data && r.data.session;
    if (!s) { pantallaEntrarWeb(); return; }
    var email = String((s.user && s.user.email) || '').toLowerCase();
    SBC.rpc('pe_yo').then(function (x) {
      if (x.error || !x.data) { pantallaSinAccesoWeb(email, x.error ? x.error.message : ''); return; }
      YO_WEB = email;
      SERVIDOR.iniciar({ url: SB_URL, key: SB_KEY, appUrl: location.origin + location.pathname, email: email }, SBC, refrescoDeFuera);
      $w('entrada').style.display = 'none';
      if (location.search || location.hash) history.replaceState(null, '', location.pathname);
      try { sessionStorage.removeItem('pe_t'); sessionStorage.removeItem('pe_v'); } catch (e) {}
      arranque();
    });
  });
  SBC.auth.onAuthStateChange(function (ev) {
    if (ev === 'SIGNED_OUT') pantallaEntrarWeb();
    else if (ev === 'SIGNED_IN' && !YO_WEB) setTimeout(function () { if (!YO_WEB && $w('bG')) location.href = location.origin + location.pathname; }, 300);   // entró en otra pestaña
  });
  var oculta = 0;   // si la página ha estado un buen rato en segundo plano, se lee todo fresco al volver
  document.addEventListener('visibilitychange', function () { if (document.hidden) oculta = Date.now(); else if (oculta && Date.now() - oculta > 5 * 60000) { SERVIDOR.viejo(); } });
}
var google = { script: { run: null } };
