-- Filas sintéticas con el esquema de 0066, al menos una en cada tabla (la prueba lo exige).
-- Cada columna necesita al menos un valor que anularla o recrearla no reproduciría (la prueba
-- lo exige): valores no nulos y distintos del predeterminado.
-- Usuarios: ...0001 estudiante, ...0002 administración, ...0003 estudiante en eliminación.
-- Los triggers crean perfiles, preferencias, revisiones de planificación y días de racha.

-- Secuencias avanzadas, como en una base de la que ya se borraron filas: así recrear la columna
-- o reiniciar la secuencia cambia los números y la prueba lo nota.
select setval(pg_get_serial_sequence(sequences.tabla, sequences.columna), sequences.posicion)
from (values
  ('dominio.series_actividades', 'orden', 10),
  ('dominio.actividades', 'orden', 40),
  ('dominio.subtareas', 'orden', 20),
  ('dominio.historial_actividades', 'id', 300),
  ('dominio.eventos_calendario', 'orden', 15),
  ('dominio.bandeja_salida', 'id', 70),
  ('dominio.consentimientos', 'orden', 55)
) as sequences (tabla, columna, posicion);

insert into autenticacion.usuarios (id, nombre, correo, correo_verificado, avatar) values
  ('a0000000-0000-4000-8000-000000000001', 'Estudiante Sintético', 'estudiante@example.test', true, 'avatar-owl'),
  ('a0000000-0000-4000-8000-000000000002', 'Admin Sintético', 'admin@example.test', true, null),
  ('a0000000-0000-4000-8000-000000000003', 'Baja Sintética', 'baja@example.test', false, null);
update autenticacion.usuarios set segundo_factor_habilitado = true
  where id = 'a0000000-0000-4000-8000-000000000002';
update autenticacion.usuarios set suspendido_en = '2026-01-04T00:00:00Z', estado_version = 2
  where id = 'a0000000-0000-4000-8000-000000000003';
update autenticacion.usuarios set imagen = 'https://example.test/avatar-sintetico.png'
  where id = 'a0000000-0000-4000-8000-000000000002';

insert into autenticacion.cuentas
  (id, cuenta_id, proveedor_id, usuario_id, contrasena, actualizado_en) values
  ('a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'credential',
   'a0000000-0000-4000-8000-000000000001', 'synthetic-password-hash', '2026-01-01T00:00:00Z');
insert into autenticacion.cuentas
  (id, cuenta_id, proveedor_id, usuario_id, token_acceso, token_refresco, token_id,
   token_acceso_expira_en, token_refresco_expira_en, alcance, actualizado_en) values
  ('a1000000-0000-4000-8000-000000000002', 'synthetic-external-account', 'synthetic-provider',
   'a0000000-0000-4000-8000-000000000001', 'synthetic-access-token', 'synthetic-refresh-token',
   'synthetic-id-token', '2099-01-01T00:00:00Z', '2099-02-01T00:00:00Z', 'openid email',
   '2026-01-01T00:00:00Z');
insert into autenticacion.almacen_seguro (clave_hash, contenido, expira_en, contador) values
  ('\x01aa', '\x02bb', '2099-01-01T00:00:00Z', 3);
insert into autenticacion.correos_recuperacion
  (id, usuario_id, contenido_cifrado, estado, intentos, expira_en, traza_id, span_origen_id) values
  ('a2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', '\x03cc',
   'pending', 2, '2099-01-01T00:00:00Z', repeat('1', 32), repeat('2', 16));
insert into autenticacion.correos_recuperacion
  (id, usuario_id, estado, intentos, expira_en, procesado_en) values
  ('a2000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'done', 1,
   '2099-01-01T00:00:00Z', '2026-01-02T00:01:00Z');
insert into autenticacion.correos_verificacion
  (id, usuario_id, estado, creado_en, expira_en, procesado_en) values
  ('a3000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'done',
   '2026-01-01T00:00:00Z', '2026-01-01T00:15:00Z', '2026-01-01T00:01:00Z');
