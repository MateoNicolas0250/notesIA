-- Retira el historial de actividades y el control de tiempo.
-- - Las repeticiones sin conexión se reconocían por el historial: cada actividad recuerda ahora
--   su último cambio (estado, avance o eliminación), copiado del historial. Basta el último: una
--   repetición solo se acepta mientras su resultado siga siendo el estado actual.
-- - El tiempo registrado (solo los registros cerrados) pasa al avance de las tareas abiertas con
--   estimación, sin bajarlo ni completarlas. El planificador tomaba el menor trabajo restante
--   entre el que dejaba el avance y el que dejaba el tiempo: se elige el avance (99 % como
--   máximo) cuyo trabajo restante queda más cerca de ese sin bajar de él, para no planificar
--   menos que antes. Diferencias: docs/LOCAL_DEVELOPMENT.md, 0071.
-- - El resto del historial y del tiempo queda solo en el respaldo.
-- Bloqueo en el orden en que escribe la aplicación (la actividad antes que su historial): nada
-- cambia entre las copias y el borrado.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table dominio.actividades, dominio.historial_actividades, dominio.registros_tiempo
  in access exclusive mode;

alter table dominio.actividades
  add column ultima_mutacion_id uuid,
  add column ultima_mutacion_tipo text
    constraint actividades_ultima_mutacion_tipo_ck check (ultima_mutacion_tipo in
      ('completed', 'reopened', 'cancelled', 'started', 'paused', 'progress_updated', 'deleted')),
  add constraint actividades_ultima_mutacion_forma_ck
    check ((ultima_mutacion_id is null) = (ultima_mutacion_tipo is null));

-- Copiar el último cambio no altera la planificación: sin pausar el disparador, cada fila
-- avanzaría la revisión del plan.
alter table dominio.actividades disable trigger actividades_revision_planificacion;
update dominio.actividades activity
set ultima_mutacion_id = latest.mutacion_id, ultima_mutacion_tipo = latest.tipo_evento
from (
  -- El id crece con cada cambio; la fecha puede repetirse o retroceder.
  select distinct on (usuario_id, actividad_id) usuario_id, actividad_id, mutacion_id, tipo_evento
  from dominio.historial_actividades
  order by usuario_id, actividad_id, id desc
) latest
where activity.usuario_id = latest.usuario_id and activity.id = latest.actividad_id;
alter table dominio.actividades enable trigger actividades_revision_planificacion;

-- Cada fila cambiada salta 1000 versiones: así ningún cambio en cola de antes se aplica sobre
-- ella, da conflicto a la vista. No basta con 1: la cola sin conexión encadena versiones
-- (base, base + 1, …) y admite hasta 100 cambios, y el segundo coincidiría. Cada fila cambiada
-- avanza además la revisión del plan: el worker lo rehace.
with logged as (
  select usuario_id, actividad_id, sum(duracion_segundos) / 60 as minutes
  from dominio.registros_tiempo
  where termina_en is not null
  group by usuario_id, actividad_id
), adjusted as (
  select activity.usuario_id, activity.id, best.progress
  from dominio.actividades activity
  join logged on logged.usuario_id = activity.usuario_id and logged.actividad_id = activity.id
  cross join lateral (
    -- Trabajo restante que calculaba el planificador: el menor de los dos.
    select least(
      (activity.minutos_estimados::bigint * (100 - activity.porcentaje_progreso) + 99) / 100,
      greatest(0, activity.minutos_estimados - logged.minutes)) as minutes
  ) previous
  cross join lateral (
    -- Entre los avances con el mismo restante, el más cercano a la parte ya trabajada.
    select candidate as progress
    from generate_series(activity.porcentaje_progreso::integer, 99) as candidate
    cross join lateral (
      select (activity.minutos_estimados::bigint * (100 - candidate) + 99) / 100 as minutes
    ) remaining
    where remaining.minutes >= previous.minutes
    order by remaining.minutes,
      abs(candidate::bigint * activity.minutos_estimados - 100 * logged.minutes), candidate
    limit 1
  ) best
  where activity.minutos_estimados is not null and activity.eliminado_en is null
    and activity.estado not in ('completed', 'cancelled')
)
update dominio.actividades activity
set porcentaje_progreso = adjusted.progress, version = activity.version + 1000,
  actualizado_en = now()
from adjusted
where activity.usuario_id = adjusted.usuario_id and activity.id = adjusted.id
  and adjusted.progress > activity.porcentaje_progreso;

drop table dominio.historial_actividades, dominio.registros_tiempo;
