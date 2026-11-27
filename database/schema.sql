-- Esquema de referencia: instantánea de una base PostgreSQL migrada hasta 0080 (22 tablas),
-- generada con pg_dump --schema-only --no-owner y sin sus comentarios ni ajustes de sesión.
-- No sirve para instalar el sistema: la única fuente son las migraciones de
-- packages/db/migrations, que además crean el rol notesia_app y registran cada versión aplicada.

CREATE SCHEMA autenticacion;

CREATE SCHEMA dominio;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';

CREATE FUNCTION autenticacion.avanzar_revision_por_zona_horaria() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  new.revision_planificacion := old.revision_planificacion + 1;
  return new;
end;
$$;

CREATE FUNCTION autenticacion.registrar_activacion_segundo_factor() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if new.segundo_factor_habilitado and not old.segundo_factor_habilitado then
    new.segundo_factor_activado_en := clock_timestamp();
  elsif not new.segundo_factor_habilitado then
    new.segundo_factor_activado_en := null;
  end if;
  return new;
end;
$$;

CREATE FUNCTION dominio.anonimizar_historial_reportes() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
begin
  update dominio.reportes r set historial = (
    select jsonb_agg(
      case when item.entry ->> 'actorId' = old.id::text
        then jsonb_set(item.entry, '{actorId}', 'null') else item.entry end
      order by item.place)
    from jsonb_array_elements(r.historial) with ordinality as item(entry, place)
  )
  where r.historial @> jsonb_build_array(jsonb_build_object('actorId', old.id));
  return null;
end;
$$;

CREATE FUNCTION dominio.avanzar_revision_planificacion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if tg_op = 'DELETE' then return old; end if;
  update autenticacion.usuarios set revision_planificacion = revision_planificacion + 1
  where id = new.usuario_id;
  return new;
end;
$$;

