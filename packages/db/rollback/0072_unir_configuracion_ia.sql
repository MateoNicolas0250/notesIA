-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0072. Recupera las cinco tablas. Los proveedores,
-- con su id y su clave cifrada, y las rutas del asistente y de la configuración inicial salen
-- de configuracion_ia, sin proveedor de respaldo. Las sugerencias vuelven a ser las 50 de 0061.
-- Las rutas retiradas, el respaldo de cada ruta, las transiciones, las consultas sin respuesta
-- y las ediciones del panel solo vuelven desde el respaldo.
begin;
lock table dominio.configuracion_ia in access exclusive mode;

create table dominio.proveedores_ia (
  id uuid constraint proveedores_ia_pkey primary key,
  proveedor text not null constraint proveedores_ia_proveedor_key unique
    constraint proveedores_ia_proveedor_check
      check (proveedor in ('openai', 'anthropic', 'deepseek')),
  clave_cifrada bytea not null,
  habilitado boolean not null default false,
  actualizado_en timestamptz not null default now()
);

create table dominio.rutas_ia (
  caso text constraint rutas_ia_pkey primary key
    constraint rutas_ia_caso_check check (caso in (
      'extract_activity', 'estimate_duration', 'explain_risk', 'explain_replan',
      'propose_subtasks', 'assistant_chat', 'onboarding_setup')),
  proveedor_id uuid not null constraint rutas_ia_proveedor_id_fkey
    references dominio.proveedores_ia(id),
  modelo_id text not null constraint rutas_ia_modelo_id_check
    check (length(trim(modelo_id)) between 3 and 120),
  tiempo_limite_ms integer not null constraint rutas_ia_tiempo_limite_ms_check
    check (tiempo_limite_ms between 1000 and 30000),
  maximo_salida_tokens integer not null constraint rutas_ia_maximo_salida_tokens_check
    check (maximo_salida_tokens between 64 and 2048),
  presupuesto_diario_tokens integer not null
    constraint rutas_ia_presupuesto_diario_tokens_check
    check (presupuesto_diario_tokens between 100 and 10000000),
  habilitado boolean not null default false,
  actualizado_en timestamptz not null default now(),
  precio_entrada_usd_millon numeric(12,6),
  precio_salida_usd_millon numeric(12,6),
  proveedor_alterno_id uuid constraint rutas_ia_proveedor_alterno_id_fkey
    references dominio.proveedores_ia(id),
  modelo_alterno_id text,
  tiempo_limite_alterno_ms integer,
  maximo_salida_alterno_tokens integer,
  precio_entrada_alterno_usd_millon numeric(12,6),
  precio_salida_alterno_usd_millon numeric(12,6),
  constraint rutas_ia_precio_entrada_check check (precio_entrada_usd_millon >= 0),
  constraint rutas_ia_precio_salida_check check (precio_salida_usd_millon >= 0),
  constraint rutas_ia_alterna_completa_check check (
    (proveedor_alterno_id is null and modelo_alterno_id is null
      and tiempo_limite_alterno_ms is null and maximo_salida_alterno_tokens is null
      and precio_entrada_alterno_usd_millon is null
      and precio_salida_alterno_usd_millon is null)
    or (proveedor_alterno_id is not null and proveedor_alterno_id <> proveedor_id
      and modelo_alterno_id is not null and length(trim(modelo_alterno_id)) between 3 and 120
      and tiempo_limite_alterno_ms is not null
      and tiempo_limite_alterno_ms between 1000 and 30000
      and maximo_salida_alterno_tokens is not null
      and maximo_salida_alterno_tokens between 64 and 2048
      and precio_entrada_alterno_usd_millon is not null
      and precio_entrada_alterno_usd_millon >= 0
      and precio_salida_alterno_usd_millon is not null
      and precio_salida_alterno_usd_millon >= 0)
  )
);
create index rutas_ia_proveedor on dominio.rutas_ia (proveedor_id);
create index rutas_ia_proveedor_alterno on dominio.rutas_ia (proveedor_alterno_id)
  where proveedor_alterno_id is not null;