insert into autenticacion.correos_verificacion
  (id, usuario_id, contenido_cifrado, estado, intentos, expira_en, traza_id, span_origen_id) values
  ('a3000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003', '\x07aa',
   'pending', 3, '2099-01-01T00:00:00Z', repeat('3', 32), repeat('4', 16));
insert into autenticacion.roles_usuario (usuario_id, rol, version) values
  ('a0000000-0000-4000-8000-000000000002', 'admin', 2);
insert into autenticacion.segundos_factores
  (id, usuario_id, secreto, codigos_respaldo, fallos_verificacion, bloqueado_hasta) values
  ('a4000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002',
   'synthetic-encrypted-secret', 'synthetic-encrypted-codes', 1, '2026-01-05T00:15:00Z');
-- Un segundo factor a medio configurar.
insert into autenticacion.segundos_factores (id, usuario_id, secreto, codigos_respaldo, verificado)
values ('a4000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
  'synthetic-pending-secret', 'synthetic-pending-codes', false);
-- Fila ya caducada: la actualización debe aceptarla.
insert into autenticacion.verificaciones (id, identificador, valor, expira_en) values
  ('a5000000-0000-4000-8000-000000000001', 'synthetic-expired', 'synthetic', '2020-01-01T00:00:00Z');

update dominio.perfiles_usuario
  set zona_horaria = 'America/Bogota', idioma = 'en', configuracion_inicial_en = '2026-01-02T00:00:00Z', version = 3
  where usuario_id = 'a0000000-0000-4000-8000-000000000001';
update dominio.preferencias_usuario
  set sesion_minima = 30, sesion_maxima = 75, maximo_diario = 180, notificaciones_habilitadas = false,
      push_habilitado = false, minuto_silencio_inicio = 1380, minuto_silencio_fin = 360, version = 4
  where usuario_id = 'a0000000-0000-4000-8000-000000000001';
update dominio.preferencias_avisos
  set anticipacion_plazo_minutos = 720, anticipacion_bloque_minutos = 20, enfriamiento_riesgo_minutos = 360, version = 5
  where usuario_id = 'a0000000-0000-4000-8000-000000000001';

insert into dominio.series_actividades
  (id, usuario_id, tipo, titulo, descripcion, prioridad, minutos_estimados, frecuencia, inicia_el,
   hasta_el, zona_horaria, cantidad_instancias) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'routine',
   'Repaso semanal', 'Serie sintética', 'low', 45, 'weekly', '2026-01-05', '2026-01-12',
   'America/Bogota', 1);
-- 0001 instancia de la serie, 0002 completada (genera día de racha), 0003 en progreso.
insert into dominio.actividades
  (id, usuario_id, tipo, titulo, descripcion, estado, prioridad, fecha_limite, minutos_estimados,
   porcentaje_progreso, completado_en, version, serie_id, ocurre_el) values
  ('b1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'routine',
   'Repaso semanal', null, 'planned', 'low', null, 45, 0, null, 1,
   'b0000000-0000-4000-8000-000000000001', '2026-01-05'),
  ('b1000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'exam',
   'Examen entregado', 'Sintética', 'completed', 'high', '2026-01-10T00:00:00Z', 60, 100,
   '2026-01-06T15:00:00Z', 2, null, null),
  ('b1000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'academic_task',
   'Informe en curso', null, 'in_progress', 'critical', '2026-02-01T00:00:00Z', 120, 25, null, 3, null, null);
-- 0004 archivada y 0005 eliminada, con fecha mínima de inicio.
insert into dominio.actividades
  (id, usuario_id, tipo, titulo, estado, prioridad, inicio_minimo, fecha_limite,
   porcentaje_progreso, archivado_en, eliminado_en) values
  ('b1000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'personal',
   'Tarea archivada', 'backlog', 'medium', '2026-01-12T00:00:00Z', '2026-01-20T00:00:00Z', 10,
   '2026-01-08T12:00:00Z', null),
  ('b1000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001', 'academic_task',
   'Tarea eliminada', 'cancelled', 'low', null, null, 0, null, '2026-01-08T13:00:00Z');