CREATE FUNCTION dominio.crear_preferencias_usuario() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  insert into dominio.preferencias_usuario (usuario_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

CREATE FUNCTION dominio.pedir_comprobacion_riesgo() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  update dominio.planes set riesgo_comprobar_en = null
  where usuario_id = new.usuario_id and estado = 'active';
  return null;
end;
$$;

CREATE FUNCTION dominio.proteger_historial_reporte() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $_$
declare
  previous jsonb := '[]'::jsonb;
  place integer;
  entry jsonb;
  former jsonb;
begin
  if tg_op = 'UPDATE' then previous := old.historial; end if;
  -- Un valor que no es un arreglo lo rechaza reportes_historial_ck.
  if jsonb_typeof(new.historial) is distinct from 'array' then return new; end if;
  if jsonb_array_length(new.historial) < jsonb_array_length(previous) then
    raise exception 'El historial de un reporte solo admite entradas nuevas'
      using errcode = 'check_violation';
  end if;
  for place in 0 .. jsonb_array_length(new.historial) - 1 loop
    entry := new.historial -> place;
    if place < jsonb_array_length(previous) then
      former := previous -> place;
      continue when entry = former;
      if entry = jsonb_set(former, '{actorId}', 'null')
        and not exists (
          select 1 from autenticacion.usuarios where id = (former ->> 'actorId')::uuid
        ) then
        continue;
      end if;
      raise exception 'El historial de un reporte solo admite entradas nuevas'
        using errcode = 'check_violation';
    end if;
    if (
      jsonb_typeof(entry) = 'object'
      and entry ?& array['id', 'action', 'actorId', 'detail', 'recordedAt']
      and entry - array['id', 'action', 'actorId', 'detail', 'recordedAt'] = '{}'::jsonb
      and jsonb_typeof(entry -> 'id') = 'string'
      and entry ->> 'action' in ('created', 'assigned', 'status_changed', 'replied')
      and jsonb_typeof(entry -> 'detail') = 'object'
      and entry ->> 'recordedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$'
      -- En su forma canónica: así la anonimización siempre lo encuentra.
      and (jsonb_typeof(entry -> 'actorId') = 'null'
        or entry ->> 'actorId' ~
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    ) is not true then
      raise exception 'Entrada de historial no válida' using errcode = 'check_violation';
    end if;
    if entry ->> 'actorId' is not null then
      -- Como una clave foránea: quien actúa existe y no se borra hasta confirmar la entrada.
      perform 1 from autenticacion.usuarios
        where id = (entry ->> 'actorId')::uuid for key share;
      if not found then
        raise exception 'La cuenta que actúa en el historial no existe'
          using errcode = 'foreign_key_violation';
      end if;
    end if;
  end loop;
  return new;
end;
$_$;

CREATE FUNCTION dominio.purgar_auditoria_eliminaciones() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'dominio'
    AS $$
declare deleted_count integer;
begin
  delete from dominio.auditoria where categoria = 'deletion' and expira_en <= now();
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

CREATE TABLE autenticacion.almacen_seguro (
    clave_hash bytea NOT NULL,
    contenido bytea,
    expira_en timestamp with time zone,
    contador integer DEFAULT 0 NOT NULL
);

CREATE TABLE autenticacion.correos_autenticacion (
    id uuid NOT NULL,
    tipo text NOT NULL,
    usuario_id uuid NOT NULL,
    contenido_cifrado bytea,
    estado text DEFAULT 'pending'::text NOT NULL,
    intentos integer DEFAULT 0 NOT NULL,
    disponible_en timestamp with time zone DEFAULT now() NOT NULL,
    expira_en timestamp with time zone NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    procesado_en timestamp with time zone,
    traza_id character(32),
    span_origen_id character(16),
    CONSTRAINT correos_autenticacion_contenido_ck CHECK ((((estado = ANY (ARRAY['pending'::text, 'sending'::text])) AND (contenido_cifrado IS NOT NULL)) OR ((estado = ANY (ARRAY['done'::text, 'dead'::text])) AND (contenido_cifrado IS NULL)))),
    CONSTRAINT correos_autenticacion_estado_check CHECK ((estado = ANY (ARRAY['pending'::text, 'sending'::text, 'done'::text, 'dead'::text]))),
    CONSTRAINT correos_autenticacion_intentos_check CHECK ((intentos >= 0)),
    CONSTRAINT correos_autenticacion_tipo_check CHECK ((tipo = ANY (ARRAY['recovery'::text, 'verification'::text]))),
    CONSTRAINT correos_autenticacion_traza_check CHECK ((((traza_id IS NULL) AND (span_origen_id IS NULL)) OR ((traza_id ~ '^[0-9a-f]{32}$'::text) AND ((traza_id)::text <> repeat('0'::text, 32)) AND (span_origen_id ~ '^[0-9a-f]{16}$'::text) AND ((span_origen_id)::text <> repeat('0'::text, 16))))),
    CONSTRAINT correos_autenticacion_verificacion_contenido_ck CHECK (((tipo <> 'verification'::text) OR (contenido_cifrado IS NULL) OR (octet_length(contenido_cifrado) <= 4096))),
    CONSTRAINT correos_autenticacion_verificacion_expira_ck CHECK (((tipo <> 'verification'::text) OR (expira_en > creado_en)))
);

CREATE TABLE autenticacion.cuentas (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    cuenta_id text NOT NULL,
    proveedor_id text NOT NULL,
    usuario_id uuid NOT NULL,
    token_acceso text,
    token_refresco text,
    token_id text,
    token_acceso_expira_en timestamp with time zone,
    token_refresco_expira_en timestamp with time zone,
    alcance text,
    contrasena text,
    creado_en timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    actualizado_en timestamp with time zone NOT NULL
);

CREATE TABLE autenticacion.segundos_factores (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    usuario_id uuid NOT NULL,
    secreto text NOT NULL,
    codigos_respaldo text NOT NULL,
    verificado boolean DEFAULT true NOT NULL,
    fallos_verificacion integer DEFAULT 0 NOT NULL,
    bloqueado_hasta timestamp with time zone,
    CONSTRAINT segundos_factores_fallos_verificacion_check CHECK ((fallos_verificacion >= 0))
);

CREATE TABLE autenticacion.usuarios (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    nombre text NOT NULL,
    correo text NOT NULL,
    correo_verificado boolean NOT NULL,
    imagen text,
    creado_en timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    actualizado_en timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    segundo_factor_habilitado boolean DEFAULT false NOT NULL,
    segundo_factor_activado_en timestamp with time zone,
    suspendido_en timestamp with time zone,
    estado_version integer DEFAULT 1 NOT NULL,
    avatar text DEFAULT 'avatar-coffee-cup'::text NOT NULL,
    rol text,
    rol_version integer DEFAULT 0 NOT NULL,
    rol_asignado_en timestamp with time zone,
    rol_actualizado_en timestamp with time zone,
    eliminacion_estado text,
    eliminacion_motivo_bloqueo text,
    eliminacion_politica_hash bytea,
    eliminacion_solicitada_en timestamp with time zone,
    eliminacion_ejecutar_en timestamp with time zone,
    idioma text DEFAULT 'es'::text NOT NULL,
    zona_horaria text DEFAULT 'Etc/UTC'::text NOT NULL,
    configuracion_inicial_en timestamp with time zone,
    perfil_version integer DEFAULT 1 NOT NULL,
    perfil_creado_en timestamp with time zone DEFAULT now() NOT NULL,
    perfil_actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    revision_planificacion bigint DEFAULT 0 NOT NULL,
    plan_automatico_revision bigint,
    plan_automatico_fecha date,
    plan_automatico_intentado_en timestamp with time zone,
    terminos_version integer,
    terminos_aceptados_en timestamp with time zone,
    privacidad_version integer,
    privacidad_aceptada_en timestamp with time zone,
    consentimiento_ia_version integer,
    consentimiento_ia_decision text,
    consentimiento_ia_en timestamp with time zone,
    CONSTRAINT usuarios_avatar_ck CHECK ((avatar ~ '^[a-z0-9-]{1,60}$'::text)),
    CONSTRAINT usuarios_consentimiento_ia_ck CHECK (((num_nulls(consentimiento_ia_version, consentimiento_ia_decision, consentimiento_ia_en) = ANY (ARRAY[0, 3])) AND COALESCE((consentimiento_ia_version > 0), true) AND COALESCE((consentimiento_ia_decision = ANY (ARRAY['accepted'::text, 'revoked'::text])), true))),
    CONSTRAINT usuarios_eliminacion_ck CHECK ((((eliminacion_estado IS NULL) AND (num_nulls(eliminacion_motivo_bloqueo, eliminacion_politica_hash, eliminacion_solicitada_en, eliminacion_ejecutar_en) = 4)) OR ((eliminacion_estado IS NOT NULL) AND (num_nulls(eliminacion_politica_hash, eliminacion_solicitada_en, eliminacion_ejecutar_en) = 0) AND ((eliminacion_estado = 'blocked'::text) = (eliminacion_motivo_bloqueo IS NOT NULL))))),
    CONSTRAINT usuarios_eliminacion_estado_check CHECK ((eliminacion_estado = ANY (ARRAY['pending'::text, 'blocked'::text]))),
    CONSTRAINT usuarios_eliminacion_fechas_check CHECK ((eliminacion_ejecutar_en > eliminacion_solicitada_en)),
    CONSTRAINT usuarios_eliminacion_hash_check CHECK ((octet_length(eliminacion_politica_hash) = 32)),
    CONSTRAINT usuarios_eliminacion_motivo_check CHECK ((eliminacion_motivo_bloqueo = ANY (ARRAY['last_admin'::text, 'policy_mismatch'::text]))),
    CONSTRAINT usuarios_estado_version_check CHECK ((estado_version > 0)),
    CONSTRAINT usuarios_idioma_ck CHECK ((idioma = ANY (ARRAY['es'::text, 'en'::text]))),
    CONSTRAINT usuarios_perfil_version_ck CHECK ((perfil_version > 0)),
    CONSTRAINT usuarios_plan_automatico_ck CHECK ((num_nulls(plan_automatico_revision, plan_automatico_fecha, plan_automatico_intentado_en) = ANY (ARRAY[0, 3]))),
    CONSTRAINT usuarios_privacidad_ck CHECK (((num_nulls(privacidad_version, privacidad_aceptada_en) = ANY (ARRAY[0, 2])) AND COALESCE((privacidad_version > 0), true))),
    CONSTRAINT usuarios_revision_planificacion_ck CHECK ((revision_planificacion >= 0)),
    CONSTRAINT usuarios_rol_check CHECK ((rol = ANY (ARRAY['admin'::text, 'support'::text]))),
    CONSTRAINT usuarios_rol_ck CHECK ((((rol IS NULL) AND (rol_version = 0) AND (num_nulls(rol_asignado_en, rol_actualizado_en) = 2)) OR ((rol IS NOT NULL) AND (rol_version > 0) AND (num_nulls(rol_asignado_en, rol_actualizado_en) = 0)))),
    CONSTRAINT usuarios_terminos_ck CHECK (((num_nulls(terminos_version, terminos_aceptados_en) = ANY (ARRAY[0, 2])) AND COALESCE((terminos_version > 0), true)))
);

CREATE TABLE dominio.actividades (
    id uuid NOT NULL,
    orden bigint NOT NULL,
    usuario_id uuid NOT NULL,
    tipo text NOT NULL,
    titulo character varying(240) NOT NULL,
    descripcion text,
    estado text DEFAULT 'backlog'::text NOT NULL,
    prioridad text DEFAULT 'medium'::text NOT NULL,
    inicio_minimo timestamp with time zone,
    fecha_limite timestamp with time zone,
    minutos_estimados integer,
    porcentaje_progreso smallint DEFAULT 0 NOT NULL,
    completado_en timestamp with time zone,
    archivado_en timestamp with time zone,
    eliminado_en timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    ultima_mutacion_id uuid,
    ultima_mutacion_tipo text,
    CONSTRAINT actividades_completada_ck CHECK ((((estado = 'completed'::text) AND (porcentaje_progreso = 100) AND (completado_en IS NOT NULL)) OR ((estado <> 'completed'::text) AND (porcentaje_progreso < 100) AND (completado_en IS NULL)))),
    CONSTRAINT actividades_descripcion_ck CHECK (((descripcion IS NULL) OR (length(descripcion) <= 10000))),
    CONSTRAINT actividades_estado_ck CHECK ((estado = ANY (ARRAY['backlog'::text, 'planned'::text, 'in_progress'::text, 'completed'::text, 'cancelled'::text]))),
    CONSTRAINT actividades_minutos_estimados_ck CHECK (((minutos_estimados IS NULL) OR (minutos_estimados > 0))),
    CONSTRAINT actividades_orden_tiempo_ck CHECK (((inicio_minimo IS NULL) OR (fecha_limite IS NULL) OR (fecha_limite >= inicio_minimo))),
    CONSTRAINT actividades_porcentaje_progreso_ck CHECK (((porcentaje_progreso >= 0) AND (porcentaje_progreso <= 100))),
    CONSTRAINT actividades_prioridad_ck CHECK ((prioridad = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text]))),
    CONSTRAINT actividades_tipo_ck CHECK ((tipo = ANY (ARRAY['academic_task'::text, 'exam'::text, 'personal'::text, 'routine'::text]))),
    CONSTRAINT actividades_titulo_ck CHECK ((length(btrim((titulo)::text)) > 0)),
    CONSTRAINT actividades_ultima_mutacion_forma_ck CHECK (((ultima_mutacion_id IS NULL) = (ultima_mutacion_tipo IS NULL))),
    CONSTRAINT actividades_ultima_mutacion_tipo_ck CHECK ((ultima_mutacion_tipo = ANY (ARRAY['completed'::text, 'reopened'::text, 'cancelled'::text, 'started'::text, 'paused'::text, 'progress_updated'::text, 'deleted'::text]))),
    CONSTRAINT actividades_version_ck CHECK ((version > 0))
);

