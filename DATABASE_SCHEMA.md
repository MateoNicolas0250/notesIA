# Esquema de base de datos

La instantánea de referencia del esquema vigente (21 tablas) está en `database/schema.sql`;
las migraciones de `packages/db/migrations` son la fuente de verdad.

## Principios

- PostgreSQL 16+ como fuente transaccional.
- UUID públicos.
- `timestamptz` para instantes y zona IANA en preferencias.
- Clientes solo mediante API.
- `version` para control optimista.
- `eliminado_en` para entidades sincronizables que requieren tombstone.
- Auditoría append-only. La aceptación de los textos legales se guarda en la cuenta, con versión y fecha.
- Secretos fuera de texto plano.
- `jsonb` solo para payload flexible, no para evitar relaciones centrales.
- Todos los identificadores de base de datos (esquemas, tablas, columnas, tipos, índices, constraints, funciones, triggers) en español `snake_case`. Los valores de enums se mantienen en inglés porque viajan por la API.
- El esquema de dominio es `dominio`; el de autenticación es `autenticacion`.

## Entidades

### Identidad

| Tabla | Función |
|---|---|
| `usuarios` | Cuenta y estado, perfil, rol del panel, solicitud de eliminación, estado de la planificación y última decisión sobre cada texto legal. |
| `cuentas` | Credenciales de Better Auth (hash de la contraseña). |
| `almacen_seguro` | Sesiones y verificaciones de Better Auth, cifradas y revocables. |
| `segundos_factores` | Segundo factor del personal del panel. |
| `correos_autenticacion` | Cola de correos cifrados de verificación y recuperación. |
| `preferencias_usuario` | Límites de estudio, notificaciones, horas silenciosas y preferencias de avisos. |

La migración 0077 retiró `roles_usuario` y `solicitudes_eliminacion`, que pasan a columnas de `autenticacion.usuarios`. Rol: `rol` (`admin`, `support` o NULL), `rol_version` (0 sin rol), `rol_asignado_en` (una sesión de administración anterior a esta fecha exige entrar de nuevo con segundo factor) y `rol_actualizado_en`. Eliminación: `eliminacion_estado` (`pending`, `blocked` o NULL), `eliminacion_motivo_bloqueo`, `eliminacion_politica_hash`, `eliminacion_solicitada_en` y `eliminacion_ejecutar_en`, todas vacías o la solicitud completa (CHECK), con índice parcial de pendientes. Better Auth no las declara en `additionalFields`, así que el registro y la actualización de usuario no pueden escribirlas ni devolverlas; la API tampoco expone la huella de la política. Quitar un rol lo deja en NULL y versión 0. La reversión recupera las dos tablas con sus valores actuales.

La migración 0078 retiró `perfiles_usuario`, `revisiones_planificacion` y `planificacion_automatica`, que pasan a columnas de `autenticacion.usuarios`, y unió `preferencias_avisos` en `preferencias_usuario` (quedan 25 tablas). Perfil: `nombre`, `avatar` (obligatorio, con valor predeterminado), `idioma`, `zona_horaria`, `configuracion_inicial_en`, `perfil_version`, `perfil_creado_en` y `perfil_actualizado_en`. Planificación: `revision_planificacion` y `plan_automatico_revision`, `plan_automatico_fecha` y `plan_automatico_intentado_en`, las tres vacías (sin intentos) o completas. Preferencias de avisos: `anticipacion_plazo_minutos`, `anticipacion_bloque_minutos`, `enfriamiento_riesgo_minutos`, `avisos_version` y `avisos_actualizado_en`. Perfil, preferencias y avisos conservan versiones y fechas separadas. La revisión la avanzan los triggers de actividades, horas ocupadas, horario de estudio y límites de las preferencias, y un trigger `BEFORE UPDATE` de la cuenta al cambiar la zona horaria (el resto del perfil ya no la avanza); no cambia `actualizado_en`. Esa fila de la cuenta es el bloqueo del plan y del riesgo, con `FOR NO KEY UPDATE` para no detener a quien solo la referencia; por eso el borrado de cuentas toma `FOR UPDATE SKIP LOCKED` y el programador de avisos no la bloquea. La aplicación ya no puede borrar preferencias. La reversión recupera las cuatro tablas con sus valores actuales.

