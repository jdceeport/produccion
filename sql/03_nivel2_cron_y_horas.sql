-- Nivel 2 (2): automatismos con pg_cron y horas más protegidas
-- Aplicado en Supabase como «nivel2_automatismos_cron» y «nivel2_horas_solo_ahora» y «nivel2_horas_manual_y_suyas».

-- Cronómetros que se quedan en marcha: los para Supabase cada 10 min; archivo nocturno (si meses_archivo > 0)
create extension if not exists pg_cron;
select cron.schedule('pe_parada_auto', '*/10 * * * *', 'select public.pe_cerrar_vencidos_sis()');
select cron.schedule('pe_archivo', '0 2 * * *', 'select public.pe_archivar_antiguas()');

-- Quien no es jefe apunta horas solo en tareas suyas: con el cronómetro (al parar, el fin es «ahora»,
-- con 10 minutos de margen por el reloj del móvil) o con «＋ Añadir horas» (origen manual, nunca en el futuro).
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
  if tg_op = 'INSERT' and not pe_es_mia(new.tarea_id) then
    raise exception 'Esa tarea no está asignada a ti';
  end if;
  if tg_op = 'INSERT' and new.fin is not null and coalesce(new.origen, '') <> 'manual' then
    raise exception 'Las horas ya cerradas solo se apuntan con «＋ Añadir horas»';
  end if;
  if new.inicio > pe_ahora() + interval '10 minutes' or new.fin > pe_ahora() + interval '10 minutes' then
    raise exception 'No puedes apuntar horas que aún no has trabajado';
  end if;
  if tg_op = 'UPDATE' and old.fin is null and new.fin is not null and new.fin < pe_ahora() - interval '10 minutes' then
    raise exception 'El cronómetro se para ahora. Para corregir la hora, pídeselo al Admin o al Jefe Dpto.';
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

-- Permisos de funciones (aplicado como «nivel2_permisos_funciones»)
-- la copia desde Apps Script (service_role) rellena creado_por con pe_email() y pasa por los disparadores
grant execute on function public.pe_email(), public.pe_ahora(), public.pe_activo(), public.pe_es_jefe(), public.pe_es_mia(text) to service_role;
-- la web comprueba al entrar quién eres (da error si no estás dado de alta en Personas)
grant execute on function public.pe_yo() to authenticated;
