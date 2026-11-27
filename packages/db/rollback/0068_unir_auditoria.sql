-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos. Devuelve cada fila a su tabla original. `detalle` se descarta porque el código
-- anterior lo obtiene de las tablas relacionadas; solo se pierde el texto guardado de las
-- sugerencias que ya no existan.
begin;
lock table dominio.auditoria in access exclusive mode;

create table dominio.auditoria_admin (
  id uuid primary key,
  actor_id uuid not null,
  accion text not null constraint auditoria_admin_accion_check check (accion in (
    'privacy_document.created', 'privacy_document.published', 'ai_provider.updated',
    'ai_route.updated', 'ai_route.tested', 'role.assigned', 'role.changed', 'role.removed',
    'account.suspended', 'account.reactivated',
    'assistant_suggestion.created', 'assistant_suggestion.updated', 'assistant_suggestion.deleted',
    'announcement.sent'
  )),
  objetivo_id uuid not null,
  registrado_en timestamptz not null default now()
);
create table dominio.auditoria_eliminaciones (
  id uuid primary key,
  sujeto_hash bytea not null check (octet_length(sujeto_hash) = 32),
  accion text not null check (accion in ('requested', 'cancelled', 'completed')),
  registrada_en timestamptz not null,
  expira_en timestamptz not null,
  check (expira_en > registrada_en)
);

insert into dominio.auditoria_admin (id, actor_id, accion, objetivo_id, registrado_en)
select id, actor_id, accion, objetivo_id, registrado_en
from dominio.auditoria where categoria = 'admin';
insert into dominio.auditoria_eliminaciones (id, sujeto_hash, accion, registrada_en, expira_en)
select id, sujeto_hash, accion, registrado_en, expira_en
from dominio.auditoria where categoria = 'deletion';

drop table dominio.auditoria;

create index auditoria_admin_fecha_idx on dominio.auditoria_admin
  (registrado_en desc, id desc);
create index auditoria_eliminaciones_expiracion_idx on dominio.auditoria_eliminaciones
  (expira_en);
revoke update, delete on dominio.auditoria_admin, dominio.auditoria_eliminaciones
  from notesia_app;
grant select, insert on dominio.auditoria_admin, dominio.auditoria_eliminaciones to notesia_app;

create or replace function dominio.purgar_auditoria_eliminaciones()
returns integer language plpgsql security definer set search_path = pg_catalog, dominio as $$
declare deleted_count integer;
begin
  delete from dominio.auditoria_eliminaciones where expira_en <= now();
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

delete from public.migraciones where version = '0068_unir_auditoria.sql';
commit;