insert into dominio.subtareas
  (id, usuario_id, actividad_id, titulo, minutos_estimados, completada, completado_en) values
  ('b2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'b1000000-0000-4000-8000-000000000003', 'Esquema', 30, true, '2026-01-07T00:00:00Z');
insert into dominio.subtareas
  (id, usuario_id, actividad_id, titulo, archivado_en, ultima_mutacion_id, version) values
  ('b2000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
   'b1000000-0000-4000-8000-000000000003', 'Borrador descartado', '2026-01-07T10:00:00Z',
   'b3000000-0000-4000-8000-000000000002', 3);
insert into dominio.historial_actividades
  (usuario_id, actividad_id, mutacion_id, tipo_evento, estado_anterior, estado_posterior, progreso_anterior, progreso_posterior) values
  ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002',
   'b3000000-0000-4000-8000-000000000001', 'completed', 'in_progress', 'completed', 80, 100);
-- Un registro cerrado y un cronómetro abierto.
insert into dominio.registros_tiempo (id, usuario_id, actividad_id, origen, inicia_en, termina_en) values
  ('b4000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'b1000000-0000-4000-8000-000000000003', 'manual', '2026-01-07T13:00:00Z', '2026-01-07T13:30:00Z'),
  ('b4000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
   'b1000000-0000-4000-8000-000000000003', 'timer', '2026-01-08T13:00:00Z', null);
update dominio.registros_tiempo
  set ultima_mutacion_cierre = 'b3000000-0000-4000-8000-000000000003', version = 2
  where id = 'b4000000-0000-4000-8000-000000000001';
-- El día del examen completado lo crea el trigger; aquí se añade un día de descanso.
insert into dominio.dias_racha (usuario_id, fecha, es_descanso) values
  ('a0000000-0000-4000-8000-000000000001', '2026-01-07', true);
insert into dominio.progreso_descanso_racha (usuario_id, evaluado_hasta) values
  ('a0000000-0000-4000-8000-000000000001', '2026-01-07');

insert into dominio.eventos_calendario
  (id, usuario_id, tipo, titulo, inicia_en, termina_en, zona_horaria) values
  ('b5000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'class',
   'Clase sintética', '2026-01-09T13:00:00Z', '2026-01-09T15:00:00Z', 'America/Bogota');
insert into dominio.eventos_calendario
  (id, usuario_id, tipo, titulo, descripcion, inicia_en, termina_en, zona_horaria, bloqueado,
   archivado_en, ultima_mutacion_id, version) values
  ('b5000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'work',
   'Turno archivado', 'Descripción sintética', '2026-01-10T13:00:00Z', '2026-01-10T15:00:00Z',
   'America/Bogota', false, '2026-01-08T14:00:00Z', 'b3000000-0000-4000-8000-000000000004', 2);
insert into dominio.reglas_disponibilidad (id, usuario_id, dia_semana, minuto_inicio, minuto_fin, version) values
  ('b6000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 1, 1080, 1320, 2);
insert into dominio.reglas_disponibilidad
  (id, usuario_id, dia_semana, minuto_inicio, minuto_fin, archivado_en) values
  ('b6000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 2, 600, 660,
   '2026-01-03T00:00:00Z');
-- Un día pasado con una ventana (parcial) y un día futuro sin horas (sin ventanas). Un día
-- futuro con ventanas detendría 0070, así que solo lo añade su prueba de rechazo.
insert into dominio.excepciones_disponibilidad (usuario_id, fecha, version) values
  ('a0000000-0000-4000-8000-000000000001', '2026-01-12', 2),
  ('a0000000-0000-4000-8000-000000000001', '2099-03-03', 1);
insert into dominio.ventanas_excepcion (usuario_id, fecha, posicion, minuto_inicio, minuto_fin) values
  ('a0000000-0000-4000-8000-000000000001', '2026-01-12', 0, 600, 720);

-- 0001 plan reemplazado, 0002 plan activo basado en él.
insert into dominio.planes
  (id, usuario_id, estado, version_algoritmo, revision_origen, plan_base_id, fecha_desde, fecha_hasta,
   sesion_minima, sesion_maxima, maximo_diario, aplicado_en) values
  ('b7000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'superseded',
   'synthetic-1', 1, null, '2026-01-05', '2026-01-12', 25, 90, 240, '2026-01-05T00:00:00Z'),
  ('b7000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'active',
   'synthetic-1', 2, 'b7000000-0000-4000-8000-000000000001', '2026-01-08', '2026-01-15', 30, 75, 180,
   '2026-01-08T00:00:00Z');
update dominio.planes set version = 2, riesgo_revision_comprobada = 2,
  riesgo_comprobar_en = '2026-01-08T06:00:00Z'
  where id = 'b7000000-0000-4000-8000-000000000002';
insert into dominio.bloques_plan (id, usuario_id, plan_id, actividad_id, inicia_en, termina_en, bloqueado) values
  ('b8000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'b7000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000003',
   '2026-01-09T23:00:00Z', '2026-01-10T00:00:00Z', true);
insert into dominio.planificacion_automatica (usuario_id, revision, fecha) values
  ('a0000000-0000-4000-8000-000000000001', 2, '2026-01-08');
insert into dominio.riesgos_plan
  (usuario_id, plan_id, actividad_id, minutos_restantes, minutos_capacidad, minutos_margen, nivel, razones) values
  ('a0000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000002',
   'b1000000-0000-4000-8000-000000000003', 90, 60, -30, 'high', '{insufficient_capacity}');
insert into dominio.riesgos_actuales
  (usuario_id, actividad_id, plan_id, revision_origen, version_algoritmo, minutos_restantes,
   minutos_capacidad, minutos_margen, nivel, razones, nivel_cambio_en, calculado_en) values
  ('a0000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000003',
   'b7000000-0000-4000-8000-000000000002', 2, 'synthetic-1', 90, 60, -30, 'high',
   '{insufficient_capacity}', '2026-01-08T00:00:00Z', '2026-01-08T01:00:00Z');
insert into dominio.trabajo_no_asignado (usuario_id, plan_id, actividad_id, minutos, razon) values
  ('a0000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000002',
   'b1000000-0000-4000-8000-000000000001', 45, 'insufficient_capacity');

insert into dominio.reportes
  (id, usuario_id, tipo, titulo, descripcion, contexto, estado, asignado_a, respuesta, respondido_en, version) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'bug',
   'Reporte sintético', 'Descripción sintética', '{"screen": "today"}', 'in_review',
   'a0000000-0000-4000-8000-000000000002', 'Respuesta sintética', '2026-01-09T00:00:00Z', 3);
insert into dominio.reportes
  (id, usuario_id, tipo, titulo, descripcion, estado, cerrado_en) values
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'suggestion',
   'Reporte cerrado sintético', 'Descripción sintética', 'closed', '2026-01-09T10:00:00Z');
