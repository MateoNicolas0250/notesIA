-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0076. Cada correo vuelve a la tabla de su tipo,
-- con el mismo contenido cifrado.
begin;
lock table autenticacion.usuarios in share row exclusive mode;
lock table autenticacion.correos_autenticacion in access exclusive mode;

create table autenticacion.correos_recuperacion (
  id uuid primary key,
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  contenido_cifrado bytea,
  estado text not null default 'pending'
    check (estado in ('pending', 'sending', 'done', 'dead')),
  intentos integer not null default 0 check (intentos >= 0),
  disponible_en timestamptz not null default now(),
  expira_en timestamptz not null,
  creado_en timestamptz not null default now(),
  procesado_en timestamptz,
  check ((estado in ('pending', 'sending') and contenido_cifrado is not null)
      or (estado in ('done', 'dead') and contenido_cifrado is null))
);
alter table autenticacion.correos_recuperacion
  add column traza_id char(32),
  add column span_origen_id char(16),
  add constraint correos_recuperacion_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  );
create index correos_recuperacion_pendientes_idx on autenticacion.correos_recuperacion
  (disponible_en, id) where estado in ('pending', 'sending');
create index correos_recuperacion_usuario on autenticacion.correos_recuperacion (usuario_id);

create table autenticacion.correos_verificacion (
  id uuid primary key,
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
  check (expira_en > creado_en),
  check (contenido_cifrado is null or octet_length(contenido_cifrado) <= 4096),
  check ((estado in ('pending', 'sending') and contenido_cifrado is not null)
      or (estado in ('done', 'dead') and contenido_cifrado is null)),
  constraint correos_verificacion_traza_check check (
    (traza_id is null and span_origen_id is null)
    or (traza_id ~ '^[0-9a-f]{32}$' and traza_id <> repeat('0', 32)
      and span_origen_id ~ '^[0-9a-f]{16}$' and span_origen_id <> repeat('0', 16))
  )
);
create index correos_verificacion_pendientes_idx on autenticacion.correos_verificacion
  (disponible_en, id) where estado in ('pending', 'sending');
create index correos_verificacion_usuario on autenticacion.correos_verificacion (usuario_id);

grant select, insert, update on autenticacion.correos_recuperacion,
  autenticacion.correos_verificacion to notesia_app;
revoke delete on autenticacion.correos_recuperacion, autenticacion.correos_verificacion
  from notesia_app;

insert into autenticacion.correos_recuperacion
  (id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en, creado_en,
   procesado_en, traza_id, span_origen_id)
select id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en, creado_en,
  procesado_en, traza_id, span_origen_id
from autenticacion.correos_autenticacion where tipo = 'recovery';
insert into autenticacion.correos_verificacion
  (id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en, creado_en,
   procesado_en, traza_id, span_origen_id)
select id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en, creado_en,
  procesado_en, traza_id, span_origen_id
from autenticacion.correos_autenticacion where tipo = 'verification';

drop table autenticacion.correos_autenticacion;

delete from public.migraciones where version = '0076_unir_correos_autenticacion.sql';
commit;
