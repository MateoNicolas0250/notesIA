-- Retira latido_procesos y protege las columnas que identifican la configuración de IA.
-- - La API pregunta al worker en el momento por su dirección de salud (WORKER_HEALTH_URL). La
--   última señal guardada no se copia: solo tenía sentido mientras se escribía.
-- - La aplicación no puede cambiar clave, tipo ni id de configuracion_ia: la clave cifrada va
--   ligada al nombre del proveedor, cada uso apunta a él y la auditoría guarda su id. Sigue
--   pudiendo leer, añadir y cambiar el resto; borrar ya no podía desde 0072.
-- No copia datos, así que no necesita bloqueos propios.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
drop table dominio.latido_procesos;

revoke update on dominio.configuracion_ia from notesia_app;
grant update (clave_cifrada, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
  presupuesto_diario_tokens, precio_entrada_usd_millon, precio_salida_usd_millon, habilitado,
  actualizado_en) on dominio.configuracion_ia to notesia_app;
