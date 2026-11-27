-- Une la auditoría del panel y la de eliminación de cuentas en dominio.auditoria, sin perder
-- filas. `categoria` fija la forma de cada una: las de eliminación no guardan identificadores
-- directos y se purgan al vencer su retención; las del panel conservan actor y afectado, y no
-- vencen. `detalle` guarda lo que el panel obtenía de otras tablas sobre el afectado.
lock table dominio.auditoria_admin, dominio.auditoria_eliminaciones in access exclusive mode;

create table dominio.auditoria (
  id uuid primary key,
  categoria text not null constraint auditoria_categoria_ck
    check (categoria in ('admin', 'deletion')),
  accion text not null,
  actor_id uuid,
  objetivo_id uuid,
  detalle jsonb,
  sujeto_hash bytea,
  registrado_en timestamptz not null default now(),
  expira_en timestamptz,
  constraint auditoria_admin_ck check (categoria <> 'admin' or (
    accion in (
      'privacy_document.created', 'privacy_document.published', 'ai_provider.updated',
      'ai_route.updated', 'ai_route.tested', 'role.assigned', 'role.changed', 'role.removed',
      'account.suspended', 'account.reactivated',
      'assistant_suggestion.created', 'assistant_suggestion.updated',
      'assistant_suggestion.deleted', 'announcement.sent')
    and actor_id is not null and objetivo_id is not null
    and sujeto_hash is null and expira_en is null
    -- coalesce: sin `kind`, la comparación daría null y el CHECK la dejaría pasar.
    and (detalle is null
      or coalesce(detalle ->> 'kind' in ('document', 'provider', 'suggestion'), false))
  )),
  constraint auditoria_eliminacion_ck check (categoria <> 'deletion' or (
    accion in ('requested', 'cancelled', 'completed')
    and actor_id is null and objetivo_id is null and detalle is null
    and sujeto_hash is not null and octet_length(sujeto_hash) = 32
    and expira_en is not null and expira_en > registrado_en
  ))
);

insert into dominio.auditoria
  (id, categoria, accion, actor_id, objetivo_id, detalle, registrado_en)
select a.id, 'admin', a.accion, a.actor_id, a.objetivo_id,
  case
    when document.id is not null then jsonb_build_object(
      'kind', 'document', 'type', document.tipo, 'version', document.version)
    when provider.id is not null then jsonb_build_object(
      'kind', 'provider', 'provider', provider.proveedor)
    when suggestion.id is not null then jsonb_build_object(
      'kind', 'suggestion', 'text', suggestion.texto)
  end,
  a.registrado_en
from dominio.auditoria_admin a
left join dominio.documentos_privacidad document on document.id = a.objetivo_id
left join dominio.proveedores_ia provider on provider.id = a.objetivo_id
left join dominio.sugerencias_asistente suggestion on suggestion.id = a.objetivo_id;

insert into dominio.auditoria (id, categoria, accion, sujeto_hash, registrado_en, expira_en)
select id, 'deletion', accion, sujeto_hash, registrada_en, expira_en
from dominio.auditoria_eliminaciones;

drop table dominio.auditoria_admin, dominio.auditoria_eliminaciones;

create index auditoria_admin_fecha_idx on dominio.auditoria (registrado_en desc, id desc)
  where categoria = 'admin';
create index auditoria_expiracion_idx on dominio.auditoria (expira_en)
  where categoria = 'deletion';

-- La aplicación solo añade eventos; los privilegios por defecto le darían también el resto.
revoke update, delete on dominio.auditoria from notesia_app;
grant select, insert on dominio.auditoria to notesia_app;

-- Misma función, con el mismo dueño y permisos: solo borra filas de eliminación vencidas.
create or replace function dominio.purgar_auditoria_eliminaciones()
returns integer language plpgsql security definer set search_path = pg_catalog, dominio as $$
declare deleted_count integer;
begin
  delete from dominio.auditoria where categoria = 'deletion' and expira_en <= now();
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;