ALTER TABLE dominio.actividades ALTER COLUMN orden ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME dominio.activities_sort_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE dominio.anuncios (
    id uuid NOT NULL,
    autor_id uuid,
    titulo text NOT NULL,
    cuerpo text NOT NULL,
    destinatario_id uuid,
    destinatarios integer DEFAULT 0 NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT anuncios_cuerpo_check CHECK (((char_length(btrim(cuerpo)) >= 1) AND (char_length(btrim(cuerpo)) <= 300))),
    CONSTRAINT anuncios_destinatarios_check CHECK ((destinatarios >= 0)),
    CONSTRAINT anuncios_titulo_check CHECK (((char_length(btrim(titulo)) >= 1) AND (char_length(btrim(titulo)) <= 60)))
);

CREATE TABLE dominio.auditoria (
    id uuid NOT NULL,
    categoria text NOT NULL,
    accion text NOT NULL,
    actor_id uuid,
    objetivo_id uuid,
    detalle jsonb,
    sujeto_hash bytea,
    registrado_en timestamp with time zone DEFAULT now() NOT NULL,
    expira_en timestamp with time zone,
    CONSTRAINT auditoria_admin_ck CHECK (((categoria <> 'admin'::text) OR ((accion = ANY (ARRAY['privacy_document.created'::text, 'privacy_document.published'::text, 'ai_provider.updated'::text, 'ai_route.updated'::text, 'ai_route.tested'::text, 'role.assigned'::text, 'role.changed'::text, 'role.removed'::text, 'account.suspended'::text, 'account.reactivated'::text, 'assistant_suggestion.created'::text, 'assistant_suggestion.updated'::text, 'assistant_suggestion.deleted'::text, 'announcement.sent'::text])) AND (actor_id IS NOT NULL) AND (objetivo_id IS NOT NULL) AND (sujeto_hash IS NULL) AND (expira_en IS NULL) AND ((detalle IS NULL) OR COALESCE(((detalle ->> 'kind'::text) = ANY (ARRAY['document'::text, 'provider'::text, 'suggestion'::text])), false))))),
    CONSTRAINT auditoria_categoria_ck CHECK ((categoria = ANY (ARRAY['admin'::text, 'deletion'::text]))),
    CONSTRAINT auditoria_eliminacion_ck CHECK (((categoria <> 'deletion'::text) OR ((accion = ANY (ARRAY['requested'::text, 'cancelled'::text, 'completed'::text])) AND (actor_id IS NULL) AND (objetivo_id IS NULL) AND (detalle IS NULL) AND (sujeto_hash IS NOT NULL) AND (octet_length(sujeto_hash) = 32) AND (expira_en IS NOT NULL) AND (expira_en > registrado_en))))
);

CREATE TABLE dominio.bloques_plan (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    actividad_id uuid NOT NULL,
    inicia_en timestamp with time zone NOT NULL,
    termina_en timestamp with time zone NOT NULL,
    bloqueado boolean DEFAULT false NOT NULL,
    CONSTRAINT bloques_plan_tiempo_ck CHECK ((termina_en > inicia_en))
);

CREATE TABLE dominio.eventos_calendario (
    id uuid NOT NULL,
    orden bigint NOT NULL,
    usuario_id uuid NOT NULL,
    tipo text NOT NULL,
    titulo character varying(200) NOT NULL,
    descripcion text,
    inicia_en timestamp with time zone NOT NULL,
    termina_en timestamp with time zone NOT NULL,
    zona_horaria character varying(64) NOT NULL,
    bloqueado boolean DEFAULT true NOT NULL,
    origen text DEFAULT 'manual'::text NOT NULL,
    archivado_en timestamp with time zone,
    ultima_mutacion_id uuid,
    version integer DEFAULT 1 NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT eventos_calendario_descripcion_ck CHECK (((descripcion IS NULL) OR (length(descripcion) <= 10000))),
    CONSTRAINT eventos_calendario_orden_tiempo_ck CHECK ((termina_en > inicia_en)),
    CONSTRAINT eventos_calendario_origen_ck CHECK ((origen = 'manual'::text)),
    CONSTRAINT eventos_calendario_tipo_ck CHECK ((tipo = ANY (ARRAY['class'::text, 'work'::text, 'appointment'::text, 'personal'::text, 'unavailable'::text, 'other'::text]))),
    CONSTRAINT eventos_calendario_titulo_ck CHECK ((length(btrim((titulo)::text)) > 0)),
    CONSTRAINT eventos_calendario_version_ck CHECK ((version > 0))
);

ALTER TABLE dominio.eventos_calendario ALTER COLUMN orden ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME dominio.calendar_events_sort_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE dominio.claves_idempotencia (
    usuario_id uuid NOT NULL,
    clave uuid NOT NULL,
    metodo character varying(8) NOT NULL,
    ruta text NOT NULL,
    hash_peticion character(64) NOT NULL,
    estado_respuesta integer,
    cuerpo_respuesta jsonb,
    tipo_contenido text,
    creada_en timestamp with time zone DEFAULT now() NOT NULL,
    expira_en timestamp with time zone DEFAULT (now() + '24:00:00'::interval) NOT NULL,
    propietario_arrendamiento uuid,
    arrendado_hasta timestamp with time zone,
    CONSTRAINT claves_idempotencia_arrendamiento_ck CHECK ((((estado_respuesta IS NULL) AND (propietario_arrendamiento IS NOT NULL) AND (arrendado_hasta IS NOT NULL)) OR ((estado_respuesta IS NOT NULL) AND (propietario_arrendamiento IS NULL) AND (arrendado_hasta IS NULL)))),
    CONSTRAINT claves_idempotencia_respuesta_ck CHECK ((((estado_respuesta IS NULL) AND (cuerpo_respuesta IS NULL)) OR (((estado_respuesta >= 200) AND (estado_respuesta <= 499)) AND (cuerpo_respuesta IS NOT NULL))))
);