insert into dominio.proveedores_ia (id, proveedor, clave_cifrada, habilitado, actualizado_en)
select id, clave, clave_cifrada, habilitado, actualizado_en
from dominio.configuracion_ia where tipo = 'provider';

insert into dominio.rutas_ia
  (caso, proveedor_id, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
   presupuesto_diario_tokens, habilitado, actualizado_en, precio_entrada_usd_millon,
   precio_salida_usd_millon)
select usage.clave, provider.id, usage.modelo_id, usage.tiempo_limite_ms,
  usage.maximo_salida_tokens, usage.presupuesto_diario_tokens, usage.habilitado,
  usage.actualizado_en, usage.precio_entrada_usd_millon, usage.precio_salida_usd_millon
from dominio.configuracion_ia usage
join dominio.configuracion_ia provider on provider.clave = usage.proveedor_clave
where usage.tipo = 'use';

drop table dominio.configuracion_ia;

create table dominio.transiciones_ia (
  id uuid constraint transiciones_ia_pkey primary key,
  uso_origen_id uuid not null constraint transiciones_ia_uso_origen_id_key unique
    constraint transiciones_ia_uso_origen_id_fkey
      references dominio.uso_ia(id) on delete cascade,
  uso_destino_id uuid not null constraint transiciones_ia_uso_destino_id_key unique
    constraint transiciones_ia_uso_destino_id_fkey
      references dominio.uso_ia(id) on delete cascade,
  caso text not null constraint transiciones_ia_caso_check check (caso in (
    'extract_activity', 'estimate_duration', 'explain_risk', 'explain_replan',
    'propose_subtasks', 'assistant_chat', 'onboarding_setup')),
  proveedor_origen text not null constraint transiciones_ia_proveedor_origen_check
    check (proveedor_origen in ('openai', 'anthropic', 'deepseek')),
  proveedor_destino text not null constraint transiciones_ia_proveedor_destino_check
    check (proveedor_destino in ('openai', 'anthropic', 'deepseek')),
  motivo text not null constraint transiciones_ia_motivo_check
    check (motivo in ('invalid_output', 'provider_unavailable')),
  registrado_en timestamptz not null default now(),
  constraint transiciones_ia_check
    check (uso_origen_id <> uso_destino_id and proveedor_origen <> proveedor_destino)
);
create index transiciones_ia_fecha_idx on dominio.transiciones_ia (registrado_en);

create table dominio.sin_respuesta_ia (
  id uuid constraint sin_respuesta_ia_pkey primary key,
  caso text not null constraint sin_respuesta_ia_caso_check check (caso in (
    'extract_activity', 'estimate_duration', 'explain_risk', 'explain_replan',
    'propose_subtasks', 'assistant_chat', 'onboarding_setup')),
  motivo text not null constraint sin_respuesta_ia_motivo_check check (motivo in (
    'not_configured', 'rate_limited', 'budget_exhausted', 'invalid_output',
    'provider_unavailable')),
  registrado_en timestamptz not null default now()
);
create index sin_respuesta_ia_fecha_idx on dominio.sin_respuesta_ia (registrado_en);

