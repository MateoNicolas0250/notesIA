-- Retira perfiles_usuario, revisiones_planificacion, planificacion_automatica y
-- preferencias_avisos: las tres primeras pasan a columnas de autenticacion.usuarios y la última
-- a dominio.preferencias_usuario.
-- - El nombre y el avatar quedan una sola vez, en la cuenta. avatar deja de ser el transporte del
--   registro: es obligatorio y tiene valor predeterminado.
-- - El perfil, las preferencias y las preferencias de avisos conservan cada una su versión y sus
--   fechas, para que guardar una no provoque conflictos en las otras.
-- - La revisión de planificación avanza al cambiar la zona horaria (antes, con cualquier cambio
--   del perfil) y con lo mismo que antes en el resto. Avanzarla no cambia actualizado_en.
-- - El estado del planificador automático está completo o ausente (cuenta sin intentos).
-- - Better Auth solo declara el avatar: ni lee ni escribe las demás columnas nuevas.
-- - Cada cuenta nueva sigue recibiendo su fila de preferencias (trigger de 0014).
-- - Copiar no cambia ninguna fecha ni versión.
-- Se bloquea en el orden en que escribe la aplicación: la cuenta (como al borrarla), las
-- preferencias y el perfil, y después la revisión y el estado del planificador. Sin cada bloqueo,
-- un cambio sin confirmar quedaría fuera de la copia y se perdería al borrar su tabla.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in access exclusive mode;
lock table dominio.preferencias_usuario, dominio.preferencias_avisos, dominio.perfiles_usuario,
  dominio.revisiones_planificacion, dominio.planificacion_automatica in access exclusive mode;

-- Antes de copiar: si no, escribir el nombre en la cuenta subiría la versión del perfil.
drop trigger usuarios_nombre_sincronizado on autenticacion.usuarios;
drop trigger usuarios_perfil_creado on autenticacion.usuarios;
drop trigger usuarios_preferencias_avisos_creadas on autenticacion.usuarios;

alter table autenticacion.usuarios
  add column idioma text not null default 'es',
  add column zona_horaria text not null default 'Etc/UTC',
  add column configuracion_inicial_en timestamptz,
  add column perfil_version integer not null default 1,
  add column perfil_creado_en timestamptz not null default now(),
  add column perfil_actualizado_en timestamptz not null default now(),
  add column revision_planificacion bigint not null default 0,
  add column plan_automatico_revision bigint,
  add column plan_automatico_fecha date,
  add column plan_automatico_intentado_en timestamptz;

-- Toda cuenta tiene su fila de preferencias. Antes de copiar la revisión, que avanzaría.
insert into dominio.preferencias_usuario (usuario_id)
  select id from autenticacion.usuarios on conflict do nothing;

-- El perfil era la fuente de verdad del nombre y del avatar.
update autenticacion.usuarios u set nombre = p.nombre, avatar = p.avatar, idioma = p.idioma,
  zona_horaria = p.zona_horaria, configuracion_inicial_en = p.configuracion_inicial_en,
  perfil_version = p.version, perfil_creado_en = p.creado_en,
  perfil_actualizado_en = p.actualizado_en
from dominio.perfiles_usuario p
where p.usuario_id = u.id;
update autenticacion.usuarios set avatar = 'avatar-coffee-cup'
where avatar is null or avatar !~ '^[a-z0-9-]{1,60}$';

update autenticacion.usuarios u set revision_planificacion = r.revision
from dominio.revisiones_planificacion r
where r.usuario_id = u.id;

update autenticacion.usuarios u set plan_automatico_revision = a.revision,
  plan_automatico_fecha = a.fecha, plan_automatico_intentado_en = a.intentado_en
from dominio.planificacion_automatica a
where a.usuario_id = u.id;

