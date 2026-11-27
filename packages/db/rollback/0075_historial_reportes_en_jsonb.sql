-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0075. Conserva cada entrada con su identificador,
-- actor, detalle y fecha, incluidas las escritas después de 0075.
begin;
lock table autenticacion.usuarios in access exclusive mode;
lock table dominio.reportes in access exclusive mode;

drop trigger usuarios_historial_reportes_anonimizado on autenticacion.usuarios;
drop trigger reportes_historial_protegido on dominio.reportes;
drop function dominio.anonimizar_historial_reportes();
drop function dominio.proteger_historial_reporte();

create table dominio.historial_reportes (
  id uuid primary key,
  reporte_id uuid not null references dominio.reportes(id) on delete cascade,
  actor_id uuid references autenticacion.usuarios(id) on delete set null,
  accion text not null check (accion in ('created', 'assigned', 'status_changed', 'replied')),
  detalle jsonb not null default '{}'::jsonb,
  registrado_en timestamptz not null default now()
);
create index historial_reportes_reporte on dominio.historial_reportes (reporte_id, registrado_en);
create index historial_reportes_actor on dominio.historial_reportes (actor_id)
  where actor_id is not null;
-- Antes de 0075 la tabla tenía además los permisos por defecto del esquema.
grant select, insert, update, delete on dominio.historial_reportes to notesia_app;

insert into dominio.historial_reportes (id, reporte_id, actor_id, accion, detalle, registrado_en)
select (entry ->> 'id')::uuid, r.id, (entry ->> 'actorId')::uuid, entry ->> 'action',
  entry -> 'detail', (entry ->> 'recordedAt')::timestamptz
from dominio.reportes r
cross join lateral jsonb_array_elements(r.historial) as entry;

drop index dominio.reportes_historial_actor;
alter table dominio.reportes drop column historial;
grant delete on dominio.reportes to notesia_app;

delete from public.migraciones where version = '0075_historial_reportes_en_jsonb.sql';
commit;