CREATE TABLE dominio.configuracion_ia (
    clave text NOT NULL,
    tipo text NOT NULL,
    id uuid,
    clave_cifrada bytea,
    proveedor_clave text,
    modelo_id text,
    tiempo_limite_ms integer,
    maximo_salida_tokens integer,
    presupuesto_diario_tokens integer,
    precio_entrada_usd_millon numeric(12,6),
    precio_salida_usd_millon numeric(12,6),
    habilitado boolean DEFAULT false NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT configuracion_ia_proveedor_ck CHECK (((tipo <> 'provider'::text) OR ((clave = ANY (ARRAY['openai'::text, 'anthropic'::text, 'deepseek'::text])) AND (num_nonnulls(id, clave_cifrada) = 2) AND (num_nonnulls(proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens, presupuesto_diario_tokens, precio_entrada_usd_millon, precio_salida_usd_millon) = 0)))),
    CONSTRAINT configuracion_ia_tipo_ck CHECK ((tipo = ANY (ARRAY['provider'::text, 'use'::text]))),
    CONSTRAINT configuracion_ia_uso_ck CHECK (((tipo <> 'use'::text) OR ((clave = ANY (ARRAY['assistant_chat'::text, 'onboarding_setup'::text])) AND (num_nonnulls(id, clave_cifrada) = 0) AND (num_nulls(proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens, presupuesto_diario_tokens) = 0) AND (proveedor_clave = ANY (ARRAY['openai'::text, 'anthropic'::text, 'deepseek'::text])) AND ((length(TRIM(BOTH FROM modelo_id)) >= 3) AND (length(TRIM(BOTH FROM modelo_id)) <= 120)) AND ((tiempo_limite_ms >= 1000) AND (tiempo_limite_ms <= 30000)) AND ((maximo_salida_tokens >= 64) AND (maximo_salida_tokens <= 2048)) AND ((presupuesto_diario_tokens >= 100) AND (presupuesto_diario_tokens <= 10000000)) AND COALESCE((precio_entrada_usd_millon >= (0)::numeric), true) AND COALESCE((precio_salida_usd_millon >= (0)::numeric), true))))
);

CREATE TABLE dominio.dispositivos_push (
    usuario_id uuid NOT NULL,
    id uuid NOT NULL,
    plataforma text NOT NULL,
    token_cifrado bytea NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dispositivos_push_plataforma_check CHECK ((plataforma = ANY (ARRAY['android'::text, 'ios'::text])))
);

CREATE TABLE dominio.notificaciones (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    tipo text NOT NULL,
    plan_id uuid,
    leida_en timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    creada_en timestamp with time zone DEFAULT now() NOT NULL,
    actividad_id uuid,
    bloque_id uuid,
    referencia_en timestamp with time zone,
    reporte_id uuid,
    anuncio_id uuid,
    envio_estado text,
    envio_intentos integer DEFAULT 0 NOT NULL,
    envio_disponible_en timestamp with time zone,
    envio_arrendado_hasta timestamp with time zone,
    enviado_en timestamp with time zone,
    traza_id character(32),
    span_origen_id character(16),
    CONSTRAINT notificaciones_envio_ck CHECK (((envio_estado IS NULL) OR (envio_disponible_en IS NOT NULL))),
    CONSTRAINT notificaciones_envio_estado_check CHECK ((envio_estado = ANY (ARRAY['pending'::text, 'sending'::text, 'done'::text, 'dead'::text]))),
    CONSTRAINT notificaciones_envio_intentos_check CHECK ((envio_intentos >= 0)),
    CONSTRAINT notificaciones_forma_ck CHECK ((((tipo = 'plan_applied'::text) AND (plan_id IS NOT NULL) AND (actividad_id IS NULL) AND (bloque_id IS NULL) AND (referencia_en IS NULL) AND (reporte_id IS NULL) AND (anuncio_id IS NULL)) OR ((tipo = 'deadline_reminder'::text) AND (plan_id IS NULL) AND (actividad_id IS NOT NULL) AND (bloque_id IS NULL) AND (referencia_en IS NOT NULL) AND (reporte_id IS NULL) AND (anuncio_id IS NULL)) OR ((tipo = 'block_reminder'::text) AND (plan_id IS NOT NULL) AND (actividad_id IS NOT NULL) AND (bloque_id IS NOT NULL) AND (referencia_en IS NOT NULL) AND (reporte_id IS NULL) AND (anuncio_id IS NULL)) OR ((tipo = 'risk_alert'::text) AND (plan_id IS NOT NULL) AND (actividad_id IS NOT NULL) AND (bloque_id IS NULL) AND (referencia_en IS NULL) AND (reporte_id IS NULL) AND (anuncio_id IS NULL)) OR ((tipo = 'report_updated'::text) AND (plan_id IS NULL) AND (actividad_id IS NULL) AND (bloque_id IS NULL) AND (referencia_en IS NULL) AND (reporte_id IS NOT NULL) AND (anuncio_id IS NULL)) OR ((tipo = 'announcement'::text) AND (plan_id IS NULL) AND (actividad_id IS NULL) AND (bloque_id IS NULL) AND (referencia_en IS NULL) AND (reporte_id IS NULL) AND (anuncio_id IS NOT NULL)))),
    CONSTRAINT notificaciones_tipo_check CHECK ((tipo = ANY (ARRAY['plan_applied'::text, 'deadline_reminder'::text, 'block_reminder'::text, 'risk_alert'::text, 'report_updated'::text, 'announcement'::text]))),
    CONSTRAINT notificaciones_traza_check CHECK ((((traza_id IS NULL) AND (span_origen_id IS NULL)) OR ((traza_id ~ '^[0-9a-f]{32}$'::text) AND ((traza_id)::text <> repeat('0'::text, 32)) AND (span_origen_id ~ '^[0-9a-f]{16}$'::text) AND ((span_origen_id)::text <> repeat('0'::text, 16))))),
    CONSTRAINT notificaciones_version_check CHECK ((version > 0))
);

CREATE TABLE dominio.planes (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    estado text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    version_algoritmo text NOT NULL,
    revision_origen bigint NOT NULL,
    plan_base_id uuid,
    fecha_desde date NOT NULL,
    fecha_hasta date NOT NULL,
    sesion_minima integer NOT NULL,
    sesion_maxima integer NOT NULL,
    maximo_diario integer NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    aplicado_en timestamp with time zone,
    riesgo_revision_comprobada bigint,
    riesgo_comprobar_en timestamp with time zone,
    CONSTRAINT planes_check CHECK (((sesion_maxima >= sesion_minima) AND (sesion_maxima <= 480))),
    CONSTRAINT planes_check1 CHECK (((maximo_diario >= sesion_minima) AND (maximo_diario <= 1440))),
    CONSTRAINT planes_estado_check CHECK ((estado = ANY (ARRAY['draft'::text, 'active'::text, 'superseded'::text, 'rejected'::text]))),
    CONSTRAINT planes_fechas_ck CHECK ((fecha_hasta > fecha_desde)),
    CONSTRAINT planes_revision_origen_check CHECK ((revision_origen >= 0)),
    CONSTRAINT planes_sesion_minima_check CHECK (((sesion_minima >= 1) AND (sesion_minima <= 240))),
    CONSTRAINT planes_version_check CHECK ((version > 0))
);