alter table autenticacion.usuarios
  alter column avatar set default 'avatar-coffee-cup',
  alter column avatar set not null,
  add constraint usuarios_avatar_ck check (avatar ~ '^[a-z0-9-]{1,60}$'),
  add constraint usuarios_idioma_ck check (idioma in ('es', 'en')),
  add constraint usuarios_perfil_version_ck check (perfil_version > 0),
  add constraint usuarios_revision_planificacion_ck check (revision_planificacion >= 0),
  add constraint usuarios_plan_automatico_ck check (
    num_nulls(plan_automatico_revision, plan_automatico_fecha,
      plan_automatico_intentado_en) in (0, 3));

alter table dominio.preferencias_usuario
  add column anticipacion_plazo_minutos integer not null default 1440
    constraint preferencias_usuario_anticipacion_plazo_ck
    check (anticipacion_plazo_minutos between 15 and 10080),
  add column anticipacion_bloque_minutos integer not null default 15
    constraint preferencias_usuario_anticipacion_bloque_ck
    check (anticipacion_bloque_minutos between 5 and 120),
  add column enfriamiento_riesgo_minutos integer not null default 1440
    constraint preferencias_usuario_enfriamiento_riesgo_ck
    check (enfriamiento_riesgo_minutos between 60 and 10080),
  add column avisos_version integer not null default 1
    constraint preferencias_usuario_avisos_version_ck check (avisos_version > 0),
  add column avisos_actualizado_en timestamptz not null default now();

-- Antes de crear el trigger del enfriamiento: copiar un enfriamiento menor no pide comprobar.
update dominio.preferencias_usuario p set
  anticipacion_plazo_minutos = n.anticipacion_plazo_minutos,
  anticipacion_bloque_minutos = n.anticipacion_bloque_minutos,
  enfriamiento_riesgo_minutos = n.enfriamiento_riesgo_minutos,
  avisos_version = n.version, avisos_actualizado_en = n.actualizado_en
from dominio.preferencias_avisos n
where n.usuario_id = p.usuario_id;

drop table dominio.perfiles_usuario, dominio.revisiones_planificacion,
  dominio.planificacion_automatica, dominio.preferencias_avisos;
drop function dominio.crear_perfil_usuario();
drop function dominio.sincronizar_nombre_desde_perfil();
drop function autenticacion.sincronizar_nombre_hacia_perfil();
drop function dominio.crear_preferencias_avisos();

-- La usan los triggers de actividades, horas ocupadas, horario de estudio y preferencias.
-- Actualizar la fila de la cuenta toma FOR NO KEY UPDATE: no detiene a quien solo la referencia.
create or replace function dominio.avanzar_revision_planificacion()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then return old; end if;
  update autenticacion.usuarios set revision_planificacion = revision_planificacion + 1
  where id = new.usuario_id;
  return new;
end;
$$;

-- En la propia cuenta basta cambiar la fila que se está guardando.
create function autenticacion.avanzar_revision_por_zona_horaria()
returns trigger language plpgsql as $$
begin
  new.revision_planificacion := old.revision_planificacion + 1;
  return new;
end;
$$;

create trigger usuarios_revision_planificacion
  before update on autenticacion.usuarios
  for each row when (old.zona_horaria is distinct from new.zona_horaria)
  execute function autenticacion.avanzar_revision_por_zona_horaria();

-- PostgreSQL dispara en orden alfabético. Como el de 0073 sobre esta tabla, este nombre va
-- después de preferencias_revision_planificacion_cambios: la cuenta se bloquea antes que el plan.
create trigger preferencias_usuario_comprobacion_riesgo_enfriamiento
  after update on dominio.preferencias_usuario
  for each row when (new.enfriamiento_riesgo_minutos < old.enfriamiento_riesgo_minutos)
  execute function dominio.pedir_comprobacion_riesgo();

-- Como las preferencias de avisos, las preferencias no se borran desde la aplicación; la
-- eliminación de la cuenta las borra en cascada.
revoke delete on dominio.preferencias_usuario from notesia_app;
