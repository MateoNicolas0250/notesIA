-- Retira dominio.documentos_privacidad y dominio.consentimientos. Los textos legales quedan fijos
-- en el código (packages/contracts/src/legal-documents.ts) y la cuenta guarda, por documento, la
-- versión de la última decisión y su fecha. La de IA puede ser una revocación.
-- - Una aceptación vigente (la última decisión de la cuenta sobre ese tipo) solo se conserva si
--   el texto aceptado es exactamente el incluido en el código: se compara la huella SHA-256 del
--   contenido, no el id ni la versión. Si alguna es de otro texto, la migración se niega,
--   nombra esos documentos y no cambia nada.
-- - Una revocación sobre otro texto no se traslada: no concede nada y la cuenta queda sin
--   decisión de IA, que impide lo mismo.
-- - El historial de decisiones y los demás textos quedan solo en el respaldo. La auditoría no
--   cambia: las acciones sobre documentos guardan su tipo y versión en `detalle` desde 0068.
-- Comprobación previa y bases con textos de prueba: docs/LOCAL_DEVELOPMENT.md.
-- Se bloquea antes de comprobar, en el orden en que escribe la aplicación (la cuenta, como al
-- borrarla, y después los textos y las decisiones). Si no, una decisión sin confirmar quedaría
-- fuera de la comprobación y de la copia, y se perdería al borrar la tabla.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table autenticacion.usuarios in access exclusive mode;
lock table dominio.documentos_privacidad, dominio.consentimientos in access exclusive mode;

-- Última decisión de cada cuenta por tipo. `version_incluida` es nula si el texto es otro.
create temporary table decisiones_vigentes_0080 as
with incluidos (tipo, version, huella) as (
  values
    ('ai', 1, 'f215f44aeffc491f4b1a85aeaefa90bf4a646a5069e4b5476619a92f1176eb7d'),
    ('privacy', 1, '8d1b5e083240fccdc58a75d77dc60d1a0e74f24028ab47fc3584075b874ef7e8'),
    ('terms', 1, 'c576a9fa83f02fe9c76403cbdc6de30d4f566e427520bb669de293639c8857e9')
), ultimas as (
  select distinct on (c.usuario_id, d.tipo) c.usuario_id, c.decision, c.registrado_en,
    d.id as documento_id, d.tipo, d.version, d.idioma, d.contenido
  from dominio.consentimientos c
  join dominio.documentos_privacidad d on d.id = c.documento_id
  order by c.usuario_id, d.tipo, c.orden desc
)
select u.usuario_id, u.tipo, u.decision, u.registrado_en, u.documento_id, u.version, u.idioma,
  i.version as version_incluida
from ultimas u
left join incluidos i on i.tipo = u.tipo and u.idioma = 'es'
  and i.huella = encode(sha256(convert_to(u.contenido, 'UTF8')), 'hex');

do $$
declare diferentes text;
begin
  select string_agg(format('%s v%s %s (document %s, %s accounts)',
      tipo, version, idioma, documento_id, cuentas), '; ' order by tipo, idioma, version)
  into diferentes
  from (
    select tipo, version, idioma, documento_id, count(*) as cuentas
    from decisiones_vigentes_0080
    where decision = 'accepted' and version_incluida is null
    group by tipo, version, idioma, documento_id
  ) pendientes;
  if diferentes is not null then
    raise exception '0080 refused: current acceptances refer to texts that differ from the ones embedded in the app: %', diferentes
      using hint = 'See "Textos legales (0080)" in docs/LOCAL_DEVELOPMENT.md';
  end if;
end $$;

alter table autenticacion.usuarios
  add column terminos_version integer,
  add column terminos_aceptados_en timestamptz,
  add column privacidad_version integer,
  add column privacidad_aceptada_en timestamptz,
  add column consentimiento_ia_version integer,
  add column consentimiento_ia_decision text,
  add column consentimiento_ia_en timestamptz;

update autenticacion.usuarios u set terminos_version = d.version_incluida,
  terminos_aceptados_en = d.registrado_en
from decisiones_vigentes_0080 d
where d.usuario_id = u.id and d.tipo = 'terms' and d.version_incluida is not null;

update autenticacion.usuarios u set privacidad_version = d.version_incluida,
  privacidad_aceptada_en = d.registrado_en
from decisiones_vigentes_0080 d
where d.usuario_id = u.id and d.tipo = 'privacy' and d.version_incluida is not null;

update autenticacion.usuarios u set consentimiento_ia_version = d.version_incluida,
  consentimiento_ia_decision = d.decision, consentimiento_ia_en = d.registrado_en
from decisiones_vigentes_0080 d
where d.usuario_id = u.id and d.tipo = 'ai' and d.version_incluida is not null;

-- Cada decisión está completa o ausente. coalesce: sin él, un nulo dejaría pasar el CHECK.
alter table autenticacion.usuarios
  add constraint usuarios_terminos_ck check (
    num_nulls(terminos_version, terminos_aceptados_en) in (0, 2)
    and coalesce(terminos_version > 0, true)),
  add constraint usuarios_privacidad_ck check (
    num_nulls(privacidad_version, privacidad_aceptada_en) in (0, 2)
    and coalesce(privacidad_version > 0, true)),
  add constraint usuarios_consentimiento_ia_ck check (
    num_nulls(consentimiento_ia_version, consentimiento_ia_decision, consentimiento_ia_en)
      in (0, 3)
    and coalesce(consentimiento_ia_version > 0, true)
    and coalesce(consentimiento_ia_decision in ('accepted', 'revoked'), true));

drop table decisiones_vigentes_0080;
drop table dominio.consentimientos, dominio.documentos_privacidad;
drop function dominio.validar_consentimiento();
drop function dominio.proteger_documento_publicado();