La migración 0081 retiró `claves_idempotencia` (quedan 21 tablas): ni la app ni el panel enviaban la cabecera `Idempotency-Key`, y la API la ignora. Repetir una creación con el mismo `id`, que genera el cliente y es la clave primaria, no crea otra fila. Se niega, sin cambiar nada, si hay una clave sin vencer con una petición en curso o creada en los últimos 5 minutos. La reversión recupera la tabla vacía.

La migración 0080 retiró `documentos_privacidad` y `consentimientos` (quedaron 22 tablas). Los textos legales quedan fijos en el código, en `packages/contracts/src/legal-documents.ts`: una sola copia que va en la APK y usan también la API y el panel. La cuenta guarda la última decisión sobre cada uno: `terminos_version` y `terminos_aceptados_en`; `privacidad_version` y `privacidad_aceptada_en`; y `consentimiento_ia_version`, `consentimiento_ia_decision` (`accepted` o `revoked`) y `consentimiento_ia_en`. Cada grupo está completo o vacío (CHECK). Solo la API las escribe y Better Auth no las declara. Una aceptación se conservó solo si su texto era exactamente el incluido (por huella SHA-256 del contenido); si alguna vigente era de otro texto, la migración se niega sin cambiar nada. El historial de decisiones queda solo en el respaldo. La reversión recupera las dos tablas con los textos del código y la última decisión de cada cuenta (ver `docs/LOCAL_DEVELOPMENT.md`).

La migración 0079 retiró `latido_procesos` (quedaron 24 tablas): la API pregunta la salud al worker por HTTP. Además, `notesia_app` solo puede cambiar de `configuracion_ia` las columnas que no la identifican (no `clave`, `tipo` ni `id`).

La migración 0076 unió `correos_recuperacion` y `correos_verificacion` en `autenticacion.correos_autenticacion`. `tipo` (`recovery` o `verification`) elige la clave de cifrado, por eso cada consulta de la cola, de reintentos y de salud filtra por él; el contenido se copia sin volver a cifrar. Solo la verificación exige `expira_en > creado_en` y un contenido de hasta 4096 bytes. La aplicación no puede borrar filas ni cambiar `tipo`. La reversión devuelve cada correo a su tabla.

> Better Auth usa sus propias tablas, renombradas vía configuración (`modelName`/`fields`) a `autenticacion.usuarios`, `autenticacion.cuentas`, `autenticacion.almacen_seguro` y `autenticacion.segundos_factores`; `usuarios.id` es la frontera del dominio. No hay tabla de verificaciones: se guardan cifradas en `almacen_seguro` (la migración 0067 retiró `autenticacion.verificaciones`).

### Académico

| Tabla | Función |
|---|---|
| `eventos_calendario` | Horas ocupadas: clases, trabajo y otros bloqueos del horario. |

### Actividades

| Tabla | Función |
|---|---|
| `actividades` | Tarea académica, examen, personal o rutina. |
| `subtareas` | Desglose simple. |

La migración 0071 retiró el historial de actividades (`historial_actividades`) y el control de tiempo (`registros_tiempo`). Antes de borrarlos copia a cada actividad su último cambio y suma el tiempo registrado al avance de las tareas abiertas, sin bajarlo ni completarlas (regla y diferencias en `docs/LOCAL_DEVELOPMENT.md`). Lo demás queda solo en el respaldo; la reversión recupera las dos tablas vacías y conserva el avance.

La migración 0069 retiró la racha: las tablas `dias_racha` y `progreso_descanso_racha`, su trigger y función sobre `actividades`, y los avisos `streak_at_risk` con sus envíos push. Esos datos quedan solo en el respaldo; la reversión recupera la estructura vacía.

### Disponibilidad y planificación

| Tabla | Función |
|---|---|
| `reglas_disponibilidad` | Ventanas semanales. |
| `planes` | Versiones, incluida vista previa `draft`. |
| `bloques_plan` | Segmentos asignados. |

