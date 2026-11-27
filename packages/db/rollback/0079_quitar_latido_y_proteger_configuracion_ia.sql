-- Reversión manual: ejecutar como postgres (dueño de los objetos), con la API y el worker
-- detenidos, y desplegar el código anterior a 0079. La tabla vuelve vacía: el worker anterior
-- escribe su señal en la primera vuelta.
begin;
create table dominio.latido_procesos (
  id boolean constraint latido_procesos_pkey primary key default true
    constraint latido_procesos_id_check check (id),
  visto_en timestamptz not null default now()
);
grant select, insert, update, delete on dominio.latido_procesos to notesia_app;

revoke update (clave_cifrada, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
  presupuesto_diario_tokens, precio_entrada_usd_millon, precio_salida_usd_millon, habilitado,
  actualizado_en) on dominio.configuracion_ia from notesia_app;
grant update on dominio.configuracion_ia to notesia_app;

delete from public.migraciones where version = '0079_quitar_latido_y_proteger_configuracion_ia.sql';
commit;
