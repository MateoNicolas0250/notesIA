-- Retira dominio.claves_idempotencia. Ni la app ni el panel enviaban la cabecera Idempotency-Key:
-- las creaciones se protegen con el id que genera el cliente, que es la clave primaria.
-- - Solo guardaba respuestas de corta duración (24 horas): no se copian a ningún sitio.
-- - Se niega, sin cambiar nada, si hay una clave sin vencer con una petición en curso (su
--   arrendamiento sigue vivo) o creada en los últimos 5 minutos: indica que todavía escribe una
--   API con el código anterior.
-- Se bloquea antes de comprobar, empezando por la cuenta como el resto de migraciones: borrar la
-- tabla también bloquea la cuenta referenciada, y una clave sin confirmar no se vería.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in access exclusive mode;
lock table dominio.claves_idempotencia in access exclusive mode;

do $$
begin
  if exists (
    select 1 from dominio.claves_idempotencia
    where expira_en > clock_timestamp()
      and ((estado_respuesta is null and arrendado_hasta > clock_timestamp())
        or creada_en > clock_timestamp() - interval '5 minutes')
  ) then
    raise exception '0081 refused: dominio.claves_idempotencia has live or recent keys; stop the previous API and retry';
  end if;
end $$;

drop table dominio.claves_idempotencia;