La migración 0073 retiró `riesgos_plan`, `riesgos_actuales` y `trabajo_no_asignado`: el riesgo y el trabajo que no cabe se calculan en memoria y no se guardan. `planes` conserva la última comprobación de riesgo (`riesgo_revision_comprobada` y `riesgo_comprobar_en`) y los avisos `risk_alert` enviados sirven para no repetirlos. Activar los avisos o acortar su enfriamiento vacía `riesgo_comprobar_en` del plan activo (función `pedir_comprobacion_riesgo`). Lo retirado queda solo en el respaldo; la reversión recupera las tres tablas vacías.

La migración 0070 retiró «Un día diferente» (`excepciones_disponibilidad` y `ventanas_excepcion`) y las tareas repetidas (`series_actividades` y las columnas `serie_id` y `ocurre_el` de `actividades`). Las tareas de una serie quedan como tareas sueltas con todos sus datos. Un día futuro sin horas, hoy incluido en la zona de cada estudiante, pasa a ser la hora ocupada «Día sin estudio» de ese día local; un día futuro con horas propias detiene la migración, que lo nombra y no cambia nada. Lo demás queda solo en el respaldo; la reversión recupera la estructura vacía y conserva esas horas ocupadas.

### IA

| Tabla | Función |
|---|---|
| `configuracion_ia` | Conexiones a OpenAI, Anthropic o DeepSeek y, por caso de uso (asistente y configuración inicial), su proveedor, modelo, límites y precios. |
| `uso_ia` | Tokens, costo, latencia y estado de cada llamada, sin prompt ni respuesta. Conserva también los casos retirados. |
| `sesiones_asistente` | Conversaciones con el asistente (mensajes en `contenido` jsonb); una activa por estudiante, las cerradas quedan en el servidor. |

La migración 0072 unió `proveedores_ia` y `rutas_ia` en `configuracion_ia` y retiró el proveedor de respaldo (con `transiciones_ia`), las consultas sin respuesta (`sin_respuesta_ia`), las sugerencias editables (`sugerencias_asistente`; ahora son una lista fija en la API) y las rutas de los casos sin pantalla. Las claves se copian cifradas tal cual y cada proveedor conserva su id, que usa la auditoría. Lo retirado queda solo en el respaldo; la reversión recupera las cinco tablas con los proveedores, las dos rutas vigentes y las 50 sugerencias de 0061.

### Notificaciones y reportes

| Tabla | Función |
|---|---|
| `notificaciones` | Aviso en la app, lectura y estado de su envío push. |
| `dispositivos_push` | Teléfonos registrados, con el token cifrado. |
| `anuncios` | Avisos escritos desde el panel, para un estudiante o para todos; cada uno crea una notificación por destinatario y queda en la auditoría. |
| `reportes` | Problemas y sugerencias del estudiante; los atiende soporte. `historial` (JSONB) guarda en orden la creación, asignación, cambios de estado y respuestas. |

La migración 0075 retiró `historial_reportes`. Cada entrada de `reportes.historial` es `{id, action, actorId, detail, recordedAt}` (fecha en UTC con microsegundos) y la base la protege como bitácora: la aplicación solo puede añadir entradas válidas de una cuenta existente, no puede reescribirlas ni borrar el reporte, y la única excepción es dejar `actorId` en null cuando la cuenta ya no existe, lo que hace un trigger al borrarla. `actorId` es interno: el estudiante nunca recibe el historial y el panel muestra el correo del actor. El borrado en cascada de la cuenta del estudiante sigue eliminando sus reportes. La reversión recupera la tabla con todas las entradas.

