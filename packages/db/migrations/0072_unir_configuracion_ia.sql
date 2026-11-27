-- Une dominio.proveedores_ia y dominio.rutas_ia en dominio.configuracion_ia y retira el
-- proveedor de respaldo, las consultas sin respuesta y las sugerencias editables.
-- - `clave` es el nombre del proveedor o el caso de uso, y `tipo` fija la forma de cada fila.
--   Cada uso apunta a la fila de su proveedor.
-- - La clave cifrada se copia tal cual: su cifrado va ligado al nombre del proveedor.
-- - Cada proveedor conserva su id: la auditoría lo guarda como afectado.
-- - Solo pasan las rutas del asistente y de la configuración inicial. Las de los casos sin
--   pantalla, el respaldo de cada ruta, las transiciones, las consultas sin respuesta y las
--   sugerencias (con las ediciones del panel) quedan solo en el respaldo.
-- - uso_ia no cambia: conserva todas sus filas, también las de casos retirados. La auditoría
--   tampoco: las acciones sobre sugerencias guardan su texto en `detalle`.
-- Bloqueo en el orden en que escribe la aplicación (el proveedor antes que la ruta): nada
-- cambia entre las copias y el borrado.
-- Aplicar con la API y el worker detenidos, como hace el lanzador local.
lock table dominio.proveedores_ia, dominio.rutas_ia in access exclusive mode;

create table dominio.configuracion_ia (
  clave text constraint configuracion_ia_pkey primary key,
  tipo text not null constraint configuracion_ia_tipo_ck check (tipo in ('provider', 'use')),
  id uuid constraint configuracion_ia_id_uq unique,
  clave_cifrada bytea,
  proveedor_clave text constraint configuracion_ia_proveedor_fk
    references dominio.configuracion_ia (clave),
  modelo_id text,
  tiempo_limite_ms integer,
  maximo_salida_tokens integer,
  presupuesto_diario_tokens integer,
  precio_entrada_usd_millon numeric(12,6),
  precio_salida_usd_millon numeric(12,6),
  habilitado boolean not null default false,
  actualizado_en timestamptz not null default now(),
  constraint configuracion_ia_proveedor_ck check (tipo <> 'provider' or (
    clave in ('openai', 'anthropic', 'deepseek')
    and num_nonnulls(id, clave_cifrada) = 2
    and num_nonnulls(proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
      presupuesto_diario_tokens, precio_entrada_usd_millon, precio_salida_usd_millon) = 0
  )),
  constraint configuracion_ia_uso_ck check (tipo <> 'use' or (
    clave in ('assistant_chat', 'onboarding_setup')
    and num_nonnulls(id, clave_cifrada) = 0
    -- Sin esto, un valor ausente haría nula la comparación y el CHECK lo dejaría pasar.
    and num_nulls(proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
      presupuesto_diario_tokens) = 0
    -- Solo las filas de proveedor llevan estos nombres.
    and proveedor_clave in ('openai', 'anthropic', 'deepseek')
    and length(trim(modelo_id)) between 3 and 120
    and tiempo_limite_ms between 1000 and 30000
    and maximo_salida_tokens between 64 and 2048
    and presupuesto_diario_tokens between 100 and 10000000
    and coalesce(precio_entrada_usd_millon >= 0, true)
    and coalesce(precio_salida_usd_millon >= 0, true)
  ))
);

insert into dominio.configuracion_ia (clave, tipo, id, clave_cifrada, habilitado, actualizado_en)
select proveedor, 'provider', id, clave_cifrada, habilitado, actualizado_en
from dominio.proveedores_ia;

insert into dominio.configuracion_ia
  (clave, tipo, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
   presupuesto_diario_tokens, precio_entrada_usd_millon, precio_salida_usd_millon, habilitado,
   actualizado_en)
select route.caso, 'use', provider.proveedor, route.modelo_id, route.tiempo_limite_ms,
  route.maximo_salida_tokens, route.presupuesto_diario_tokens, route.precio_entrada_usd_millon,
  route.precio_salida_usd_millon, route.habilitado, route.actualizado_en
from dominio.rutas_ia route
join dominio.proveedores_ia provider on provider.id = route.proveedor_id
where route.caso in ('assistant_chat', 'onboarding_setup');

drop table dominio.transiciones_ia, dominio.sin_respuesta_ia, dominio.rutas_ia,
  dominio.proveedores_ia, dominio.sugerencias_asistente;

create index configuracion_ia_proveedor_idx on dominio.configuracion_ia (proveedor_clave)
  where proveedor_clave is not null;

-- La aplicación no borra configuración; los privilegios por defecto se lo permitirían.
revoke delete on dominio.configuracion_ia from notesia_app;
grant select, insert, update on dominio.configuracion_ia to notesia_app;