create table dominio.sugerencias_asistente (
  id uuid constraint sugerencias_asistente_pkey primary key default gen_random_uuid(),
  texto text not null constraint sugerencias_asistente_texto_key unique
    constraint sugerencias_asistente_texto_check
      check (char_length(btrim(texto)) between 3 and 120),
  activa boolean not null default true,
  orden integer not null default 0,
  version integer not null default 1
    constraint sugerencias_asistente_version_check check (version > 0),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create index sugerencias_asistente_activas on dominio.sugerencias_asistente (activa);

insert into dominio.sugerencias_asistente (texto, orden) values
  ('¿Qué tengo esta semana?', 1),
  ('¿Qué entrego mañana?', 2),
  ('¿Qué tengo pendiente para hoy?', 3),
  ('¿Cuál es mi tarea más urgente?', 4),
  ('¿Qué debería hacer primero hoy?', 5),
  ('¿Tengo algo atrasado?', 6),
  ('¿Qué exámenes tengo este mes?', 7),
  ('¿Qué clases tengo mañana?', 8),
  ('¿Estoy libre el sábado en la tarde?', 9),
  ('¿Cuánto me falta para terminar mis tareas de la semana?', 10),
  ('Tengo examen de cálculo el viernes a las 10', 11),
  ('Tengo que entregar un ensayo de historia el lunes', 12),
  ('Crea una tarea para estudiar inglés mañana, una hora', 13),
  ('Anota un trabajo en grupo de física para el jueves', 14),
  ('Tengo que leer el capítulo 4 de biología antes del miércoles', 15),
  ('Recuérdame preparar la exposición de química para el martes', 16),
  ('Tengo parcial de programación la próxima semana', 17),
  ('Agrega una tarea: hacer el informe de laboratorio para el viernes', 18),
  ('Tengo que terminar el proyecto final en dos semanas', 19),
  ('Anota que debo pagar la matrícula el día 15', 20),
  ('Tengo clase de inglés mañana de 8 a 10', 21),
  ('Agrega mi trabajo del sábado de 9 a 13', 22),
  ('Tengo cita con el médico el jueves a las 4 de la tarde', 23),
  ('Anota una reunión de grupo el miércoles a las 6', 24),
  ('El viernes en la noche no estoy disponible', 25),
  ('Tengo tutoría el martes de 3 a 4', 26),
  ('Mueve mi clase de mañana a las 10', 27),
  ('Cancela la reunión del miércoles', 28),
  ('Divide mi proyecto final en pasos', 29),
  ('Ayúdame a organizar el estudio para mi examen de cálculo', 30),
  ('Dame pasos para escribir mi ensayo', 31),
  ('¿Cuánto tiempo me tomará estudiar para el parcial?', 32),
  ('¿Cuánto tiempo necesito para un informe de 5 páginas?', 33),
  ('Sube la prioridad de mi examen de física', 34),
  ('Marca como completada la lectura de inglés', 35),
  ('Ya terminé la mitad del proyecto', 36),
  ('Cambia la entrega del ensayo al viernes', 37),
  ('Elimina la tarea de química, ya no la tengo', 38),
  ('Empecé a hacer el informe de laboratorio', 39),
  ('¿Cómo puedo organizarme mejor esta semana?', 40),
  ('Tengo tres entregas el mismo día, ¿qué hago?', 41),
  ('Dame consejos para estudiar para un examen', 42),
  ('¿Cómo divido una tarea grande?', 43),
  ('Me siento atrasado, ¿por dónde empiezo?', 44),
  ('¿Cómo evito dejar todo para último momento?', 45),
  ('¿Qué técnica de estudio me recomiendas para memorizar?', 46),
  ('¿Cuántas horas debería estudiar al día?', 47),
  ('Ayúdame a priorizar mis tareas de esta semana', 48),
  ('¿Qué tareas puedo adelantar el fin de semana?', 49),
  ('Resume mi semana en tres puntos', 50);

-- Los privilegios por defecto darían CRUD completo: cada tabla recupera solo lo que tenía.
revoke delete on dominio.proveedores_ia, dominio.rutas_ia from notesia_app;
grant select, insert, update on dominio.proveedores_ia, dominio.rutas_ia to notesia_app;
revoke update, delete on dominio.transiciones_ia, dominio.sin_respuesta_ia from notesia_app;
grant select, insert on dominio.transiciones_ia, dominio.sin_respuesta_ia to notesia_app;
grant select, insert, update, delete on dominio.sugerencias_asistente to notesia_app;

delete from public.migraciones where version = '0072_unir_configuracion_ia.sql';
commit;