CREATE TABLE dominio.preferencias_usuario (
    usuario_id uuid NOT NULL,
    sesion_minima integer DEFAULT 25 NOT NULL,
    sesion_maxima integer DEFAULT 90 NOT NULL,
    maximo_diario integer DEFAULT 240 NOT NULL,
    notificaciones_habilitadas boolean DEFAULT true NOT NULL,
    minuto_silencio_inicio smallint DEFAULT 1320 NOT NULL,
    minuto_silencio_fin smallint DEFAULT 420 NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    push_habilitado boolean DEFAULT true NOT NULL,
    anticipacion_plazo_minutos integer DEFAULT 1440 NOT NULL,
    anticipacion_bloque_minutos integer DEFAULT 15 NOT NULL,
    enfriamiento_riesgo_minutos integer DEFAULT 1440 NOT NULL,
    avisos_version integer DEFAULT 1 NOT NULL,
    avisos_actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT preferencias_silencio_ck CHECK ((minuto_silencio_inicio <> minuto_silencio_fin)),
    CONSTRAINT preferencias_usuario_anticipacion_bloque_ck CHECK (((anticipacion_bloque_minutos >= 5) AND (anticipacion_bloque_minutos <= 120))),
    CONSTRAINT preferencias_usuario_anticipacion_plazo_ck CHECK (((anticipacion_plazo_minutos >= 15) AND (anticipacion_plazo_minutos <= 10080))),
    CONSTRAINT preferencias_usuario_avisos_version_ck CHECK ((avisos_version > 0)),
    CONSTRAINT preferencias_usuario_check CHECK (((sesion_maxima >= sesion_minima) AND (sesion_maxima <= 480))),
    CONSTRAINT preferencias_usuario_check1 CHECK (((maximo_diario >= sesion_minima) AND (maximo_diario <= 1440))),
    CONSTRAINT preferencias_usuario_enfriamiento_riesgo_ck CHECK (((enfriamiento_riesgo_minutos >= 60) AND (enfriamiento_riesgo_minutos <= 10080))),
    CONSTRAINT preferencias_usuario_minuto_silencio_fin_check CHECK (((minuto_silencio_fin >= 0) AND (minuto_silencio_fin <= 1439))),
    CONSTRAINT preferencias_usuario_minuto_silencio_inicio_check CHECK (((minuto_silencio_inicio >= 0) AND (minuto_silencio_inicio <= 1439))),
    CONSTRAINT preferencias_usuario_sesion_minima_check CHECK (((sesion_minima >= 1) AND (sesion_minima <= 240))),
    CONSTRAINT preferencias_usuario_version_check CHECK ((version > 0))
);

CREATE TABLE dominio.reglas_disponibilidad (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    dia_semana smallint NOT NULL,
    minuto_inicio smallint NOT NULL,
    minuto_fin smallint NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    archivado_en timestamp with time zone,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reglas_disponibilidad_dia_semana_check CHECK (((dia_semana >= 1) AND (dia_semana <= 7))),
    CONSTRAINT reglas_disponibilidad_duracion_ck CHECK (((minuto_fin > minuto_inicio) AND ((minuto_fin - minuto_inicio) <= 1440))),
    CONSTRAINT reglas_disponibilidad_minuto_fin_check CHECK (((minuto_fin >= 1) AND (minuto_fin <= 2879))),
    CONSTRAINT reglas_disponibilidad_minuto_inicio_check CHECK (((minuto_inicio >= 0) AND (minuto_inicio <= 1439))),
    CONSTRAINT reglas_disponibilidad_version_check CHECK ((version > 0))
);

CREATE TABLE dominio.reportes (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    tipo text NOT NULL,
    titulo text NOT NULL,
    descripcion text NOT NULL,
    contexto jsonb DEFAULT '{}'::jsonb NOT NULL,
    estado text DEFAULT 'new'::text NOT NULL,
    asignado_a uuid,
    respuesta text,
    respondido_en timestamp with time zone,
    cerrado_en timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    historial jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT reportes_descripcion_check CHECK (((char_length(descripcion) >= 1) AND (char_length(descripcion) <= 5000))),
    CONSTRAINT reportes_estado_check CHECK ((estado = ANY (ARRAY['new'::text, 'in_review'::text, 'resolved'::text, 'closed'::text]))),
    CONSTRAINT reportes_historial_ck CHECK ((jsonb_typeof(historial) = 'array'::text)),
    CONSTRAINT reportes_respuesta_check CHECK (((respuesta IS NULL) OR ((char_length(respuesta) >= 1) AND (char_length(respuesta) <= 2000)))),
    CONSTRAINT reportes_tipo_check CHECK ((tipo = ANY (ARRAY['bug'::text, 'suggestion'::text, 'account'::text, 'other'::text]))),
    CONSTRAINT reportes_titulo_check CHECK (((char_length(titulo) >= 1) AND (char_length(titulo) <= 160))),
    CONSTRAINT reportes_version_check CHECK ((version > 0))
);

CREATE TABLE dominio.sesiones_asistente (
    id uuid NOT NULL,
    usuario_id uuid NOT NULL,
    contenido jsonb DEFAULT '[]'::jsonb NOT NULL,
    mensajes_usuario integer DEFAULT 0 NOT NULL,
    estado text DEFAULT 'active'::text NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    cerrada_en timestamp with time zone,
    CONSTRAINT sesiones_asistente_check CHECK (((estado = 'closed'::text) = (cerrada_en IS NOT NULL))),
    CONSTRAINT sesiones_asistente_contenido_check CHECK ((jsonb_typeof(contenido) = 'array'::text)),
    CONSTRAINT sesiones_asistente_estado_check CHECK ((estado = ANY (ARRAY['active'::text, 'closed'::text]))),
    CONSTRAINT sesiones_asistente_mensajes_usuario_check CHECK ((mensajes_usuario >= 0))
);

CREATE TABLE dominio.subtareas (
    id uuid NOT NULL,
    orden bigint NOT NULL,
    usuario_id uuid NOT NULL,
    actividad_id uuid NOT NULL,
    titulo character varying(240) NOT NULL,
    minutos_estimados integer,
    completada boolean DEFAULT false NOT NULL,
    completado_en timestamp with time zone,
    archivado_en timestamp with time zone,
    ultima_mutacion_id uuid,
    version integer DEFAULT 1 NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT subtareas_completada_ck CHECK (((completada AND (completado_en IS NOT NULL)) OR ((NOT completada) AND (completado_en IS NULL)))),
    CONSTRAINT subtareas_minutos_estimados_ck CHECK (((minutos_estimados IS NULL) OR ((minutos_estimados >= 1) AND (minutos_estimados <= 525600)))),
    CONSTRAINT subtareas_titulo_ck CHECK ((length(btrim((titulo)::text)) > 0)),
    CONSTRAINT subtareas_version_ck CHECK ((version > 0))
);

