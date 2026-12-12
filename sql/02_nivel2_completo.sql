-- =====================================================================
--  Producción Europea · Nivel 2 completo (toda la app en la web)
--
--  Quién puede qué (lo impone la base de datos, no solo la pantalla):
--   · Cualquier persona ACTIVA de Personas: ve todo (Proyectos, Mis tareas, Dirección, Informes),
--     crea proyectos, secciones, muebles y tareas, y los edita. Borra solo lo que ha creado ella.
--     No puede asignar tareas (responsables), salvo ponerse a sí misma en las que crea.
--     Sus horas: solo las suyas, y nunca en el futuro.
--   · Admin y Jefe Dpto.: todo, incluida ⚙️ Opciones (estados, etiquetas, personas, avisos…).
-- =====================================================================

-- ---------- quién creó cada proyecto / tarea (para poder borrar lo propio) ----------
alter table tareas add column if not exists creado_por text default pe_email();
alter table listas add column if not exists creado_por text default pe_email();

-- ---------- ¿quién llama? (el servicio y pg_cron no son personas: pasan) ----------
create or replace function pe_sistema() returns boolean language sql stable set search_path = public as $$
  select coalesce(auth.role(), '') not in ('authenticated', 'anon')
$$;
create or replace function pe_jefe_o_sistema() returns boolean language sql stable security definer set search_path = public as $$
  select pe_sistema() or pe_es_jefe()
$$;

-- al borrar una tarea propia (o ya borrada) se pueden borrar sus incidencias y adjuntos
create or replace function pe_tarea_borrable(p_id text) returns boolean language sql stable security definer set search_path = public as $$
  select pe_activo() and (not exists (select 1 from tareas t where t.id = p_id)
                          or exists (select 1 from tareas t where t.id = p_id and coalesce(t.creado_por, '') <> '' and t.creado_por = pe_email()))
$$;

-- ---------- lectura: todo para las personas activas ----------
do $$
declare t text;
begin
  foreach t in array array['tareas','archivo','listas','tableros','fases','etiquetas','personas','registros','adjuntos','incidencias','avisos','config'] loop
    execute format('drop policy if exists pe_leer on %I', t);
    execute format('create policy pe_leer on %I for select to authenticated using (pe_activo())', t);
  end loop;
end $$;

