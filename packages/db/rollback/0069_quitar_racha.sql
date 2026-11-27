-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0069. Recupera la estructura vacía: los días y
-- avisos de racha que borró 0069 solo se recuperan desde el respaldo.
begin;
create table dominio.dias_racha (
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  fecha date not null,
  actividad_id uuid,
  creado_en timestamptz not null default now(),
  es_descanso boolean not null default false,
  primary key (usuario_id, fecha),
  constraint dias_racha_descanso_sin_actividad_ck
    check (not es_descanso or actividad_id is null)
);
grant select, insert on dominio.dias_racha to notesia_app;

create table dominio.progreso_descanso_racha (
  usuario_id uuid primary key references autenticacion.usuarios(id) on delete cascade,
  evaluado_hasta date not null
);
grant select, insert, update on dominio.progreso_descanso_racha to notesia_app;

create function dominio.registrar_dia_racha() returns trigger language plpgsql as $$
begin
  if new.estado = 'completed' and new.completado_en is not null
     and (tg_op = 'INSERT' or old.completado_en is distinct from new.completado_en) then
    insert into dominio.dias_racha (usuario_id, fecha, actividad_id, es_descanso)
    select new.usuario_id, (new.completado_en at time zone profile.zona_horaria)::date,
      new.id, false
    from dominio.perfiles_usuario profile where profile.usuario_id = new.usuario_id
    on conflict (usuario_id, fecha) do update
      set actividad_id = excluded.actividad_id, es_descanso = false,
          creado_en = excluded.creado_en
      where dominio.dias_racha.es_descanso;
  end if;
  return new;
end;
$$;
create trigger actividades_dia_racha after insert or update of estado, completado_en
  on dominio.actividades for each row execute function dominio.registrar_dia_racha();

alter table dominio.notificaciones drop constraint notificaciones_tipo_check;
alter table dominio.notificaciones add constraint notificaciones_tipo_check
  check (tipo in ('plan_applied', 'deadline_reminder', 'block_reminder', 'risk_alert',
    'streak_at_risk', 'report_updated', 'announcement'));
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
  or (tipo = 'streak_at_risk' and evento_salida_id is null and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is not null
    and reporte_id is null and anuncio_id is null)
  or (tipo = 'report_updated' and evento_salida_id is null and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is not null and anuncio_id is null)
  or (tipo = 'announcement' and evento_salida_id is null and plan_id is null
    and actividad_id is null and bloque_id is null and referencia_en is null
    and reporte_id is null and anuncio_id is not null)
);
create unique index notificaciones_racha_unicas on dominio.notificaciones
  (usuario_id, referencia_en) where tipo = 'streak_at_risk';

delete from public.migraciones where version = '0069_quitar_racha.sql';
commit;
