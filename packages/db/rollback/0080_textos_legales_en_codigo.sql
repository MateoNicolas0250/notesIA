-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0080. Recupera las dos tablas, publica los textos
-- del código y reconstruye la última decisión de cada cuenta con su fecha; así una IA revocada
-- sigue revocada. El historial anterior a 0080 y los demás textos solo están en el respaldo.
-- Los textos no se repiten aquí: en la misma sesión hay que cargarlos antes con
-- packages/db/scripts/legal-documents-sql.ts, desde el código de la versión que aplicó 0080.
-- Ver docs/LOCAL_DEVELOPMENT.md.
begin;
lock table autenticacion.usuarios in access exclusive mode;

do $$
begin
  if to_regclass('pg_temp.textos_legales_0080') is null then
    raise exception '0080 rollback refused: load the legal texts first';
  end if;
  -- Cada decisión guardada necesita su texto: si falta, la versión anterior la perdería.
  if exists (
    select 1 from autenticacion.usuarios u
    cross join lateral (values ('terms', u.terminos_version), ('privacy', u.privacidad_version),
      ('ai', u.consentimiento_ia_version)) decision (tipo, version)
    where decision.version is not null and not exists (
      select 1 from pg_temp.textos_legales_0080 t
      where t.tipo = decision.tipo and t.version = decision.version and t.idioma = 'es')
  ) then
    raise exception '0080 rollback refused: a stored decision has no loaded text';
  end if;
end $$;

create table dominio.documentos_privacidad (
  id uuid primary key,
  tipo text not null check (tipo in ('terms', 'privacy', 'ai')),
  version integer not null check (version > 0),
  idioma text not null check (idioma in ('es', 'en')),
  contenido text not null check (length(trim(contenido)) > 0),
  publicado_en timestamptz,
  creado_en timestamptz not null default now(),
  unique (tipo, idioma, version)
);

insert into dominio.documentos_privacidad
  (id, tipo, version, idioma, contenido, publicado_en, creado_en)
select id, tipo, version, idioma, contenido, publicado_en, publicado_en
from pg_temp.textos_legales_0080;

create function dominio.proteger_documento_publicado() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.publicado_en is not null then
      raise exception 'published privacy documents are immutable';
    end if;
    return old;
  end if;
  if old.publicado_en is not null then
    raise exception 'published privacy documents are immutable';
  end if;
  return new;
end;
$$;

create trigger documentos_privacidad_inmutables
before update or delete on dominio.documentos_privacidad
for each row execute function dominio.proteger_documento_publicado();

create index documentos_privacidad_publicados_idx on dominio.documentos_privacidad
  (idioma, tipo, version desc) where publicado_en is not null;

create table dominio.consentimientos (
  id uuid primary key,
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  documento_id uuid not null references dominio.documentos_privacidad(id),
  decision text not null check (decision in ('accepted', 'revoked')),
  registrado_en timestamptz not null default now()
);

create function dominio.validar_consentimiento() returns trigger language plpgsql as $$
declare tipo_documento text;
declare fecha_publicacion timestamptz;
begin
  select tipo, publicado_en into tipo_documento, fecha_publicacion
    from dominio.documentos_privacidad where id = new.documento_id;
  if fecha_publicacion is null then
    raise exception 'consent requires a published document';
  end if;
  if new.decision = 'revoked' and tipo_documento <> 'ai' then
    raise exception 'only AI consent can be revoked';
  end if;
  return new;
end;
$$;

create trigger consentimientos_validos
before insert on dominio.consentimientos
for each row execute function dominio.validar_consentimiento();

create index consentimientos_usuario_fecha_idx on dominio.consentimientos
  (usuario_id, registrado_en desc, id desc);

alter table dominio.consentimientos add column orden bigint;
create sequence dominio.consentimientos_orden_seq as bigint;
alter sequence dominio.consentimientos_orden_seq owned by dominio.consentimientos.orden;
alter table dominio.consentimientos
  alter column orden set not null,
  alter column orden set default nextval('dominio.consentimientos_orden_seq');
alter table dominio.consentimientos add constraint consentimientos_orden_uq unique (orden);
create index consentimientos_usuario_orden_idx on dominio.consentimientos (usuario_id, orden desc);
create index consentimientos_documento on dominio.consentimientos (documento_id);

-- Hay una decisión por cuenta y tipo, así que el orden entre ellas no cambia cuál es la última.
insert into dominio.consentimientos (id, usuario_id, documento_id, decision, registrado_en)
select gen_random_uuid(), u.id, t.id, current.decision, current.registrado_en
from autenticacion.usuarios u
cross join lateral (values
  ('terms', u.terminos_version, 'accepted', u.terminos_aceptados_en),
  ('privacy', u.privacidad_version, 'accepted', u.privacidad_aceptada_en),
  ('ai', u.consentimiento_ia_version, u.consentimiento_ia_decision, u.consentimiento_ia_en)
) current (tipo, version, decision, registrado_en)
join pg_temp.textos_legales_0080 t
  on t.tipo = current.tipo and t.version = current.version and t.idioma = 'es'
order by current.registrado_en, u.id, current.tipo;

revoke insert, update, delete on dominio.documentos_privacidad from notesia_app;
grant select, insert, update on dominio.documentos_privacidad to notesia_app;
revoke update, delete on dominio.consentimientos from notesia_app;
grant select, insert on dominio.consentimientos to notesia_app;
grant usage on sequence dominio.consentimientos_orden_seq to notesia_app;

alter table autenticacion.usuarios
  drop constraint usuarios_terminos_ck,
  drop constraint usuarios_privacidad_ck,
  drop constraint usuarios_consentimiento_ia_ck,
  drop column terminos_version,
  drop column terminos_aceptados_en,
  drop column privacidad_version,
  drop column privacidad_aceptada_en,
  drop column consentimiento_ia_version,
  drop column consentimiento_ia_decision,
  drop column consentimiento_ia_en;

drop table pg_temp.textos_legales_0080;
delete from public.migraciones where version = '0080_textos_legales_en_codigo.sql';
commit;
