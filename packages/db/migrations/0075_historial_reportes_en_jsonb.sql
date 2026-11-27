-- Retira historial_reportes: el historial de cada reporte pasa a dominio.reportes.historial,
-- un arreglo JSONB en el mismo orden en que se leía (fecha y, en empate, identificador).
-- - Cada entrada es {id, action, actorId, detail, recordedAt}, con la fecha en UTC y
--   microsegundos. actorId es un dato interno: nunca se devuelve al estudiante.
-- - El historial es una bitácora: la base solo admite agregar entradas. La única excepción es
--   dejar en null el actor de una cuenta que ya no existe, como hacía ON DELETE SET NULL.
-- - Como la aplicación ya no puede reescribirlo, tampoco puede borrar el reporte entero; el
--   borrado en cascada al eliminar la cuenta sigue funcionando.
-- Se bloquea en el orden en que escribe la aplicación (la cuenta, el reporte y su historial).
-- Sin él, borrar una cuenta mientras se migra podría cruzarse, y responder un reporte podría
-- perder su entrada. Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in share row exclusive mode;
lock table dominio.reportes in access exclusive mode;
lock table dominio.historial_reportes in access exclusive mode;

alter table dominio.reportes
  add column historial jsonb not null default '[]'::jsonb,
  add constraint reportes_historial_ck check (jsonb_typeof(historial) = 'array');

update dominio.reportes r set historial = previous.entries
from (
  select reporte_id, jsonb_agg(jsonb_build_object(
      'id', id, 'action', accion, 'actorId', actor_id, 'detail', detalle,
      'recordedAt', to_char(registrado_en at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) order by registrado_en, id) as entries
  from dominio.historial_reportes
  group by reporte_id
) previous
where previous.reporte_id = r.id;

drop table dominio.historial_reportes;

-- Para encontrar al borrar una cuenta los reportes en los que actuó.
create index reportes_historial_actor on dominio.reportes using gin (historial jsonb_path_ops);

create function dominio.proteger_historial_reporte() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  previous jsonb := '[]'::jsonb;
  place integer;
  entry jsonb;
  former jsonb;
begin
  if tg_op = 'UPDATE' then previous := old.historial; end if;
  -- Un valor que no es un arreglo lo rechaza reportes_historial_ck.
  if jsonb_typeof(new.historial) is distinct from 'array' then return new; end if;
  if jsonb_array_length(new.historial) < jsonb_array_length(previous) then
    raise exception 'El historial de un reporte solo admite entradas nuevas'
      using errcode = 'check_violation';
  end if;
  for place in 0 .. jsonb_array_length(new.historial) - 1 loop
    entry := new.historial -> place;
    if place < jsonb_array_length(previous) then
      former := previous -> place;
      continue when entry = former;
      if entry = jsonb_set(former, '{actorId}', 'null')
        and not exists (
          select 1 from autenticacion.usuarios where id = (former ->> 'actorId')::uuid
        ) then
        continue;
      end if;
      raise exception 'El historial de un reporte solo admite entradas nuevas'
        using errcode = 'check_violation';
    end if;
    if (
      jsonb_typeof(entry) = 'object'
      and entry ?& array['id', 'action', 'actorId', 'detail', 'recordedAt']
      and entry - array['id', 'action', 'actorId', 'detail', 'recordedAt'] = '{}'::jsonb
      and jsonb_typeof(entry -> 'id') = 'string'
      and entry ->> 'action' in ('created', 'assigned', 'status_changed', 'replied')
      and jsonb_typeof(entry -> 'detail') = 'object'
      and entry ->> 'recordedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$'
      -- En su forma canónica: así la anonimización siempre lo encuentra.
      and (jsonb_typeof(entry -> 'actorId') = 'null'
        or entry ->> 'actorId' ~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    ) is not true then
      raise exception 'Entrada de historial no válida' using errcode = 'check_violation';
    end if;
    if entry ->> 'actorId' is not null then
      -- Como una clave foránea: quien actúa existe y no se borra hasta confirmar la entrada.
      perform 1 from autenticacion.usuarios
        where id = (entry ->> 'actorId')::uuid for key share;
      if not found then
        raise exception 'La cuenta que actúa en el historial no existe'
          using errcode = 'foreign_key_violation';
      end if;
    end if;
  end loop;
  return new;
end;
$$;

create trigger reportes_historial_protegido
  before insert or update of historial on dominio.reportes
  for each row execute function dominio.proteger_historial_reporte();

create function dominio.anonimizar_historial_reportes() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update dominio.reportes r set historial = (
    select jsonb_agg(
      case when item.entry ->> 'actorId' = old.id::text
        then jsonb_set(item.entry, '{actorId}', 'null') else item.entry end
      order by item.place)
    from jsonb_array_elements(r.historial) with ordinality as item(entry, place)
  )
  where r.historial @> jsonb_build_array(jsonb_build_object('actorId', old.id));
  return null;
end;
$$;
revoke all on function dominio.anonimizar_historial_reportes() from public;

create trigger usuarios_historial_reportes_anonimizado
  after delete on autenticacion.usuarios
  for each row execute function dominio.anonimizar_historial_reportes();

revoke delete on dominio.reportes from notesia_app;
