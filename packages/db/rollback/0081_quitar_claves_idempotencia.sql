-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0081. La tabla vuelve vacía: solo guardaba
-- respuestas de corta duración.
begin;
create table dominio.claves_idempotencia (
  usuario_id uuid not null references autenticacion.usuarios(id) on delete cascade,
  clave uuid not null,
  metodo varchar(8) not null,
  ruta text not null,
  hash_peticion char(64) not null,
  estado_respuesta integer,
  cuerpo_respuesta jsonb,
  tipo_contenido text,
  creada_en timestamptz not null default now(),
  expira_en timestamptz not null default now() + interval '24 hours',
  propietario_arrendamiento uuid,
  arrendado_hasta timestamptz,
  primary key (usuario_id, clave),
  constraint claves_idempotencia_respuesta_ck check (
    (estado_respuesta is null and cuerpo_respuesta is null)
    or (estado_respuesta between 200 and 499 and cuerpo_respuesta is not null)
  ),
  constraint claves_idempotencia_arrendamiento_ck check (
    (estado_respuesta is null and propietario_arrendamiento is not null
      and arrendado_hasta is not null)
    or (estado_respuesta is not null and propietario_arrendamiento is null
      and arrendado_hasta is null)
  )
);
create index claves_idempotencia_expira_idx on dominio.claves_idempotencia (expira_en);
create index claves_idempotencia_arrendadas_idx on dominio.claves_idempotencia
  (arrendado_hasta) where estado_respuesta is null;
grant select, insert, update, delete on dominio.claves_idempotencia to notesia_app;

delete from public.migraciones where version = '0081_quitar_claves_idempotencia.sql';
commit;