ALTER TABLE dominio.subtareas ALTER COLUMN orden ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME dominio.subtasks_sort_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE dominio.uso_ia (
    id uuid NOT NULL,
    usuario_id uuid,
    caso text NOT NULL,
    proveedor text NOT NULL,
    modelo_id text NOT NULL,
    version_instrucciones integer NOT NULL,
    estado text NOT NULL,
    tokens_reservados integer NOT NULL,
    tokens_entrada integer DEFAULT 0 NOT NULL,
    tokens_salida integer DEFAULT 0 NOT NULL,
    duracion_ms integer,
    registrado_en timestamp with time zone DEFAULT now() NOT NULL,
    precio_entrada_usd_millon numeric(12,6),
    precio_salida_usd_millon numeric(12,6),
    uso_reportado boolean DEFAULT false NOT NULL,
    costo_usd numeric(24,9),
    CONSTRAINT uso_ia_caso_check CHECK ((caso = ANY (ARRAY['extract_activity'::text, 'estimate_duration'::text, 'explain_risk'::text, 'explain_replan'::text, 'propose_subtasks'::text, 'assistant_chat'::text, 'onboarding_setup'::text]))),
    CONSTRAINT uso_ia_costo_check CHECK ((costo_usd >= (0)::numeric)),
    CONSTRAINT uso_ia_duracion_ms_check CHECK ((duracion_ms >= 0)),
    CONSTRAINT uso_ia_estado_check CHECK ((estado = ANY (ARRAY['reserved'::text, 'success'::text, 'error'::text, 'invalid'::text, 'timeout'::text, 'unknown'::text]))),
    CONSTRAINT uso_ia_precio_entrada_check CHECK ((precio_entrada_usd_millon >= (0)::numeric)),
    CONSTRAINT uso_ia_precio_salida_check CHECK ((precio_salida_usd_millon >= (0)::numeric)),
    CONSTRAINT uso_ia_proveedor_check CHECK ((proveedor = ANY (ARRAY['openai'::text, 'anthropic'::text, 'deepseek'::text]))),
    CONSTRAINT uso_ia_tokens_entrada_check CHECK ((tokens_entrada >= 0)),
    CONSTRAINT uso_ia_tokens_reservados_check CHECK ((tokens_reservados >= 0)),
    CONSTRAINT uso_ia_tokens_salida_check CHECK ((tokens_salida >= 0)),
    CONSTRAINT uso_ia_version_instrucciones_check CHECK ((version_instrucciones > 0))
);

