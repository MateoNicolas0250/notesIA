-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0070. Recupera la estructura vacía: las series, el
-- vínculo de sus tareas y los días diferentes solo se recuperan desde el respaldo. Las horas
-- ocupadas «Día sin estudio» que creó 0070 se quedan: borrarlas volvería a poner estudio en
-- esos días.
begin;
create table dominio.series_actividades (
  id uuid constraint series_actividades_pkey primary key,
  orden bigint generated always as identity,
  usuario_id uuid not null constraint series_actividades_usuario_id_fkey
    references autenticacion.usuarios(id) on delete cascade,
  tipo text not null constraint series_actividades_tipo_check
    check (tipo in ('academic_task', 'personal', 'routine')),
  titulo varchar(240) not null constraint series_actividades_titulo_check
    check (length(btrim(titulo)) > 0),
  descripcion text constraint series_actividades_descripcion_check
    check (descripcion is null or length(descripcion) <= 10000),
  prioridad text not null constraint series_actividades_prioridad_check
    check (prioridad in ('low', 'medium', 'high', 'critical')),
  minutos_estimados integer not null constraint series_actividades_minutos_estimados_check
    check (minutos_estimados between 1 and 1440),
  frecuencia text not null constraint series_actividades_frecuencia_check
    check (frecuencia in ('daily', 'weekly')),
  inicia_el date not null,
  hasta_el date not null,
  zona_horaria text not null,
  cantidad_instancias integer not null constraint series_actividades_cantidad_instancias_check
    check (cantidad_instancias between 1 and 60),
  creado_en timestamptz not null default now(),
  constraint series_actividades_usuario_id_id_key unique (usuario_id, id),
  constraint series_actividades_check
    check (hasta_el >= inicia_el and hasta_el <= inicia_el + 366)
);
create index series_actividades_usuario_orden_idx on dominio.series_actividades
  (usuario_id, orden desc);
-- La aplicación solo lee y añade; los privilegios por defecto le darían también el resto.
revoke update, delete on dominio.series_actividades from notesia_app;
grant select, insert on dominio.series_actividades to notesia_app;

alter table dominio.actividades
  add column serie_id uuid,
  add column ocurre_el date,
  add constraint actividades_serie_forma_ck
    check ((serie_id is null and ocurre_el is null)
      or (serie_id is not null and ocurre_el is not null)),
  add constraint actividades_serie_fk foreign key (usuario_id, serie_id)
    references dominio.series_actividades(usuario_id, id) on delete cascade;
create unique index actividades_serie_fecha_uq on dominio.actividades
  (usuario_id, serie_id, ocurre_el) where serie_id is not null;

create table dominio.excepciones_disponibilidad (
  usuario_id uuid not null constraint excepciones_disponibilidad_usuario_id_fkey
    references autenticacion.usuarios(id) on delete cascade,
  fecha date not null,
  version integer not null default 1 constraint excepciones_disponibilidad_version_check
    check (version > 0),
  actualizado_en timestamptz not null default now(),
  constraint excepciones_disponibilidad_pkey primary key (usuario_id, fecha)
);
create table dominio.ventanas_excepcion (
  usuario_id uuid not null,
  fecha date not null,
  posicion smallint not null constraint ventanas_excepcion_posicion_check
    check (posicion between 0 and 11),
  minuto_inicio smallint not null constraint ventanas_excepcion_minuto_inicio_check
    check (minuto_inicio between 0 and 1439),
  minuto_fin smallint not null constraint ventanas_excepcion_minuto_fin_check
    check (minuto_fin between 1 and 1440),
  constraint ventanas_excepcion_pkey primary key (usuario_id, fecha, posicion),
  constraint ventanas_excepcion_padre_fk foreign key (usuario_id, fecha)
    references dominio.excepciones_disponibilidad(usuario_id, fecha) on delete cascade,
  constraint ventanas_excepcion_orden_ck check (minuto_fin > minuto_inicio)
);
grant select, insert, update, delete on dominio.excepciones_disponibilidad,
  dominio.ventanas_excepcion to notesia_app;
create trigger excepciones_revision_planificacion after insert or update
  on dominio.excepciones_disponibilidad
  for each row execute function dominio.avanzar_revision_planificacion();
create trigger ventanas_revision_planificacion after insert or update
  on dominio.ventanas_excepcion
  for each row execute function dominio.avanzar_revision_planificacion();

delete from public.migraciones where version = '0070_quitar_dias_diferentes_y_series.sql';
commit;
