-- Retira riesgos_plan, riesgos_actuales y trabajo_no_asignado.
-- - El worker calcula el riesgo en memoria y, en la misma transacción, crea los avisos
--   risk_alert. Para no repetirlos le bastan los avisos ya enviados y el enfriamiento: no hay
--   traspaso. Cada plan conserva su última comprobación (riesgo_revision_comprobada y
--   riesgo_comprobar_en) y el worker la repite a los 15 minutos como mucho.
-- - Lo que guardaban las tres tablas queda solo en el respaldo.
-- - Sin riesgo guardado, activar los avisos o acortar su enfriamiento pide comprobar el plan
--   activo en la siguiente vuelta del worker.
-- Bloqueo en el orden en que escribe la aplicación (las preferencias, el plan, la actividad y lo
-- que cuelga de ellos): quitar estas tablas también bloquea planes y actividades, y sin este
-- orden podría quedar en bloqueo mutuo con quien esté guardando un borrador.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table dominio.preferencias_usuario, dominio.preferencias_avisos, dominio.planes,
  dominio.actividades, dominio.trabajo_no_asignado, dominio.riesgos_plan,
  dominio.riesgos_actuales in access exclusive mode;

drop table dominio.riesgos_actuales;
drop table dominio.riesgos_plan;
drop table dominio.trabajo_no_asignado;

-- El worker toma primero los planes activos sin fecha de comprobación.
create function dominio.pedir_comprobacion_riesgo() returns trigger language plpgsql as $$
begin
  update dominio.planes set riesgo_comprobar_en = null
  where usuario_id = new.usuario_id and estado = 'active';
  return null;
end;
$$;

-- PostgreSQL dispara en orden alfabético. Este nombre va después de
-- preferencias_revision_planificacion_cambios: al guardar se toma la revisión antes que el
-- plan, el mismo orden que al aplicarlo.
create trigger preferencias_usuario_comprobacion_riesgo
  after update on dominio.preferencias_usuario
  for each row when (new.notificaciones_habilitadas and not old.notificaciones_habilitadas)
  execute function dominio.pedir_comprobacion_riesgo();

create trigger preferencias_avisos_comprobacion_riesgo
  after update on dominio.preferencias_avisos
  for each row when (new.enfriamiento_riesgo_minutos < old.enfriamiento_riesgo_minutos)
  execute function dominio.pedir_comprobacion_riesgo();