La migración 0074 retiró la cola push (`envios_push`) y `bandeja_salida`. El envío pasa a `notificaciones`: `envio_estado` (`pending`, `sending`, `done`, `dead` o NULL si el aviso no sale como push), `envio_intentos`, `envio_disponible_en`, `envio_arrendado_hasta`, `enviado_en` y la traza (`traza_id`, `span_origen_id`). Hay un envío por aviso, a todos los teléfonos, y basta un éxito. Los avisos `plan_applied` dejan de crearse y los existentes se conservan. Solo vuelve a salir lo que seguía pendiente y los eventos pendientes crean antes su aviso (reglas y diferencias en `docs/LOCAL_DEVELOPMENT.md`). Lo demás queda solo en el respaldo; la reversión recupera las dos tablas y repone solo los envíos pendientes.

### Operación

| Tabla | Función |
|---|---|
| `auditoria` | Acciones sensibles. `categoria = 'admin'`: acciones del panel con actor, afectado y `detalle` (documento, proveedor de IA o sugerencia). `categoria = 'deletion'`: eliminación de cuentas sin identificadores directos, purgada al vencer su retención. Cada categoría tiene su forma por CHECK y la aplicación solo lee y añade. La migración 0068 unió `auditoria_admin` y `auditoria_eliminaciones`. |
| `public.migraciones` | Técnica: versión y suma de verificación de cada migración aplicada. |

## Relaciones

```mermaid
erDiagram
    usuarios ||--|| preferencias_usuario : configura
    usuarios ||--o{ actividades : gestiona
    actividades ||--o{ subtareas : contiene
    usuarios ||--o{ eventos_calendario : reserva
    usuarios ||--o{ reglas_disponibilidad : define
    usuarios ||--o{ planes : genera
    planes ||--o{ bloques_plan : contiene
    planes |o--o{ planes : deriva
    actividades ||--o{ bloques_plan : distribuye
    usuarios ||--o{ uso_ia : consume
    configuracion_ia |o--o{ configuracion_ia : usa_proveedor
    usuarios ||--o{ notificaciones : recibe
    usuarios ||--o{ reportes : crea
```

## Campos clave

### `actividades`

- `tipo`: `academic_task`, `exam`, `personal`, `routine`.
- `inicio_minimo`: no planificar antes.
- `fecha_limite`: fecha límite.
- `minutos_estimados`: estimación confirmada.
- `porcentaje_progreso`: 0–100.
- `prioridad`: baja, media, alta o crítica.
- `version`: sincronización optimista.
- `eliminado_en`: tombstone.
- `ultima_mutacion_id` y `ultima_mutacion_tipo`: último cambio de estado, avance o
  eliminación (`completed`, `reopened`, `cancelled`, `started`, `paused`,
  `progress_updated` o `deleted`), juntos por CHECK. El reenvío sin conexión de ese
  cambio se reconoce mientras `version` siga siendo la que dejó; uno anterior, o con
  otro contenido, recibe conflicto.

El trabajo restante sale solo de `minutos_estimados` y `porcentaje_progreso`.

### Onboarding y plan automático

`usuarios.configuracion_inicial_en` se marca al terminar la configuración inicial (franjas de estudio y horas ocupadas opcionales). Desde entonces el worker rehace y aplica el plan de hoy a 7 días cada vez que cambia `usuarios.revision_planificacion` o empieza un día nuevo, sin aviso `plan_applied`; las columnas `plan_automatico_*` guardan la revisión y el día ya planificados para no repetir el cálculo.

### Perfil, nombre y avatar

- `usuarios.nombre` y `usuarios.avatar` son la única copia del nombre visible y del avatar.
- `avatar` es el único dato del perfil declarado en Better Auth (campo adicional, para elegirlo al registrarse). Las demás columnas del perfil, de la planificación, del rol y de la eliminación no se declaran: sus rutas no las leen ni las escriben.
- Cada cuenta nueva recibe su fila de `preferencias_usuario` con los valores predeterminados.
- `usuarios.imagen` es columna de Better Auth; la aplicación no la usa ni la escribe.
- `usuarios.segundo_factor_habilitado` lo gestiona el plugin `twoFactor` de Better Auth; no se deriva de `segundos_factores` porque el plugin crea la fila sin verificar antes de habilitar y el método OTP habilita sin fila.

### Snapshots deliberados