CREATE TABLE public.migraciones (
    version text NOT NULL,
    suma_verificacion text NOT NULL,
    aplicada_en timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY autenticacion.almacen_seguro
    ADD CONSTRAINT almacen_seguro_pkey PRIMARY KEY (clave_hash);

ALTER TABLE ONLY autenticacion.correos_autenticacion
    ADD CONSTRAINT correos_autenticacion_pkey PRIMARY KEY (id);

ALTER TABLE ONLY autenticacion.cuentas
    ADD CONSTRAINT cuentas_pkey PRIMARY KEY (id);

ALTER TABLE ONLY autenticacion.cuentas
    ADD CONSTRAINT cuentas_proveedor_cuenta_uq UNIQUE (proveedor_id, cuenta_id);

ALTER TABLE ONLY autenticacion.segundos_factores
    ADD CONSTRAINT segundos_factores_pkey PRIMARY KEY (id);

ALTER TABLE ONLY autenticacion.segundos_factores
    ADD CONSTRAINT segundos_factores_usuario_id_key UNIQUE (usuario_id);

ALTER TABLE ONLY autenticacion.usuarios
    ADD CONSTRAINT usuarios_correo_key UNIQUE (correo);

ALTER TABLE ONLY autenticacion.usuarios
    ADD CONSTRAINT usuarios_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.actividades
    ADD CONSTRAINT actividades_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.actividades
    ADD CONSTRAINT actividades_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.anuncios
    ADD CONSTRAINT anuncios_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.auditoria
    ADD CONSTRAINT auditoria_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.bloques_plan
    ADD CONSTRAINT bloques_plan_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.bloques_plan
    ADD CONSTRAINT bloques_plan_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.claves_idempotencia
    ADD CONSTRAINT claves_idempotencia_pkey PRIMARY KEY (usuario_id, clave);

ALTER TABLE ONLY dominio.configuracion_ia
    ADD CONSTRAINT configuracion_ia_id_uq UNIQUE (id);

ALTER TABLE ONLY dominio.configuracion_ia
    ADD CONSTRAINT configuracion_ia_pkey PRIMARY KEY (clave);

ALTER TABLE ONLY dominio.dispositivos_push
    ADD CONSTRAINT dispositivos_push_pkey PRIMARY KEY (usuario_id, id);

ALTER TABLE ONLY dominio.eventos_calendario
    ADD CONSTRAINT eventos_calendario_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.eventos_calendario
    ADD CONSTRAINT eventos_calendario_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.planes
    ADD CONSTRAINT planes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.planes
    ADD CONSTRAINT planes_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.preferencias_usuario
    ADD CONSTRAINT preferencias_usuario_pkey PRIMARY KEY (usuario_id);

ALTER TABLE ONLY dominio.reglas_disponibilidad
    ADD CONSTRAINT reglas_disponibilidad_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.reglas_disponibilidad
    ADD CONSTRAINT reglas_disponibilidad_usuario_id_uq UNIQUE (usuario_id, id);

ALTER TABLE ONLY dominio.reportes
    ADD CONSTRAINT reportes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.sesiones_asistente
    ADD CONSTRAINT sesiones_asistente_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.subtareas
    ADD CONSTRAINT subtareas_pkey PRIMARY KEY (id);

ALTER TABLE ONLY dominio.uso_ia
    ADD CONSTRAINT uso_ia_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.migraciones
    ADD CONSTRAINT migraciones_pkey PRIMARY KEY (version);

CREATE INDEX almacen_seguro_expira_en_idx ON autenticacion.almacen_seguro USING btree (expira_en);

CREATE INDEX correos_autenticacion_pendientes_idx ON autenticacion.correos_autenticacion USING btree (tipo, disponible_en, id) WHERE (estado = ANY (ARRAY['pending'::text, 'sending'::text]));

CREATE INDEX correos_autenticacion_usuario ON autenticacion.correos_autenticacion USING btree (usuario_id);

CREATE INDEX cuentas_usuario_idx ON autenticacion.cuentas USING btree (usuario_id);

CREATE INDEX usuarios_creados_idx ON autenticacion.usuarios USING btree (creado_en DESC, id DESC);

CREATE INDEX usuarios_eliminacion_pendiente_idx ON autenticacion.usuarios USING btree (eliminacion_ejecutar_en, id) WHERE (eliminacion_estado = 'pending'::text);

CREATE INDEX usuarios_personal_idx ON autenticacion.usuarios USING btree (rol_asignado_en DESC, id DESC) WHERE (rol IS NOT NULL);

CREATE INDEX actividades_usuario_fecha_limite_idx ON dominio.actividades USING btree (usuario_id, fecha_limite) WHERE ((eliminado_en IS NULL) AND (archivado_en IS NULL));

CREATE INDEX actividades_usuario_orden_idx ON dominio.actividades USING btree (usuario_id, orden DESC) WHERE (eliminado_en IS NULL);

CREATE INDEX anuncios_autor ON dominio.anuncios USING btree (autor_id) WHERE (autor_id IS NOT NULL);

CREATE INDEX anuncios_destinatario ON dominio.anuncios USING btree (destinatario_id) WHERE (destinatario_id IS NOT NULL);

CREATE INDEX anuncios_fecha ON dominio.anuncios USING btree (creado_en DESC, id DESC);

CREATE INDEX auditoria_admin_fecha_idx ON dominio.auditoria USING btree (registrado_en DESC, id DESC) WHERE (categoria = 'admin'::text);

CREATE INDEX auditoria_expiracion_idx ON dominio.auditoria USING btree (expira_en) WHERE (categoria = 'deletion'::text);

CREATE INDEX bloques_plan_actividad ON dominio.bloques_plan USING btree (usuario_id, actividad_id);

CREATE INDEX bloques_plan_plan_inicio_idx ON dominio.bloques_plan USING btree (usuario_id, plan_id, inicia_en, id);

CREATE INDEX claves_idempotencia_arrendadas_idx ON dominio.claves_idempotencia USING btree (arrendado_hasta) WHERE (estado_respuesta IS NULL);

CREATE INDEX claves_idempotencia_expira_idx ON dominio.claves_idempotencia USING btree (expira_en);

CREATE INDEX configuracion_ia_proveedor_idx ON dominio.configuracion_ia USING btree (proveedor_clave) WHERE (proveedor_clave IS NOT NULL);

CREATE INDEX dispositivos_push_antiguos_idx ON dominio.dispositivos_push USING btree (actualizado_en);

CREATE INDEX eventos_calendario_usuario_fin_idx ON dominio.eventos_calendario USING btree (usuario_id, termina_en) WHERE (archivado_en IS NULL);

CREATE INDEX eventos_calendario_usuario_inicio_idx ON dominio.eventos_calendario USING btree (usuario_id, inicia_en, id) WHERE (archivado_en IS NULL);

CREATE INDEX eventos_calendario_usuario_orden_idx ON dominio.eventos_calendario USING btree (usuario_id, orden DESC);

CREATE INDEX notificaciones_anuncio ON dominio.notificaciones USING btree (anuncio_id) WHERE (anuncio_id IS NOT NULL);

CREATE UNIQUE INDEX notificaciones_anuncio_unicas ON dominio.notificaciones USING btree (usuario_id, anuncio_id) WHERE (anuncio_id IS NOT NULL);

CREATE UNIQUE INDEX notificaciones_bloque_unicas ON dominio.notificaciones USING btree (usuario_id, bloque_id, referencia_en) WHERE (tipo = 'block_reminder'::text);

CREATE INDEX notificaciones_creadas ON dominio.notificaciones USING btree (creada_en, id);

CREATE INDEX notificaciones_envios ON dominio.notificaciones USING btree (envio_disponible_en, id) WHERE (envio_estado = ANY (ARRAY['pending'::text, 'sending'::text, 'dead'::text]));

CREATE INDEX notificaciones_no_leidas ON dominio.notificaciones USING btree (usuario_id) WHERE (leida_en IS NULL);

CREATE INDEX notificaciones_plan ON dominio.notificaciones USING btree (usuario_id, plan_id);

CREATE UNIQUE INDEX notificaciones_plazo_unicas ON dominio.notificaciones USING btree (usuario_id, actividad_id, referencia_en) WHERE (tipo = 'deadline_reminder'::text);

CREATE INDEX notificaciones_reporte ON dominio.notificaciones USING btree (reporte_id) WHERE (reporte_id IS NOT NULL);

CREATE INDEX notificaciones_riesgo_recientes_idx ON dominio.notificaciones USING btree (usuario_id, actividad_id, creada_en DESC) WHERE (tipo = 'risk_alert'::text);

CREATE INDEX notificaciones_usuario_creadas_idx ON dominio.notificaciones USING btree (usuario_id, creada_en DESC, id DESC);

CREATE INDEX planes_base ON dominio.planes USING btree (usuario_id, plan_base_id) WHERE (plan_base_id IS NOT NULL);

CREATE INDEX planes_riesgo_comprobar_idx ON dominio.planes USING btree (riesgo_comprobar_en, usuario_id, id) WHERE (estado = 'active'::text);

CREATE UNIQUE INDEX planes_usuario_activo_uq ON dominio.planes USING btree (usuario_id) WHERE (estado = 'active'::text);

CREATE INDEX planes_usuario_creado_idx ON dominio.planes USING btree (usuario_id, creado_en DESC, id DESC);

CREATE INDEX reglas_disponibilidad_usuario_idx ON dominio.reglas_disponibilidad USING btree (usuario_id, dia_semana) WHERE (archivado_en IS NULL);

CREATE INDEX reportes_asignado ON dominio.reportes USING btree (asignado_a) WHERE (asignado_a IS NOT NULL);

CREATE INDEX reportes_estado ON dominio.reportes USING btree (estado, creado_en DESC);

CREATE INDEX reportes_historial_actor ON dominio.reportes USING gin (historial jsonb_path_ops);

CREATE INDEX reportes_usuario ON dominio.reportes USING btree (usuario_id, creado_en DESC);

CREATE UNIQUE INDEX sesiones_asistente_activa ON dominio.sesiones_asistente USING btree (usuario_id) WHERE (estado = 'active'::text);

CREATE INDEX sesiones_asistente_usuario ON dominio.sesiones_asistente USING btree (usuario_id, creado_en DESC);

CREATE INDEX subtareas_actividad_orden_idx ON dominio.subtareas USING btree (usuario_id, actividad_id, orden);

CREATE INDEX uso_ia_fecha_idx ON dominio.uso_ia USING btree (registrado_en);

CREATE INDEX uso_ia_presupuesto_idx ON dominio.uso_ia USING btree (caso, registrado_en);

CREATE INDEX uso_ia_reservas_pendientes_idx ON dominio.uso_ia USING btree (registrado_en, id) WHERE (estado = 'reserved'::text);

CREATE INDEX uso_ia_usuario_idx ON dominio.uso_ia USING btree (usuario_id, registrado_en DESC);

CREATE TRIGGER usuarios_historial_reportes_anonimizado AFTER DELETE ON autenticacion.usuarios FOR EACH ROW EXECUTE FUNCTION dominio.anonimizar_historial_reportes();

CREATE TRIGGER usuarios_preferencias_creadas AFTER INSERT ON autenticacion.usuarios FOR EACH ROW EXECUTE FUNCTION dominio.crear_preferencias_usuario();

CREATE TRIGGER usuarios_revision_planificacion BEFORE UPDATE ON autenticacion.usuarios FOR EACH ROW WHEN ((old.zona_horaria IS DISTINCT FROM new.zona_horaria)) EXECUTE FUNCTION autenticacion.avanzar_revision_por_zona_horaria();

CREATE TRIGGER usuarios_segundo_factor_activado BEFORE UPDATE OF segundo_factor_habilitado ON autenticacion.usuarios FOR EACH ROW EXECUTE FUNCTION autenticacion.registrar_activacion_segundo_factor();

CREATE TRIGGER actividades_revision_planificacion AFTER INSERT OR UPDATE ON dominio.actividades FOR EACH ROW EXECUTE FUNCTION dominio.avanzar_revision_planificacion();

CREATE TRIGGER eventos_revision_planificacion AFTER INSERT OR UPDATE ON dominio.eventos_calendario FOR EACH ROW EXECUTE FUNCTION dominio.avanzar_revision_planificacion();

CREATE TRIGGER preferencias_revision_planificacion AFTER INSERT ON dominio.preferencias_usuario FOR EACH ROW EXECUTE FUNCTION dominio.avanzar_revision_planificacion();

CREATE TRIGGER preferencias_revision_planificacion_cambios AFTER UPDATE ON dominio.preferencias_usuario FOR EACH ROW WHEN (((old.sesion_minima IS DISTINCT FROM new.sesion_minima) OR (old.sesion_maxima IS DISTINCT FROM new.sesion_maxima) OR (old.maximo_diario IS DISTINCT FROM new.maximo_diario))) EXECUTE FUNCTION dominio.avanzar_revision_planificacion();

CREATE TRIGGER preferencias_usuario_comprobacion_riesgo AFTER UPDATE ON dominio.preferencias_usuario FOR EACH ROW WHEN ((new.notificaciones_habilitadas AND (NOT old.notificaciones_habilitadas))) EXECUTE FUNCTION dominio.pedir_comprobacion_riesgo();

CREATE TRIGGER preferencias_usuario_comprobacion_riesgo_enfriamiento AFTER UPDATE ON dominio.preferencias_usuario FOR EACH ROW WHEN ((new.enfriamiento_riesgo_minutos < old.enfriamiento_riesgo_minutos)) EXECUTE FUNCTION dominio.pedir_comprobacion_riesgo();

CREATE TRIGGER reglas_revision_planificacion AFTER INSERT OR UPDATE ON dominio.reglas_disponibilidad FOR EACH ROW EXECUTE FUNCTION dominio.avanzar_revision_planificacion();

CREATE TRIGGER reportes_historial_protegido BEFORE INSERT OR UPDATE OF historial ON dominio.reportes FOR EACH ROW EXECUTE FUNCTION dominio.proteger_historial_reporte();

ALTER TABLE ONLY autenticacion.correos_autenticacion
    ADD CONSTRAINT correos_autenticacion_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY autenticacion.cuentas
    ADD CONSTRAINT cuentas_usuario_fk FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY autenticacion.segundos_factores
    ADD CONSTRAINT segundos_factores_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.actividades
    ADD CONSTRAINT actividades_usuario_fk FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.anuncios
    ADD CONSTRAINT anuncios_autor_id_fkey FOREIGN KEY (autor_id) REFERENCES autenticacion.usuarios(id) ON DELETE SET NULL;

ALTER TABLE ONLY dominio.anuncios
    ADD CONSTRAINT anuncios_destinatario_id_fkey FOREIGN KEY (destinatario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.bloques_plan
    ADD CONSTRAINT bloques_plan_actividad_fk FOREIGN KEY (usuario_id, actividad_id) REFERENCES dominio.actividades(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.bloques_plan
    ADD CONSTRAINT bloques_plan_plan_fk FOREIGN KEY (usuario_id, plan_id) REFERENCES dominio.planes(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.claves_idempotencia
    ADD CONSTRAINT claves_idempotencia_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.configuracion_ia
    ADD CONSTRAINT configuracion_ia_proveedor_fk FOREIGN KEY (proveedor_clave) REFERENCES dominio.configuracion_ia(clave);

ALTER TABLE ONLY dominio.dispositivos_push
    ADD CONSTRAINT dispositivos_push_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.eventos_calendario
    ADD CONSTRAINT eventos_calendario_usuario_fk FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_actividad_fk FOREIGN KEY (usuario_id, actividad_id) REFERENCES dominio.actividades(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_anuncio_id_fkey FOREIGN KEY (anuncio_id) REFERENCES dominio.anuncios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_bloque_fk FOREIGN KEY (usuario_id, bloque_id) REFERENCES dominio.bloques_plan(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_plan_fk FOREIGN KEY (usuario_id, plan_id) REFERENCES dominio.planes(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_reporte_id_fkey FOREIGN KEY (reporte_id) REFERENCES dominio.reportes(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.notificaciones
    ADD CONSTRAINT notificaciones_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.planes
    ADD CONSTRAINT planes_base_fk FOREIGN KEY (usuario_id, plan_base_id) REFERENCES dominio.planes(usuario_id, id) ON DELETE SET NULL (plan_base_id);

ALTER TABLE ONLY dominio.planes
    ADD CONSTRAINT planes_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.preferencias_usuario
    ADD CONSTRAINT preferencias_usuario_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.reglas_disponibilidad
    ADD CONSTRAINT reglas_disponibilidad_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.reportes
    ADD CONSTRAINT reportes_asignado_a_fkey FOREIGN KEY (asignado_a) REFERENCES autenticacion.usuarios(id) ON DELETE SET NULL;

ALTER TABLE ONLY dominio.reportes
    ADD CONSTRAINT reportes_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.sesiones_asistente
    ADD CONSTRAINT sesiones_asistente_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.subtareas
    ADD CONSTRAINT subtareas_actividad_propietario_fk FOREIGN KEY (usuario_id, actividad_id) REFERENCES dominio.actividades(usuario_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY dominio.uso_ia
    ADD CONSTRAINT uso_ia_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES autenticacion.usuarios(id) ON DELETE SET NULL;

GRANT USAGE ON SCHEMA autenticacion TO notesia_app;

GRANT USAGE ON SCHEMA dominio TO notesia_app;

REVOKE ALL ON FUNCTION dominio.anonimizar_historial_reportes() FROM PUBLIC;

REVOKE ALL ON FUNCTION dominio.purgar_auditoria_eliminaciones() FROM PUBLIC;
GRANT ALL ON FUNCTION dominio.purgar_auditoria_eliminaciones() TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE autenticacion.almacen_seguro TO notesia_app;

GRANT SELECT,INSERT ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(id) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(usuario_id) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(contenido_cifrado) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(estado) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(intentos) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(disponible_en) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(expira_en) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(creado_en) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(procesado_en) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(traza_id) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT UPDATE(span_origen_id) ON TABLE autenticacion.correos_autenticacion TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE autenticacion.cuentas TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE autenticacion.segundos_factores TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE autenticacion.usuarios TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.actividades TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.anuncios TO notesia_app;

GRANT SELECT,INSERT ON TABLE dominio.auditoria TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.bloques_plan TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.eventos_calendario TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.claves_idempotencia TO notesia_app;

GRANT SELECT,INSERT ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(clave_cifrada) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(proveedor_clave) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(modelo_id) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(tiempo_limite_ms) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(maximo_salida_tokens) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(presupuesto_diario_tokens) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(precio_entrada_usd_millon) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(precio_salida_usd_millon) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(habilitado) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT UPDATE(actualizado_en) ON TABLE dominio.configuracion_ia TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.dispositivos_push TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.notificaciones TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.planes TO notesia_app;

GRANT SELECT,INSERT,UPDATE ON TABLE dominio.preferencias_usuario TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.reglas_disponibilidad TO notesia_app;

GRANT SELECT,INSERT,UPDATE ON TABLE dominio.reportes TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.sesiones_asistente TO notesia_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE dominio.subtareas TO notesia_app;

GRANT SELECT,INSERT,UPDATE ON TABLE dominio.uso_ia TO notesia_app;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA autenticacion GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO notesia_app;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA dominio GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO notesia_app;
