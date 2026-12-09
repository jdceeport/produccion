# Producción Europea · vista del operario

Página web de la app **Producción Europea** para los operarios: sus tareas, el cronómetro y las incidencias.
Habla directamente con la base de datos (Supabase) y se actualiza en tiempo real.

- Se entra con la cuenta de Google de la empresa (tiene que estar dada de alta en *Personas*).
- La seguridad la pone la base de datos: cada persona solo ve y cambia lo suyo.
- La clave que aparece en `index.html` es la **pública** de Supabase: está pensada para ir en la web.

Enlaces útiles:
- `?t=<id>` empieza a contar en esa tarea (para los QR).
- `?v=<id>` abre la ficha de esa tarea.
