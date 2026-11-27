-- Retira la racha. Sus datos salen de la base activa y quedan en el respaldo. Los avisos de
-- racha se borran, y con ellos sus envíos push (clave foránea en cascada).
-- El bloqueo evita que se cree un aviso de racha entre el borrado y las restricciones nuevas.
-- Mismo orden que el worker (actividades y después avisos) para no provocar interbloqueos.
lock table dominio.actividades, dominio.notificaciones in access exclusive mode;

delete from dominio.notificaciones where tipo = 'streak_at_risk';

drop index dominio.notificaciones_racha_unicas;
alter table dominio.notificaciones drop constraint notificaciones_tipo_check;
alter table dominio.notificaciones add constraint notificaciones_tipo_check
  check (tipo in ('plan_applied', 'deadline_reminder', 'block_reminder', 'risk_alert',
    'report_updated', 'announcement'));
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

drop trigger actividades_dia_racha on dominio.actividades;
drop function dominio.registrar_dia_racha();
drop table dominio.progreso_descanso_racha, dominio.dias_racha;
