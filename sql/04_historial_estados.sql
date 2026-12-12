-- Historial de estados: cada vez que una tarea cambia de fase o de estado queda apuntado cuándo y quién.
-- Sirve para saber, con el tiempo, cuánto pasa cada tarea en cada fase y dónde se atascan.
-- Aplicado en Supabase como «historial_estados».

create table if not exists historial_estados (
  id bigint generated always as identity primary key,
  tarea_id text not null,
  fase text,
  estado text,
  desde timestamp not null default pe_ahora(),
  quien text,
  origen text                       -- 'inicial' (lo que había al empezar), 'alta' (tarea nueva o reabierta), 'cambio'
);
create index if not exists historial_estados_tarea on historial_estados (tarea_id, desde);

alter table historial_estados enable row level security;
drop policy if exists pe_leer on historial_estados;
create policy pe_leer on historial_estados for select to authenticated using (pe_activo());
grant select on historial_estados to authenticated;
grant select on historial_estados to service_role;
-- nadie escribe directamente: solo el disparador

create or replace function pe_apunta_estado() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.fase is distinct from old.fase or new.estado is distinct from old.estado then
    insert into historial_estados (tarea_id, fase, estado, desde, quien, origen)
    values (new.id, new.fase, new.estado, pe_ahora(), nullif(pe_email(), ''), case when tg_op = 'INSERT' then 'alta' else 'cambio' end);
  end if;
  return null;
end $$;
drop trigger if exists pe_historial on tareas;
create trigger pe_historial after insert or update of fase, estado on tareas for each row execute function pe_apunta_estado();

-- punto de partida: el estado de cada tarea hoy
insert into historial_estados (tarea_id, fase, estado, desde, origen)
select t.id, t.fase, t.estado, coalesce(case when t.estado = 'hecha' then t.completada end, t.actualizada, t.creada, pe_ahora()), 'inicial'
from tareas t
where not exists (select 1 from historial_estados h where h.tarea_id = t.id);
