# Producción Europea

La app **Producción Europea** (Europea de Estanterías · Dpto. Diseño) como página web: proyectos, tareas, tablero, Gantt,
calendario, cronómetro, incidencias, informes y opciones. Habla directamente con la base de datos (Supabase) y se
actualiza sola cuando otra persona cambia algo.

- Se entra con la cuenta de Google (tiene que estar dada de alta y activa en ⚙️ Opciones › Personas).
- **Todos** ven Proyectos, Mis tareas, Visión General e Informes, y pueden crear proyectos y tareas.
- **Solo el Admin y el Jefe Dpto.** ven ⚙️ Opciones, asignan tareas, avisan por correo, corrigen horas,
  resuelven incidencias y archivan. Cada uno puede borrar lo que ha creado él.
- Esas reglas las pone la base de datos (`sql/`), no solo la página.
- La clave de `arranque.js` es la **pública** de Supabase: está pensada para ir en la web.

Enlaces útiles:
- `?t=<id>` empieza a contar en esa tarea (para los QR).
- `?v=<id>` abre la ficha de esa tarea (enlaces de los correos).

## Cómo está hecha

La pantalla y la lógica son las de la app de Apps Script (repositorio local `produccion`). `node build.js` las convierte:

- `servidor.js` = `web/servidor_ini.js` + `Código.js` con algunos cambios + `web/servidor_fin.js`.
  El código de Apps Script se ejecuta dentro del navegador sobre una «hoja» en memoria que se lee de Supabase y se
  guarda en Supabase (solo las filas que cambian).
- `index.html` = `Index.html` con los cambios para la web; `arranque.js` = entrada con Google.

Pruebas: `node pruebas/prueba.js` (con un Supabase simulado) y `node pruebas/servir.js` →
`http://localhost:5181/simulado?como=jefe` o `?como=ope` para ver la página sin entrar con Google.

Los correos (avisos y resumen diario) los envía un pequeño ayudante de Apps Script que lee la tabla `cola_correos`.
