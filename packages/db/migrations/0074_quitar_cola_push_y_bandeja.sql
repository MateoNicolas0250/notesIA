-- Retira envios_push y bandeja_salida: el envío push pasa a la propia notificación.
-- - Cada aviso se envía a todos los teléfonos del estudiante y basta un éxito para terminarlo.
--   Como antes, el aviso que no se encoló al crearse (push apagado o sin teléfono reciente) no
--   sale nunca: envio_estado queda en NULL.
-- - Solo vuelve a salir lo que seguía pendiente. Un aviso con algún envío ya hecho o descartado
--   queda terminado; si todos agotaron sus intentos, queda agotado; sin envíos, no sale.
-- - Si queda pendiente, conserva la programación y la traza del primer envío pendiente y los
--   intentos del que menos llevaba. Con solo envíos a medias, se reserva hasta que venza el
--   último arrendamiento.
-- - Los eventos pendientes de la bandeja de salida crean su aviso «Plan aplicado», como lo hacía
--   el worker. Solo salen como push los de las últimas 24 horas. Desde ahora no se crean más
--   avisos plan_applied; los que existen se conservan y se siguen mostrando.
-- - Lo demás que guardaban las dos tablas queda solo en el respaldo.
-- Bloqueo en el orden en que escribe la aplicación (el plan y su evento; el aviso, el teléfono y
-- su envío). Sin él, un evento o un envío sin confirmar quedaría fuera del traspaso y se perdería
-- o se repetiría. Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table dominio.planes, dominio.bandeja_salida, dominio.notificaciones,
  dominio.dispositivos_push, dominio.envios_push in access exclusive mode;

alter table dominio.notificaciones
  add column envio_estado text,
  add column envio_intentos integer not null default 0,
  add column envio_disponible_en timestamptz,
  add column envio_arrendado_hasta timestamptz,
  add column enviado_en timestamptz,
  add column traza_id char(32),
  add column span_origen_id char(16),
  add constraint notificaciones_envio_estado_check
    check (envio_estado in ('pending', 'sending', 'done', 'dead')),
  add constraint notificaciones_envio_intentos_check check (envio_intentos >= 0),
  add constraint notificaciones_envio_ck
    check (envio_estado is null or envio_disponible_en is not null),
  add constraint notificaciones_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  );

-- Avisos que la bandeja de salida aún no había creado.
with event as (
  select o.id, o.usuario_id, o.plan_id, o.traza_id, o.span_origen_id,
    o.creado_en >= now() - interval '1 day' and prefs.push_habilitado and exists (
      select 1 from dominio.dispositivos_push device
      where device.usuario_id = o.usuario_id
        and device.actualizado_en >= now() - interval '30 days'
    ) as push
  from dominio.bandeja_salida o
  join dominio.preferencias_usuario prefs
    on prefs.usuario_id = o.usuario_id and prefs.notificaciones_habilitadas
  where o.estado = 'pending'
)
insert into dominio.notificaciones
  (id, usuario_id, evento_salida_id, tipo, plan_id, envio_estado, envio_disponible_en,
   traza_id, span_origen_id)
select gen_random_uuid(), usuario_id, id, 'plan_applied', plan_id,
  case when push then 'pending' end, case when push then now() end, traza_id, span_origen_id
from event
on conflict (evento_salida_id) do nothing;

-- Los envíos de cada aviso (uno por teléfono) quedan en uno solo.
with merged as (
  select notificacion_id,
    case
      when bool_or(estado = 'done') then 'done'
      when bool_or(estado = 'pending') then 'pending'
      when bool_or(estado = 'sending') then 'sending'
      else 'dead'
    end as state,
    max(intentos) as most_attempts,
    min(intentos) filter (where estado in ('pending', 'sending')) as open_attempts,
    max(arrendado_hasta) filter (where estado = 'sending') as lease,
    min(enviado_en) as sent_at
  from dominio.envios_push
  group by notificacion_id
), leading_job as (
  select distinct on (job.notificacion_id)
    job.notificacion_id, job.disponible_en, job.traza_id, job.span_origen_id
  from dominio.envios_push job
  join merged on merged.notificacion_id = job.notificacion_id and merged.state = job.estado
  order by job.notificacion_id, job.disponible_en, job.id
)
update dominio.notificaciones n set
  envio_estado = merged.state,
  envio_intentos = case
    when merged.state in ('pending', 'sending') then merged.open_attempts
    else merged.most_attempts
  end,
  envio_disponible_en = leading_job.disponible_en,
  envio_arrendado_hasta = case when merged.state = 'sending' then merged.lease end,
  enviado_en = merged.sent_at,
  traza_id = leading_job.traza_id,
  span_origen_id = leading_job.span_origen_id
from merged
join leading_job using (notificacion_id)
where n.id = merged.notificacion_id;

alter table dominio.notificaciones drop constraint notificaciones_forma_ck;
alter table dominio.notificaciones drop column evento_salida_id;
alter table dominio.notificaciones add constraint notificaciones_forma_ck check (
  (tipo = 'plan_applied' and plan_id is not null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'deadline_reminder' and plan_id is null
    and actividad_id is not null and bloque_id is null and referencia_en is not null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'block_reminder' and plan_id is not null
    and actividad_id is not null and bloque_id is not null and referencia_en is not null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'risk_alert' and plan_id is not null
    and actividad_id is not null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'report_updated' and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is not null and anuncio_id is null)
  or (tipo = 'announcement' and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is not null)
);

-- La usan el worker (lo que toca enviar) y la salud del sistema (también lo agotado).
create index notificaciones_envios on dominio.notificaciones (envio_disponible_en, id)
  where envio_estado in ('pending', 'sending', 'dead');

drop table dominio.envios_push;
drop table dominio.bandeja_salida;
