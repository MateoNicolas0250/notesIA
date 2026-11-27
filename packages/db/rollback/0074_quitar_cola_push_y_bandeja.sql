-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0074.
-- - Repone un envío por teléfono reciente solo para los avisos que seguían pendientes, con sus
--   intentos y su programación; así el código anterior no vuelve a enviar nada terminado.
-- - Cada aviso «Plan aplicado» recupera un evento ya procesado, que el código anterior exige.
-- - El historial de envíos y eventos anterior a 0074 solo vuelve desde el respaldo.
begin;
lock table dominio.planes, dominio.notificaciones, dominio.dispositivos_push
  in access exclusive mode;

create table dominio.bandeja_salida (
  id bigint generated always as identity primary key,
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  tipo_evento text not null check (tipo_evento in ('plan.applied')),
  plan_id uuid not null,
  estado text not null default 'pending' check (estado in ('pending', 'done', 'dead')),
  intentos integer not null default 0 check (intentos >= 0),
  disponible_en timestamptz not null default now(),
  creado_en timestamptz not null default now(),
  procesado_en timestamptz,
  traza_id char(32),
  span_origen_id char(16),
  constraint bandeja_salida_plan_fk foreign key (usuario_id, plan_id)
    references dominio.planes(usuario_id, id) on delete cascade,
  constraint bandeja_salida_plan_evento_uq unique (usuario_id, tipo_evento, plan_id),
  constraint bandeja_salida_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  )
);
create index bandeja_salida_pendientes_idx on dominio.bandeja_salida
  (disponible_en, id) where estado = 'pending';
create index bandeja_salida_plan on dominio.bandeja_salida (usuario_id, plan_id);

alter table dominio.notificaciones
  add column evento_salida_id bigint unique references dominio.bandeja_salida(id)
    on delete cascade;
insert into dominio.bandeja_salida
  (usuario_id, tipo_evento, plan_id, estado, disponible_en, creado_en, procesado_en)
select usuario_id, 'plan.applied', plan_id, 'done', creada_en, creada_en, creada_en
from dominio.notificaciones where tipo = 'plan_applied';
update dominio.notificaciones n set evento_salida_id = o.id
from dominio.bandeja_salida o
where n.tipo = 'plan_applied' and o.usuario_id = n.usuario_id and o.plan_id = n.plan_id;

create table dominio.envios_push (
  id uuid primary key,
  usuario_id uuid not null,
  dispositivo_id uuid not null,
  notificacion_id uuid not null,
  estado text not null default 'pending' check (estado in ('pending','sending','done','dead')),
  intentos integer not null default 0 check (intentos >= 0),
  disponible_en timestamptz not null default now(),
  arrendado_hasta timestamptz,
  creado_en timestamptz not null default now(),
  enviado_en timestamptz,
  traza_id char(32),
  span_origen_id char(16),
  unique (notificacion_id, dispositivo_id),
  foreign key (usuario_id, dispositivo_id)
    references dominio.dispositivos_push(usuario_id, id) on delete cascade,
  foreign key (usuario_id, notificacion_id)
    references dominio.notificaciones(usuario_id, id) on delete cascade,
  constraint envios_push_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  )
);
create index envios_push_pendientes_idx on dominio.envios_push
  (disponible_en, id) where estado in ('pending','sending');
create index envios_push_terminados on dominio.envios_push (creado_en, id)
  where estado in ('done', 'dead');
create index envios_push_dispositivo on dominio.envios_push (usuario_id, dispositivo_id);
create index envios_push_notificacion on dominio.envios_push (usuario_id, notificacion_id);
insert into dominio.envios_push
  (id, usuario_id, dispositivo_id, notificacion_id, estado, intentos, disponible_en,
   arrendado_hasta, creado_en, traza_id, span_origen_id)
select gen_random_uuid(), n.usuario_id, device.id, n.id, n.envio_estado, n.envio_intentos,
  n.envio_disponible_en, n.envio_arrendado_hasta, n.creada_en, n.traza_id, n.span_origen_id
from dominio.notificaciones n
join dominio.dispositivos_push device on device.usuario_id = n.usuario_id
  and device.actualizado_en >= n.creada_en - interval '30 days'
where n.envio_estado in ('pending', 'sending');

grant select, insert, update, delete on dominio.bandeja_salida, dominio.envios_push
  to notesia_app;

drop index dominio.notificaciones_envios;
alter table dominio.notificaciones drop constraint notificaciones_forma_ck;
alter table dominio.notificaciones add constraint notificaciones_forma_ck check (
  (tipo = 'plan_applied' and evento_salida_id is not null and plan_id is not null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'deadline_reminder' and evento_salida_id is null and plan_id is null
    and actividad_id is not null and bloque_id is null and referencia_en is not null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'block_reminder' and evento_salida_id is null and plan_id is not null
    and actividad_id is not null and bloque_id is not null and referencia_en is not null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'risk_alert' and evento_salida_id is null and plan_id is not null
    and actividad_id is not null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'report_updated' and evento_salida_id is null and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is not null and anuncio_id is null)
  or (tipo = 'announcement' and evento_salida_id is null and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is not null)
);
alter table dominio.notificaciones
  drop column envio_estado,
  drop column envio_intentos,
  drop column envio_disponible_en,
  drop column envio_arrendado_hasta,
  drop column enviado_en,
  drop column traza_id,
  drop column span_origen_id;

delete from public.migraciones where version = '0074_quitar_cola_push_y_bandeja.sql';
commit;