- `segundos_factores.codigos_respaldo`: formato propio de Better Auth.
- columnas de costo de `uso_ia`: snapshot contable del precio vigente.

### `reglas_disponibilidad`

Una fila no cruza medianoche. Se divide cuando hace falta.

### `planes`

- `draft`: preview editable;
- `active`: versión aplicada;
- `superseded`: reemplazada;
- `rejected`: no aplicable.

`plan_base_id` referencia otro plan del mismo usuario; al borrar el plan base queda en `NULL` (`ON DELETE SET NULL (plan_base_id)`).

Un índice parcial permite solo un plan activo por usuario.

### `bloques_plan`

Cada bloque apunta a su actividad y a su plan y guarda inicio, fin y si está bloqueado. La API y el motor validan que no se solapen.

### Configuración IA

`configuracion_ia` tiene la clave primaria `clave` y dos formas de fila fijadas por `tipo` y sus CHECK:

- `provider`: `clave` es `openai`, `anthropic` o `deepseek`; lleva `id` (el afectado en la auditoría) y `clave_cifrada`, y ningún dato de uso.
- `use`: `clave` es `assistant_chat` u `onboarding_setup`; `proveedor_clave` apunta a la fila de su proveedor y lleva modelo, límites y presupuesto; los precios pueden faltar. No lleva `id` ni clave.

La DB guarda la API key como un sobre cifrado (AES-256-GCM con `AI_ENCRYPTION_KEY`, ligado al nombre del proveedor), nunca en texto. La aplicación puede leer, insertar y actualizar la tabla, no borrar; desde 0079 no puede cambiar `clave`, `tipo` ni `id`.

El modelo se almacena como string configurable. No se hardcodea “latest”.

## Datos sensibles

| Dato | Clasificación | Protección |
|---|---|---|
| Contraseña | Secreto | Solo hash Argon2id. |
| Sesión | Secreto | Hash servidor; token en SecureStore/cookie. |
| API key IA | Crítico | Secret manager/envelope; write-only. |
| Correo | Personal | Acceso limitado; no logs. |
| Actividad/agenda | Personal | No logs; minimizar ante IA. |
| Consentimiento | Legal | Versión y fecha en la cuenta; solo las escribe la API. |
| Auditoría | Sensible | Permiso admin y retención. |

## Índices esenciales

- usuario + estado + fecha límite en actividades;
- usuario + intervalo en eventos/bloques;
- plan activo parcial;
- notificaciones por usuario y fecha, y envíos push pendientes;
- auditoría del panel por fecha y eliminaciones por vencimiento.

## Constraints esenciales

- progreso 0–100;
- duraciones positivas;
- `termina_en > inicia_en`;
- plazo no anterior a inicio mínimo;
- una cuenta activa por correo;
- una cuenta de proveedor por `(proveedor_id, cuenta_id)`;
- una fila de IA por proveedor y por caso de uso, y cada uso con un proveedor que existe;
- un plan activo por usuario;
- cada decisión sobre un texto legal, completa o ausente;
- última mutación de una actividad y su tipo, siempre juntos.

## Soft delete

`actividades` usa `eliminado_en`. `eventos_calendario`, `reglas_disponibilidad` y `subtareas`
usan `archivado_en` (`actividades` conserva además esa columna).

No usan soft delete:

- auditoría;
- historial de reportes (dentro de cada reporte);
- uso IA.

## Alcance y autorización

Nunca:

```sql
SELECT * FROM actividades WHERE id = $1;
```

Siempre:

```sql
SELECT *
FROM actividades
WHERE id = $1
  AND usuario_id = $2
  AND eliminado_en IS NULL;
```

RLS puede añadirse como defensa en profundidad mediante ADR, pero no sustituye el scoping ni sus pruebas.

## Migraciones

- una migración por cambio coherente;
- no editar migraciones compartidas;
- expandir → migrar → contraer;
- índices grandes de forma concurrente cuando aplique;
- probar con DB limpia (`db:test:migrations:local`) y con datos
  (`db:test:migration-data:local`);
- documentar rollback lógico;
- actualizar este documento y el DDL de referencia.
