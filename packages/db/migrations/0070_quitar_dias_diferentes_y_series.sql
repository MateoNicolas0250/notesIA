-- Retira «Un día diferente» (excepciones de disponibilidad) y las tareas repetidas.
-- - Las actividades de una serie quedan como tareas sueltas con todos sus datos.
-- - Un día futuro sin horas (hoy incluido, en la zona de cada estudiante) pasa a ser una hora
--   ocupada de ese día local completo: la planificación sigue sin poner estudio en él.
-- - Un día futuro con horas propias no tiene equivalente: la migración se detiene, los nombra y
--   no cambia nada (cómo resolverlos: docs/LOCAL_DEVELOPMENT.md, 0070).
-- - Los días pasados se descartan; quedan en el respaldo.
-- Bloqueo en el orden en que escribe la aplicación (la serie antes que sus actividades y el día
-- antes que sus ventanas): nada cambia entre la comprobación y el borrado.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local: la revisión de riesgos
-- del worker retiene la revisión de planificación mientras lee por otras conexiones, y la
-- migración podría quedarse esperando sin que PostgreSQL detecte el interbloqueo.
lock table dominio.series_actividades, dominio.actividades, dominio.excepciones_disponibilidad,
  dominio.ventanas_excepcion in access exclusive mode;

do $$
declare unresolved text;
begin
  select string_agg(format('user %s on %s (%s)', day.usuario_id, day.fecha, day.hours), '; '
    order by day.usuario_id, day.fecha)
  into unresolved
  from (
    select e.usuario_id, e.fecha,
      string_agg(to_char(make_interval(mins => v.minuto_inicio::integer), 'HH24:MI') || '-'
        || to_char(make_interval(mins => v.minuto_fin::integer), 'HH24:MI'), ', '
        order by v.posicion) as hours
    from dominio.excepciones_disponibilidad e
    join dominio.ventanas_excepcion v on v.usuario_id = e.usuario_id and v.fecha = e.fecha
    -- left join: sin perfil se usa su zona predeterminada, nunca se omite un día.
    left join dominio.perfiles_usuario p on p.usuario_id = e.usuario_id
    where e.fecha >= (now() at time zone coalesce(p.zona_horaria, 'Etc/UTC'))::date
    group by e.usuario_id, e.fecha
  ) day;
  if unresolved is not null then
    raise exception '0070 refused: future days with their own hours would be discarded (see docs/LOCAL_DEVELOPMENT.md): %', unresolved;
  end if;
end $$;

-- Misma forma que una hora ocupada creada en la app (tipo «unavailable», sin descripción). El
-- disparador de la tabla avanza la revisión de planificación y el worker rehace el plan.
insert into dominio.eventos_calendario
  (id, usuario_id, tipo, titulo, inicia_en, termina_en, zona_horaria)
select gen_random_uuid(), day.usuario_id, 'unavailable', 'Día sin estudio',
  day.bounds[1], day.bounds[2], day.zone
from (
  select e.usuario_id, e.fecha, profile.zone,
    -- Comienzo de este día y del siguiente, como los calcula la agenda: si la medianoche se
    -- repite, la primera vez; si no existe, el primer instante válido.
    array(
      select case
          when (midnight.instant - interval '1 hour') at time zone profile.zone = midnight.local
          then midnight.instant - interval '1 hour'
          else midnight.instant
        end
      from (
        select local, local at time zone profile.zone as instant
        from (values (e.fecha::timestamp), ((e.fecha + 1)::timestamp)) as days (local)
      ) midnight
      order by midnight.local
    ) as bounds
  from dominio.excepciones_disponibilidad e
  left join dominio.perfiles_usuario p on p.usuario_id = e.usuario_id
  cross join lateral (select coalesce(p.zona_horaria, 'Etc/UTC') as zone) profile
  where e.fecha >= (now() at time zone profile.zone)::date
    and not exists (select 1 from dominio.ventanas_excepcion v
      where v.usuario_id = e.usuario_id and v.fecha = e.fecha)
) day
order by day.usuario_id, day.fecha;

-- Las tareas de una serie solo pierden el vínculo; el índice se va con las columnas.
alter table dominio.actividades
  drop constraint actividades_serie_fk,
  drop constraint actividades_serie_forma_ck,
  drop column serie_id,
  drop column ocurre_el;
drop table dominio.series_actividades;
drop table dominio.ventanas_excepcion, dominio.excepciones_disponibilidad;
