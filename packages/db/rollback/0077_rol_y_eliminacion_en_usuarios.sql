-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0077. Conserva cada rol y cada solicitud con sus
-- valores actuales. La versión de un rol quitado después de 0077 vuelve a empezar en 1.
begin;
lock table autenticacion.usuarios in access exclusive mode;

create table autenticacion.roles_usuario (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  rol text not null check (rol in ('admin', 'support')),
  asignado_en timestamptz not null default now()
);
alter table autenticacion.roles_usuario
  add column version integer not null default 1 check (version > 0),
  add column actualizado_en timestamptz not null default now();
grant select, insert, update, delete on autenticacion.roles_usuario to notesia_app;

create table dominio.solicitudes_eliminacion (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  estado text not null default 'pending' check (estado in ('pending', 'blocked')),
  motivo_bloqueo text check (motivo_bloqueo in ('last_admin', 'policy_mismatch')),
  politica_hash bytea not null check (octet_length(politica_hash) = 32),
  solicitada_en timestamptz not null,
  ejecutar_en timestamptz not null,
  check (ejecutar_en > solicitada_en),
  check ((estado = 'pending' and motivo_bloqueo is null)
    or (estado = 'blocked' and motivo_bloqueo is not null))
);
create index solicitudes_eliminacion_pendientes_idx on dominio.solicitudes_eliminacion
  (ejecutar_en, usuario_id) where estado = 'pending';
grant select, insert, update, delete on dominio.solicitudes_eliminacion to notesia_app;

insert into autenticacion.roles_usuario (usuario_id, rol, asignado_en, version, actualizado_en)
select id, rol, rol_asignado_en, rol_version, rol_actualizado_en
from autenticacion.usuarios where rol is not null;
insert into dominio.solicitudes_eliminacion
  (usuario_id, estado, motivo_bloqueo, politica_hash, solicitada_en, ejecutar_en)
select id, eliminacion_estado, eliminacion_motivo_bloqueo, eliminacion_politica_hash,
  eliminacion_solicitada_en, eliminacion_ejecutar_en
from autenticacion.usuarios where eliminacion_estado is not null;

drop index autenticacion.usuarios_personal_idx;
drop index autenticacion.usuarios_eliminacion_pendiente_idx;
alter table autenticacion.usuarios
  drop constraint usuarios_rol_ck,
  drop constraint usuarios_eliminacion_ck,
  drop constraint usuarios_eliminacion_fechas_check,
  drop column rol,
  drop column rol_version,
  drop column rol_asignado_en,
  drop column rol_actualizado_en,
  drop column eliminacion_estado,
  drop column eliminacion_motivo_bloqueo,
  drop column eliminacion_politica_hash,
  drop column eliminacion_solicitada_en,
  drop column eliminacion_ejecutar_en;

delete from public.migraciones where version = '0077_rol_y_eliminacion_en_usuarios.sql';
commit;
