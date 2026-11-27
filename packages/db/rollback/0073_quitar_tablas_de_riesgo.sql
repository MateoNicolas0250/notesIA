-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0073. Recupera las tres tablas vacías: lo que
-- guardaban solo vuelve desde el respaldo. El worker anterior vuelve a calcular el riesgo
-- actual en 15 minutos como mucho; como no sabrá desde cuándo está cada tarea en riesgo, ese
-- primer cálculo puede repetir un aviso de riesgo alto aunque siga dentro del enfriamiento.
begin;
drop trigger preferencias_usuario_comprobacion_riesgo on dominio.preferencias_usuario;
drop trigger preferencias_avisos_comprobacion_riesgo on dominio.preferencias_avisos;
drop function dominio.pedir_comprobacion_riesgo();

create table dominio.trabajo_no_asignado (
  usuario_id uuid not null,
  plan_id uuid not null,
  actividad_id uuid not null,
  minutos integer not null check (minutos > 0),
  razon text not null check (razon in ('deadline_passed', 'insufficient_capacity', 'below_min_session')),
  primary key (usuario_id, plan_id, actividad_id),
  foreign key (usuario_id, plan_id) references dominio.planes(usuario_id, id) on delete cascade,
  constraint trabajo_no_asignado_actividad_fk foreign key (usuario_id, actividad_id)
    references dominio.actividades(usuario_id, id) on delete cascade
);
create index trabajo_no_asignado_actividad
  on dominio.trabajo_no_asignado (usuario_id, actividad_id);

create table dominio.riesgos_plan (
  usuario_id uuid not null,
  plan_id uuid not null,
  actividad_id uuid not null,
  minutos_restantes integer not null check (minutos_restantes >= 0),
  minutos_capacidad integer not null check (minutos_capacidad >= 0),
  minutos_margen integer not null,
  nivel text not null check (nivel in ('low', 'medium', 'high')),
  razones text[] not null,
  primary key (usuario_id, plan_id, actividad_id),
  foreign key (usuario_id, plan_id) references dominio.planes(usuario_id, id) on delete cascade,
  constraint riesgos_plan_actividad_fk foreign key (usuario_id, actividad_id)
    references dominio.actividades(usuario_id, id) on delete cascade
);
create index riesgos_plan_actividad on dominio.riesgos_plan (usuario_id, actividad_id);

create table dominio.riesgos_actuales (
  usuario_id uuid not null,
  actividad_id uuid not null,
  plan_id uuid not null,
  revision_origen bigint not null check (revision_origen >= 0),
  version_algoritmo text not null,
  minutos_restantes integer not null check (minutos_restantes >= 0),
  minutos_capacidad integer not null check (minutos_capacidad >= 0),
  minutos_margen integer not null,
  nivel text not null check (nivel in ('low', 'medium', 'high')),
  razones text[] not null,
  nivel_cambio_en timestamptz not null,
  calculado_en timestamptz not null,
  primary key (usuario_id, actividad_id),
  foreign key (usuario_id, plan_id) references dominio.planes(usuario_id, id) on delete cascade,
  foreign key (usuario_id, actividad_id)
    references dominio.actividades(usuario_id, id) on delete cascade
);
create index riesgos_actuales_plan_idx on dominio.riesgos_actuales
  (usuario_id, plan_id, nivel);

grant select, insert, update, delete on dominio.trabajo_no_asignado, dominio.riesgos_plan,
  dominio.riesgos_actuales to notesia_app;

delete from public.migraciones where version = '0073_quitar_tablas_de_riesgo.sql';
commit;
