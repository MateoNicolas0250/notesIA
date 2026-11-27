-- Une correos_recuperacion y correos_verificacion en correos_autenticacion.
-- - `tipo` dice de cuál venía cada correo y elige la clave con la que está cifrado. El
--   contenido se copia sin volver a cifrar: conserva su identificador y su cuenta, que forman
--   parte del cifrado.
-- - Cada tipo conserva sus límites: solo la verificación exigía caducar después de crearse y
--   un contenido de hasta 4096 bytes.
-- - notesia_app sigue sin poder borrar y tampoco puede cambiar el tipo de un correo.
-- Sin el bloqueo, un correo encolado o marcado como enviado sin confirmar quedaría fuera de la
-- copia y se perdería o se enviaría dos veces. La cuenta va primero porque borrarla alcanza a
-- sus correos. Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in share row exclusive mode;
lock table autenticacion.correos_recuperacion, autenticacion.correos_verificacion
  in access exclusive mode;

create table autenticacion.correos_autenticacion (
  id uuid primary key,
  tipo text not null check (tipo in ('recovery', 'verification')),
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  contenido_cifrado bytea,
  estado text not null default 'pending'
    check (estado in ('pending', 'sending', 'done', 'dead')),
  intentos integer not null default 0 check (intentos >= 0),
  disponible_en timestamptz not null default now(),
  expira_en timestamptz not null,
  creado_en timestamptz not null default now(),
  procesado_en timestamptz,
  traza_id char(32),
  span_origen_id char(16),
  constraint correos_autenticacion_contenido_ck
    check ((estado in ('pending', 'sending') and contenido_cifrado is not null)
      or (estado in ('done', 'dead') and contenido_cifrado is null)),
  constraint correos_autenticacion_verificacion_expira_ck
    check (tipo <> 'verification' or expira_en > creado_en),
  constraint correos_autenticacion_verificacion_contenido_ck
    check (tipo <> 'verification' or contenido_cifrado is null
      or octet_length(contenido_cifrado) <= 4096),
  constraint correos_autenticacion_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  )
);
create index correos_autenticacion_pendientes_idx on autenticacion.correos_autenticacion
  (tipo, disponible_en, id) where estado in ('pending', 'sending');
create index correos_autenticacion_usuario on autenticacion.correos_autenticacion (usuario_id);

-- Los permisos por defecto del esquema darían también borrar.
revoke all on autenticacion.correos_autenticacion from notesia_app;
grant select, insert on autenticacion.correos_autenticacion to notesia_app;
grant update (id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en,
  creado_en, procesado_en, traza_id, span_origen_id)
  on autenticacion.correos_autenticacion to notesia_app;

insert into autenticacion.correos_autenticacion
  (id, tipo, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en,
   creado_en, procesado_en, traza_id, span_origen_id)
select id, 'recovery', usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en,
  creado_en, procesado_en, traza_id, span_origen_id
from autenticacion.correos_recuperacion
union all
select id, 'verification', usuario_id, contenido_cifrado, estado, intentos, disponible_en,
  expira_en, creado_en, procesado_en, traza_id, span_origen_id
from autenticacion.correos_verificacion;

drop table autenticacion.correos_recuperacion, autenticacion.correos_verificacion;
