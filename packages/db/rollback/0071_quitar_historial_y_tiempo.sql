-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0071. Recupera las dos tablas vacías: el
-- historial y el tiempo registrado solo vuelven desde el respaldo. El avance que sumó 0071 se
-- queda: restarlo podría bajar cambios posteriores del estudiante. Un cambio sin conexión que
-- siga pendiente de confirmar dará conflicto al reenviarse.
begin;
create table dominio.historial_actividades (
  id bigint generated always as identity (sequence name dominio.activity_history_id_seq)
    constraint historial_actividades_pkey primary key,
  usuario_id uuid not null,
  actividad_id uuid not null,
  mutacion_id uuid not null,
  tipo_evento text not null constraint historial_actividades_tipo_evento_ck
    check (tipo_evento in
      ('completed', 'reopened', 'cancelled', 'started', 'paused', 'progress_updated', 'deleted')),
  estado_anterior text not null,
  estado_posterior text not null,
  progreso_anterior smallint not null,
  progreso_posterior smallint not null,
  creado_en timestamptz not null default now(),
  constraint historial_actividades_mutacion_uq unique (usuario_id, mutacion_id),
  constraint historial_actividades_actividad_fk foreign key (usuario_id, actividad_id)
    references dominio.actividades(usuario_id, id) on delete cascade
);
create index historial_actividades_actividad_reciente_idx on dominio.historial_actividades
  (usuario_id, actividad_id, creado_en desc);
-- La aplicación solo lee y añade; los privilegios por defecto le darían también el resto.
revoke update, delete on dominio.historial_actividades from notesia_app;
grant select, insert on dominio.historial_actividades to notesia_app;

create table dominio.registros_tiempo (
  id uuid constraint registros_tiempo_pkey primary key,
  usuario_id uuid not null constraint registros_tiempo_usuario_id_fkey
    references autenticacion.usuarios(id) on delete cascade,
  actividad_id uuid not null,
  origen text not null constraint registros_tiempo_origen_check
    check (origen in ('timer', 'manual')),
  inicia_en timestamptz not null,
  termina_en timestamptz,
  ultima_mutacion_cierre uuid,
  version integer not null default 1 constraint registros_tiempo_version_check
    check (version > 0),
  creado_en timestamptz not null default now(),
  duracion_segundos integer generated always as (
    case when termina_en is null then null
    else greatest(1, floor(extract(epoch from (termina_en - inicia_en))))::integer end
  ) stored,
  constraint registros_tiempo_duracion_ck
    check ((termina_en is null and origen = 'timer') or termina_en > inicia_en),
  constraint registros_tiempo_actividad_fk foreign key (usuario_id, actividad_id)
    references dominio.actividades(usuario_id, id) on delete cascade,
  constraint registros_tiempo_usuario_intervalo_excl exclude using gist (
    usuario_id with =,
    (tstzrange(inicia_en, coalesce(termina_en, 'infinity'::timestamptz), '[)')) with &&
  )
);
create unique index registros_tiempo_sesion_abierta_uq on dominio.registros_tiempo (usuario_id)
  where termina_en is null;
create index registros_tiempo_usuario_fin_idx on dominio.registros_tiempo
  (usuario_id, termina_en desc, id desc) where termina_en is not null;
create index registros_tiempo_actividad_idx on dominio.registros_tiempo
  (usuario_id, actividad_id, termina_en) where termina_en is not null;
create trigger tiempo_revision_planificacion after insert or update on dominio.registros_tiempo
  for each row execute function dominio.avanzar_revision_planificacion();
grant select, insert, update, delete on dominio.registros_tiempo to notesia_app;

alter table dominio.actividades
  drop constraint actividades_ultima_mutacion_forma_ck,
  drop column ultima_mutacion_tipo,
  drop column ultima_mutacion_id;

delete from public.migraciones where version = '0071_quitar_historial_y_tiempo.sql';
commit;
