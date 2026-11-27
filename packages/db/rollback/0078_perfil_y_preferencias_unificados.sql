-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0078. Conserva el perfil, la revisión, el estado
-- del planificador y las preferencias de avisos con sus valores actuales. Las cuentas sin
-- intentos del planificador no reciben fila, y todas reciben su revisión (también en 0).
begin;
lock table autenticacion.usuarios in access exclusive mode;
lock table dominio.preferencias_usuario in access exclusive mode;

drop trigger preferencias_usuario_comprobacion_riesgo_enfriamiento on dominio.preferencias_usuario;
drop trigger usuarios_revision_planificacion on autenticacion.usuarios;
drop function autenticacion.avanzar_revision_por_zona_horaria();

create table dominio.revisiones_planificacion (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
insert into dominio.revisiones_planificacion (usuario_id, revision)
select id, revision_planificacion from autenticacion.usuarios;

create or replace function dominio.avanzar_revision_planificacion()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then return old; end if;
  insert into dominio.revisiones_planificacion (usuario_id, revision)
    values (new.usuario_id, 1)
    on conflict (usuario_id) do update
      set revision = dominio.revisiones_planificacion.revision + 1;
  return new;
end;
$$;

create table dominio.perfiles_usuario (
  usuario_id uuid constraint perfiles_usuario_pkey primary key
    constraint perfiles_usuario_usuario_fk
    references autenticacion.usuarios(id) on delete cascade,
  nombre text not null,
  idioma text not null default 'es'
    constraint perfiles_usuario_idioma_ck check (idioma in ('es', 'en')),
  zona_horaria text not null default 'Etc/UTC',
  version integer not null default 1 constraint perfiles_usuario_version_ck check (version > 0),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  avatar text not null default 'avatar-coffee-cup'
    constraint perfiles_usuario_avatar_ck check (avatar ~ '^[a-z0-9-]{1,60}$'),
  configuracion_inicial_en timestamptz
);
insert into dominio.perfiles_usuario (usuario_id, nombre, idioma, zona_horaria, version,
  creado_en, actualizado_en, avatar, configuracion_inicial_en)
select id, nombre, idioma, zona_horaria, perfil_version, perfil_creado_en,
  perfil_actualizado_en, avatar, configuracion_inicial_en
from autenticacion.usuarios;
-- Después de copiar: restaurar el perfil no avanza la revisión.
create trigger perfiles_revision_planificacion after insert or update on dominio.perfiles_usuario
  for each row execute function dominio.avanzar_revision_planificacion();

create table dominio.planificacion_automatica (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  revision bigint not null,
  fecha date not null,
  intentado_en timestamptz not null default now()
);
insert into dominio.planificacion_automatica (usuario_id, revision, fecha, intentado_en)
select id, plan_automatico_revision, plan_automatico_fecha, plan_automatico_intentado_en
from autenticacion.usuarios where plan_automatico_intentado_en is not null;

create table dominio.preferencias_avisos (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  anticipacion_plazo_minutos integer not null default 1440
    check (anticipacion_plazo_minutos between 15 and 10080),
  anticipacion_bloque_minutos integer not null default 15
    check (anticipacion_bloque_minutos between 5 and 120),
  enfriamiento_riesgo_minutos integer not null default 1440
    check (enfriamiento_riesgo_minutos between 60 and 10080),
  version integer not null default 1 check (version > 0),
  actualizado_en timestamptz not null default now()
);
insert into dominio.preferencias_avisos (usuario_id, anticipacion_plazo_minutos,
  anticipacion_bloque_minutos, enfriamiento_riesgo_minutos, version, actualizado_en)
select usuario_id, anticipacion_plazo_minutos, anticipacion_bloque_minutos,
  enfriamiento_riesgo_minutos, avisos_version, avisos_actualizado_en
from dominio.preferencias_usuario;
create trigger preferencias_avisos_comprobacion_riesgo
  after update on dominio.preferencias_avisos
  for each row when (new.enfriamiento_riesgo_minutos < old.enfriamiento_riesgo_minutos)
  execute function dominio.pedir_comprobacion_riesgo();

alter table dominio.preferencias_usuario
  drop column anticipacion_plazo_minutos,
  drop column anticipacion_bloque_minutos,
  drop column enfriamiento_riesgo_minutos,
  drop column avisos_version,
  drop column avisos_actualizado_en;

grant select, insert, update, delete on dominio.revisiones_planificacion,
  dominio.perfiles_usuario, dominio.preferencias_usuario to notesia_app;
grant select, insert, update, delete on dominio.planificacion_automatica to notesia_app;
revoke delete on dominio.preferencias_avisos from notesia_app;

create function dominio.crear_perfil_usuario() returns trigger language plpgsql as $$
begin
  insert into "dominio"."perfiles_usuario" ("usuario_id", "nombre", "avatar")
  values (new."id", new."nombre", coalesce(new."avatar", 'avatar-coffee-cup'));
  -- El avatar ya vive en el perfil; no se duplica en usuarios.
  if new."avatar" is not null then
    update "autenticacion"."usuarios" set "avatar" = null where "id" = new."id";
  end if;
  return new;
end;
$$;
create trigger usuarios_perfil_creado after insert on autenticacion.usuarios
  for each row execute function dominio.crear_perfil_usuario();

create function dominio.crear_preferencias_avisos() returns trigger language plpgsql as $$
begin
  insert into dominio.preferencias_avisos (usuario_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
create trigger usuarios_preferencias_avisos_creadas after insert on autenticacion.usuarios
  for each row execute function dominio.crear_preferencias_avisos();

create function dominio.sincronizar_nombre_desde_perfil() returns trigger language plpgsql as $$
begin
  update "autenticacion"."usuarios"
    set "nombre" = new."nombre", "actualizado_en" = now()
    where "id" = new."usuario_id" and "nombre" is distinct from new."nombre";
  return new;
end;
$$;
create trigger perfiles_nombre_sincronizado
  after update of nombre on dominio.perfiles_usuario
  for each row when (old.nombre is distinct from new.nombre)
  execute function dominio.sincronizar_nombre_desde_perfil();

create function autenticacion.sincronizar_nombre_hacia_perfil()
returns trigger language plpgsql as $$
begin
  update "dominio"."perfiles_usuario"
    set "nombre" = new."nombre", "version" = "version" + 1, "actualizado_en" = now()
    where "usuario_id" = new."id" and "nombre" is distinct from new."nombre";
  return new;
end;
$$;

alter table autenticacion.usuarios
  drop constraint usuarios_avatar_ck,
  drop constraint usuarios_plan_automatico_ck,
  alter column avatar drop not null,
  alter column avatar drop default,
  drop column idioma,
  drop column zona_horaria,
  drop column configuracion_inicial_en,
  drop column perfil_version,
  drop column perfil_creado_en,
  drop column perfil_actualizado_en,
  drop column revision_planificacion,
  drop column plan_automatico_revision,
  drop column plan_automatico_fecha,
  drop column plan_automatico_intentado_en;
-- avatar vuelve a ser solo el transporte del registro. Antes de recrear el trigger del nombre.
update autenticacion.usuarios set avatar = null;
create trigger usuarios_nombre_sincronizado
  after update of nombre on autenticacion.usuarios
  for each row when (old.nombre is distinct from new.nombre)
  execute function autenticacion.sincronizar_nombre_hacia_perfil();

delete from public.migraciones where version = '0078_perfil_y_preferencias_unificados.sql';
commit;
