-- Retira roles_usuario y solicitudes_eliminacion: el rol y la solicitud de eliminación pasan a
-- columnas de autenticacion.usuarios.
-- - Se conservan la versión y las fechas del rol; la de asignación sigue invalidando las
--   sesiones de administración sin un segundo factor reciente. Sin rol: null y versión 0.
-- - La solicitud está completa o no existe.
-- - Better Auth no declara estas columnas, así que ni las lee ni las escribe.
-- - Copiar no cambia actualizado_en ni la versión del estado de la cuenta.
-- Sin el bloqueo, un cambio de rol o una cancelación sin confirmar quedarían fuera de la copia
-- y se perderían. Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in access exclusive mode;
lock table autenticacion.roles_usuario, dominio.solicitudes_eliminacion
  in access exclusive mode;

alter table autenticacion.usuarios
  add column rol text,
  add column rol_version integer not null default 0,
  add column rol_asignado_en timestamptz,
  add column rol_actualizado_en timestamptz,
  add column eliminacion_estado text,
  add column eliminacion_motivo_bloqueo text,
  add column eliminacion_politica_hash bytea,
  add column eliminacion_solicitada_en timestamptz,
  add column eliminacion_ejecutar_en timestamptz;

update autenticacion.usuarios u set rol = r.rol, rol_version = r.version,
  rol_asignado_en = r.asignado_en, rol_actualizado_en = r.actualizado_en
from autenticacion.roles_usuario r
where r.usuario_id = u.id;

update autenticacion.usuarios u set eliminacion_estado = s.estado,
  eliminacion_motivo_bloqueo = s.motivo_bloqueo, eliminacion_politica_hash = s.politica_hash,
  eliminacion_solicitada_en = s.solicitada_en, eliminacion_ejecutar_en = s.ejecutar_en
from dominio.solicitudes_eliminacion s
where s.usuario_id = u.id;

drop table autenticacion.roles_usuario, dominio.solicitudes_eliminacion;

alter table autenticacion.usuarios
  add constraint usuarios_rol_check check (rol in ('admin', 'support')),
  add constraint usuarios_rol_ck check (
    (rol is null and rol_version = 0
      and num_nulls(rol_asignado_en, rol_actualizado_en) = 2)
    or (rol is not null and rol_version > 0
      and num_nulls(rol_asignado_en, rol_actualizado_en) = 0)),
  add constraint usuarios_eliminacion_estado_check
    check (eliminacion_estado in ('pending', 'blocked')),
  add constraint usuarios_eliminacion_motivo_check
    check (eliminacion_motivo_bloqueo in ('last_admin', 'policy_mismatch')),
  add constraint usuarios_eliminacion_hash_check
    check (octet_length(eliminacion_politica_hash) = 32),
  add constraint usuarios_eliminacion_fechas_check
    check (eliminacion_ejecutar_en > eliminacion_solicitada_en),
  add constraint usuarios_eliminacion_ck check (
    (eliminacion_estado is null
      and num_nulls(eliminacion_motivo_bloqueo, eliminacion_politica_hash,
        eliminacion_solicitada_en, eliminacion_ejecutar_en) = 4)
    or (eliminacion_estado is not null
      and num_nulls(eliminacion_politica_hash, eliminacion_solicitada_en,
        eliminacion_ejecutar_en) = 0
      and (eliminacion_estado = 'blocked') = (eliminacion_motivo_bloqueo is not null)));

-- Personal del panel, en el orden en que se lista.
create index usuarios_personal_idx on autenticacion.usuarios (rol_asignado_en desc, id desc)
  where rol is not null;
create index usuarios_eliminacion_pendiente_idx on autenticacion.usuarios
  (eliminacion_ejecutar_en, id) where eliminacion_estado = 'pending';