insert into dominio.historial_reportes (id, reporte_id, actor_id, accion, detalle) values
  ('c1000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000001', 'created', '{}'),
  ('c1000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001',
   'a0000000-0000-4000-8000-000000000002', 'replied', '{"length": 19}');
insert into dominio.anuncios (id, autor_id, titulo, cuerpo, destinatario_id, destinatarios) values
  ('c2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002',
   'Aviso sintético', 'Cuerpo sintético', 'a0000000-0000-4000-8000-000000000001', 1);

insert into dominio.bandeja_salida
  (usuario_id, tipo_evento, plan_id, estado, intentos, procesado_en, traza_id, span_origen_id) values
  ('a0000000-0000-4000-8000-000000000001', 'plan.applied', 'b7000000-0000-4000-8000-000000000002',
   'done', 1, '2026-01-08T00:00:01Z', repeat('5', 32), repeat('6', 16));
-- Una notificación de cada tipo admitido en 0066.
insert into dominio.notificaciones (id, usuario_id, tipo, evento_salida_id, plan_id)
  select 'c3000000-0000-4000-8000-000000000001', usuario_id, 'plan_applied', id, plan_id
  from dominio.bandeja_salida;
insert into dominio.notificaciones
  (id, usuario_id, tipo, plan_id, actividad_id, bloque_id, referencia_en, reporte_id, anuncio_id, leida_en) values
  ('c3000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'deadline_reminder',
   null, 'b1000000-0000-4000-8000-000000000003', null, '2026-02-01T00:00:00Z', null, null, null),
  ('c3000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'block_reminder',
   'b7000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000003',
   'b8000000-0000-4000-8000-000000000001', '2026-01-09T23:00:00Z', null, null, null),
  ('c3000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'risk_alert',
   'b7000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000003', null, null, null, null, null),
  ('c3000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001', 'streak_at_risk',
   null, null, null, '2026-01-08T00:00:00Z', null, null, null),
  ('c3000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000001', 'report_updated',
   null, null, null, null, 'c0000000-0000-4000-8000-000000000001', null, null),
  ('c3000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000001', 'announcement',
   null, null, null, null, null, 'c2000000-0000-4000-8000-000000000001', '2026-01-09T00:00:00Z');