-- ---------- escritura ----------
-- tablas que cualquiera activo puede crear y cambiar; borrar, según la tabla
do $$
declare t text;
begin
  foreach t in array array['tareas','archivo','listas','tableros','fases','etiquetas','personas','registros','adjuntos','incidencias','avisos','config'] loop
    execute format('drop policy if exists pe_crear on %I', t);
    execute format('drop policy if exists pe_cambiar on %I', t);
    execute format('drop policy if exists pe_borrar on %I', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;
end $$;

-- Tareas y proyectos: crear y cambiar, cualquiera; borrar, el jefe o quien lo creó
create policy pe_crear   on tareas for insert to authenticated with check (pe_activo());
create policy pe_cambiar on tareas for update to authenticated using (pe_activo()) with check (pe_activo());
create policy pe_borrar  on tareas for delete to authenticated using (pe_es_jefe() or (pe_activo() and coalesce(creado_por, '') <> '' and creado_por = pe_email()));
create policy pe_crear   on listas for insert to authenticated with check (pe_activo());
create policy pe_cambiar on listas for update to authenticated using (pe_activo()) with check (pe_activo());
create policy pe_borrar  on listas for delete to authenticated using (pe_es_jefe() or (pe_activo() and coalesce(creado_por, '') <> '' and creado_por = pe_email()));

-- Horas: cada uno las suyas; el jefe, las de todos
create policy pe_crear   on registros for insert to authenticated with check (pe_es_jefe() or (pe_activo() and lower(trim(email)) = pe_email()));
create policy pe_cambiar on registros for update to authenticated using (pe_es_jefe() or (pe_activo() and lower(trim(email)) = pe_email()))
                                                           with check (pe_es_jefe() or (pe_activo() and lower(trim(email)) = pe_email()));
create policy pe_borrar  on registros for delete to authenticated using (pe_es_jefe());

-- Incidencias y adjuntos: cualquiera los crea; resolver y borrar, el jefe
create policy pe_crear   on incidencias for insert to authenticated with check (pe_activo());
create policy pe_cambiar on incidencias for update to authenticated using (pe_activo()) with check (pe_activo());
create policy pe_borrar  on incidencias for delete to authenticated using (pe_es_jefe() or pe_tarea_borrable(tarea_id));
create policy pe_crear   on adjuntos for insert to authenticated with check (pe_activo());
create policy pe_cambiar on adjuntos for update to authenticated using (pe_es_jefe()) with check (pe_es_jefe());
create policy pe_borrar  on adjuntos for delete to authenticated using (pe_es_jefe() or pe_tarea_borrable(tarea_id));

-- Etiquetas: al poner una nueva en una tarea se da de alta sola; cambiarlas, el jefe
create policy pe_crear   on etiquetas for insert to authenticated with check (pe_activo());
create policy pe_cambiar on etiquetas for update to authenticated using (pe_es_jefe()) with check (pe_es_jefe());
create policy pe_borrar  on etiquetas for delete to authenticated using (pe_es_jefe());

-- ⚙️ Opciones y archivo: solo el jefe
do $$
declare t text;
begin
  foreach t in array array['tableros','fases','personas','config','archivo','avisos'] loop
    execute format('create policy pe_crear on %I for insert to authenticated with check (pe_es_jefe())', t);
    execute format('create policy pe_cambiar on %I for update to authenticated using (pe_es_jefe()) with check (pe_es_jefe())', t);
    execute format('create policy pe_borrar on %I for delete to authenticated using (pe_es_jefe())', t);
  end loop;
end $$;

-- ---------- guardas: lo que las reglas por fila no pueden mirar ----------
-- Tareas: sin jefe no se asigna a nadie (solo a uno mismo al crear) ni se tocan las tareas generales
create or replace function pe_guarda_tareas() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.creado_por := case when pe_sistema() then new.creado_por else pe_email() end;
    if exists (select 1 from tareas x where x.id = new.id) then return new; end if;   -- upsert de una que ya existe: lo mira el UPDATE
  else
    new.creado_por := old.creado_por;
  end if;
  if pe_jefe_o_sistema() then return new; end if;
  if tg_op = 'INSERT' then
    if cardinality(coalesce(new.responsables, '{}')) > 0 and not (new.responsables <@ array[pe_email()]) then
      raise exception 'Solo el Admin o el Jefe Dpto. pueden asignar tareas';
    end if;
    if new.origen = 'qr_general' then raise exception 'Las tareas generales solo las crea el Admin o el Jefe Dpto.'; end if;
  else
    if coalesce(new.responsables, '{}') is distinct from coalesce(old.responsables, '{}') then
      raise exception 'Solo el Admin o el Jefe Dpto. pueden asignar tareas';
    end if;
    if old.origen = 'qr_general' or new.origen = 'qr_general' then raise exception 'Las tareas generales solo las cambia el Admin o el Jefe Dpto.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists pe_guarda on tareas;
create trigger pe_guarda before insert or update on tareas for each row execute function pe_guarda_tareas();

-- Proyectos: quién lo creó no cambia; el conjunto de estados lo elige el jefe
create or replace function pe_guarda_listas() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.creado_por := case when pe_sistema() then new.creado_por else pe_email() end;
    if exists (select 1 from listas x where x.id = new.id) then return new; end if;
    if not pe_jefe_o_sistema() and coalesce(new.tablero, '') <> '' and coalesce(new.padre, '') = '' then
      raise exception 'El conjunto de estados de un proyecto lo elige el Admin o el Jefe Dpto.';
    end if;
  else
    new.creado_por := old.creado_por;
    if not pe_jefe_o_sistema() and coalesce(new.tablero, '') is distinct from coalesce(old.tablero, '') then
      raise exception 'El conjunto de estados de un proyecto lo elige el Admin o el Jefe Dpto.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists pe_guarda on listas;
create trigger pe_guarda before insert or update on listas for each row execute function pe_guarda_listas();

-- Horas: sin jefe, nada en el futuro, ni más minutos de los que caben, ni cambiar cuándo empezó o de quién es
create or replace function pe_guarda_registros() returns trigger language plpgsql security definer set search_path = public as $$
declare tope int;
begin
  if pe_jefe_o_sistema() then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from registros x where x.id = new.id) then return new; end if;
  if tg_op = 'UPDATE' and (new.email is distinct from old.email or new.inicio is distinct from old.inicio or new.tarea_id is distinct from old.tarea_id
                           or new.lote is distinct from old.lote) then
    raise exception 'Solo el Admin o el Jefe Dpto. pueden corregir horas';
  end if;
  if tg_op = 'UPDATE' and old.fin is not null and (new.fin is distinct from old.fin or new.minutos is distinct from old.minutos) then
    raise exception 'Solo el Admin o el Jefe Dpto. pueden corregir horas';
  end if;
  if new.inicio > pe_ahora() + interval '10 minutes' or new.fin > pe_ahora() + interval '10 minutes' then
    raise exception 'No puedes apuntar horas que aún no has trabajado';
  end if;
  if new.fin is not null then
    if new.fin < new.inicio then raise exception 'El fin es anterior al inicio'; end if;
    tope := ceil(extract(epoch from (new.fin - new.inicio)) / 60.0)::int + 1;
    if coalesce(new.minutos, 0) > tope or coalesce(new.minutos, 0) < 0 then raise exception 'Minutos no válidos'; end if;
  elsif tg_op = 'INSERT' and new.inicio < pe_ahora() - interval '10 minutes' then
    raise exception 'El cronómetro empieza ahora';
  end if;
  if tg_op = 'INSERT' then new.revisar := false; end if;
  return new;
end $$;
drop trigger if exists pe_guarda on registros;
create trigger pe_guarda before insert or update on registros for each row execute function pe_guarda_registros();

-- Incidencias: resolver o reabrir, el jefe
create or replace function pe_guarda_incidencias() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if pe_jefe_o_sistema() then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from incidencias x where x.id = new.id) then return new; end if;
  if tg_op = 'INSERT' then
    if new.estado = 'resuelta' then raise exception 'Solo el Admin o el Jefe Dpto. resuelven incidencias'; end if;
  elsif new.estado is distinct from old.estado or new.resuelta is distinct from old.resuelta
        or new.resuelta_por is distinct from old.resuelta_por or new.solucion is distinct from old.solucion then
    raise exception 'Solo el Admin o el Jefe Dpto. resuelven incidencias';
  end if;
  return new;
end $$;
drop trigger if exists pe_guarda on incidencias;
create trigger pe_guarda before insert or update on incidencias for each row execute function pe_guarda_incidencias();

-- ---------- cola de correos (los envía el ayudante de Apps Script) ----------
create table if not exists cola_correos (
  id bigint generated always as identity primary key,
  para text not null,
  asunto text not null,
  html text not null,
  creado timestamp not null default pe_ahora(),
  pedido_por text default pe_email(),
  enviado timestamp,
  error text
);
alter table cola_correos enable row level security;
grant insert on cola_correos to authenticated;
drop policy if exists pe_crear on cola_correos;
create policy pe_crear on cola_correos for insert to authenticated with check (pe_es_jefe());
grant all on cola_correos to service_role;

-- ---------- cronómetros: cerrar los vencidos de cualquiera (lo llama la web al abrir y pg_cron) ----------
create or replace function pe_cerrar_vencidos_sis() returns integer language plpgsql security definer set search_path = public as $$
declare r registros; ahora timestamp := pe_ahora(); hp text; corte timestamp; n int := 0;
begin
  hp := pe_cfg('HoraParadaAuto', '19:00');
  if hp !~ '^\d{1,2}:\d{2}' then hp := '19:00'; end if;
  for r in select * from registros where fin is null loop
    corte := r.inicio::date + (substring(hp from '^\d{1,2}:\d{2}') || ':00')::time;
    if r.inicio < corte and ahora >= corte then perform pe_cerrar_reg(r.id, corte, 'auto'); n := n + 1;
    elsif r.inicio >= corte and r.inicio::date < ahora::date then perform pe_cerrar_reg(r.id, r.inicio, 'auto'); n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function pe_cerrar_vencidos_sis() from public, anon, authenticated;
create or replace function pe_cerrar_vencidos() returns integer language plpgsql security definer set search_path = public as $$
begin
  if not pe_activo() and not pe_sistema() then return 0; end if;
  return pe_cerrar_vencidos_sis();
end $$;

-- ---------- archivo automático: hechas de hace más de «meses_archivo» meses (0 = nunca) ----------
create or replace function pe_archivar_antiguas() returns integer language plpgsql security definer set search_path = public as $$
declare meses int; corte date; n int;
begin
  meses := coalesce(nullif(regexp_replace(pe_cfg('meses_archivo', '3'), '\D', '', 'g'), '')::int, 3);
  if meses <= 0 then return 0; end if;
  corte := (pe_ahora() - make_interval(months => meses))::date;
  create temp table _fuera on commit drop as
    select t.id from tareas t
     where t.estado = 'hecha' and t.completada is not null and t.completada::date < corte
       and (coalesce(t.padre, '') = '' or not exists (select 1 from tareas m where m.id = t.padre));
  insert into _fuera select s.id from tareas s where s.padre in (select id from _fuera) and s.id not in (select id from _fuera);
  insert into archivo (id, padre, titulo, notas, enlace, prioridad, estado, etiquetas, fecha, orden, creada, actualizada, completada,
                       origen, origen_id, fase, tablero, lista, responsables, prevista, incidencias, produccion, inicio, depende, archivada)
    select id, padre, titulo, notas, enlace, prioridad, estado, etiquetas, fecha, orden, creada, actualizada, completada,
           origen, origen_id, fase, tablero, lista, responsables, prevista, incidencias, produccion, inicio, depende, pe_ahora()
      from tareas where id in (select id from _fuera) order by pos
    on conflict (id) do nothing;
  delete from tareas where id in (select id from _fuera);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function pe_archivar_antiguas() from public, anon, authenticated;

-- ---------- tiempo real: la web se entera de lo que cambian los demás ----------
do $$
declare t text;
begin
  foreach t in array array['listas','tableros','fases','etiquetas','personas','adjuntos','config','archivo','avisos'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table %I', t);
    end if;
  end loop;
end $$;

-- ---------- adjuntos nuevos: cajón «adjuntos» de Storage ----------
insert into storage.buckets (id, name, public, file_size_limit) values ('adjuntos', 'adjuntos', true, 26214400)
  on conflict (id) do update set public = true, file_size_limit = 26214400;
drop policy if exists pe_adj_subir on storage.objects;
drop policy if exists pe_adj_borrar on storage.objects;
create policy pe_adj_subir on storage.objects for insert to authenticated with check (bucket_id = 'adjuntos' and pe_activo());
create policy pe_adj_borrar on storage.objects for delete to authenticated using (bucket_id = 'adjuntos' and pe_es_jefe());