update dominio.notificaciones set version = 2 where id = 'c3000000-0000-4000-8000-000000000007';
insert into dominio.dispositivos_push (usuario_id, id, plataforma, token_cifrado) values
  ('a0000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'android', '\x04dd');
insert into dominio.envios_push
  (id, usuario_id, dispositivo_id, notificacion_id, estado, intentos, arrendado_hasta) values
  ('c5000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'c4000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000002', 'sending', 2,
   '2026-01-09T00:05:00Z');
insert into dominio.envios_push
  (id, usuario_id, dispositivo_id, notificacion_id, estado, intentos, enviado_en, traza_id,
   span_origen_id) values
  ('c5000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
   'c4000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000003', 'done', 1,
   '2026-01-09T23:00:00Z', repeat('7', 32), repeat('8', 16));

insert into dominio.documentos_privacidad (id, tipo, version, idioma, contenido, publicado_en) values
  ('d0000000-0000-4000-8000-000000000001', 'terms', 1, 'es', 'Términos sintéticos', '2026-01-01T00:00:00Z'),
  ('d0000000-0000-4000-8000-000000000002', 'ai', 1, 'es', 'Consentimiento sintético', '2026-01-01T00:00:00Z');
insert into dominio.consentimientos (id, usuario_id, documento_id, decision, registrado_en) values
  ('d1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'd0000000-0000-4000-8000-000000000001', 'accepted', '2026-01-01T00:01:00Z'),
  ('d1000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001',
   'd0000000-0000-4000-8000-000000000002', 'accepted', '2026-01-01T00:02:00Z'),
  ('d1000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001',
   'd0000000-0000-4000-8000-000000000002', 'revoked', '2026-01-03T00:00:00Z');
insert into dominio.solicitudes_eliminacion (usuario_id, estado, politica_hash, solicitada_en, ejecutar_en) values
  ('a0000000-0000-4000-8000-000000000003', 'pending', decode(repeat('ab', 32), 'hex'),
   '2026-01-04T00:00:00Z', '2099-01-01T00:00:00Z');
insert into dominio.solicitudes_eliminacion
  (usuario_id, estado, motivo_bloqueo, politica_hash, solicitada_en, ejecutar_en) values
  ('a0000000-0000-4000-8000-000000000002', 'blocked', 'last_admin', decode(repeat('ab', 32), 'hex'),
   '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z');
insert into dominio.auditoria_eliminaciones (id, sujeto_hash, accion, registrada_en, expira_en) values
  ('d2000000-0000-4000-8000-000000000001', decode(repeat('cd', 32), 'hex'), 'requested',
   '2026-01-04T00:00:00Z', '2099-01-01T00:00:00Z');
insert into dominio.auditoria_admin (id, actor_id, accion, objetivo_id) values
  ('d3000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002',
   'account.suspended', 'a0000000-0000-4000-8000-000000000003');
insert into dominio.claves_idempotencia
  (usuario_id, clave, metodo, ruta, hash_peticion, estado_respuesta, cuerpo_respuesta, tipo_contenido,
   creada_en, expira_en) values
  ('a0000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000001', 'POST',
   '/v1/activities', repeat('e', 64), 201, '{"id": "synthetic"}', 'application/json',
   '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
-- Una petición abandonada: su arrendamiento venció (0081 se niega ante una todavía viva).
insert into dominio.claves_idempotencia
  (usuario_id, clave, metodo, ruta, hash_peticion, propietario_arrendamiento, arrendado_hasta,
   creada_en, expira_en) values
  ('a0000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002', 'PATCH',
   '/v1/activities', repeat('f', 64), 'd4000000-0000-4000-8000-000000000003',
   '2026-01-01T00:02:00Z', '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z');

insert into dominio.proveedores_ia (id, proveedor, clave_cifrada, habilitado) values
  ('e0000000-0000-4000-8000-000000000001', 'openai', '\x05ee', true),
  ('e0000000-0000-4000-8000-000000000002', 'anthropic', '\x06ff', false);
insert into dominio.rutas_ia
  (caso, proveedor_id, modelo_id, tiempo_limite_ms, maximo_salida_tokens, presupuesto_diario_tokens,
   habilitado, precio_entrada_usd_millon, precio_salida_usd_millon, proveedor_alterno_id,
   modelo_alterno_id, tiempo_limite_alterno_ms, maximo_salida_alterno_tokens,
   precio_entrada_alterno_usd_millon, precio_salida_alterno_usd_millon) values
  ('assistant_chat', 'e0000000-0000-4000-8000-000000000001', 'synthetic-model', 15000, 512, 20000,
   true, 1.25, 5.5, 'e0000000-0000-4000-8000-000000000002', 'synthetic-fallback', 12000, 256, 2.5, 7.75);
-- 0061 ya deja sugerencias; se añade una editada desde el panel.
insert into dominio.sugerencias_asistente (id, texto, activa, orden, version) values
  ('e1000000-0000-4000-8000-000000000001', 'Sugerencia sintética del panel', false, 99, 2);
insert into dominio.sesiones_asistente (id, usuario_id, contenido, mensajes_usuario) values
  ('e2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   '[{"role": "user", "text": "Hola sintética"}]', 1);
insert into dominio.sesiones_asistente (id, usuario_id, contenido, estado, cerrada_en) values
  ('e2000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', '[]', 'closed',
   '2026-01-07T00:00:00Z');
insert into dominio.sin_respuesta_ia (id, caso, motivo) values
  ('e3000000-0000-4000-8000-000000000001', 'assistant_chat', 'rate_limited');
insert into dominio.uso_ia
  (id, usuario_id, caso, proveedor, modelo_id, version_instrucciones, estado, tokens_reservados,
   tokens_entrada, tokens_salida, duracion_ms, uso_reportado, costo_usd) values
  ('e4000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'assistant_chat',
   'openai', 'synthetic-model', 1, 'error', 800, 0, 0, 100, false, null),
  ('e4000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'assistant_chat',
   'anthropic', 'synthetic-fallback', 1, 'success', 800, 120, 40, 900, true, 0.000610000);
update dominio.uso_ia set precio_entrada_usd_millon = 2.5, precio_salida_usd_millon = 7.75
  where id = 'e4000000-0000-4000-8000-000000000002';
insert into dominio.transiciones_ia
  (id, uso_origen_id, uso_destino_id, caso, proveedor_origen, proveedor_destino, motivo) values
  ('e5000000-0000-4000-8000-000000000001', 'e4000000-0000-4000-8000-000000000001',
   'e4000000-0000-4000-8000-000000000002', 'assistant_chat', 'openai', 'anthropic', 'provider_unavailable');
insert into dominio.latido_procesos (id, visto_en) values (true, '2026-01-09T00:00:00Z');
