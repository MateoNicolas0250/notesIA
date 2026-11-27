# Desarrollo local

La app React Native CLI usa una API Bun/Hono conectada a PostgreSQL local. El cliente móvil nunca
se conecta directamente a la base.

## Base de datos

- Instancia verificada: PostgreSQL en `127.0.0.1:5432`.
- Base de desarrollo: `notesia_dev`.
- Rol de ejecución: `notesia_app`, sin privilegios de superusuario.
- El `DATABASE_URL` local está en `.env`, fuera del control de versiones. `.env.example`
  muestra solo el formato.
- `database/schema.sql` sigue siendo una referencia; la primera migración ejecutable
  es `packages/db/migrations/0001_auth.sql`.
- Nombres de esquemas, tablas y columnas en español. Better Auth se configura con
  `modelName`/`fields` para usar `autenticacion.usuarios`, `autenticacion.cuentas` y
  `autenticacion.almacen_seguro`. Las sesiones y las verificaciones se guardan
  cifradas y con clave HMAC; no se crean tablas para ellas.
- La base local persistente es `notesia_dev`. Las pruebas de integración corren contra
  ella y limpian los usuarios de prueba que crean. Las pruebas de migración (desde
  cero y con datos) crean y eliminan bases locales aisladas; no sustituyen `notesia_dev`.

La creación de la base y del rol fue manual para este equipo. En otro equipo, crear una
base dedicada y un rol con permiso de conexión; después completar `.env` con esos datos.
Para desarrollo local, `.env` contiene `NODE_ENV=development`; el valor
predeterminado de registro es cerrado. `ALLOW_SIGNUP=true` requiere además
`SMTP_HOST` y `SMTP_FROM`, porque cada alta debe verificar el correo antes de
crear una sesión. `BETTER_AUTH_SECRET` es local y privado.

La API escucha solo en `127.0.0.1:3000` por defecto. En producción exige declarar
`API_HOST` explícitamente; un contenedor servido por un proxy normalmente usa
`API_HOST=0.0.0.0`. `PORT` acepta un puerto TCP válido y
`API_SHUTDOWN_GRACE_SECONDS` controla, entre 1 y 60 segundos, cuánto espera el
servidor a las conexiones activas antes de cerrarlas. Ante `SIGTERM` o `SIGINT`,
la API detiene el monitor operativo, deja de aceptar conexiones y cierra sus dos
pools de PostgreSQL.

Los scripts de migración y restauración aceptan directamente solo PostgreSQL en
loopback, puerto 5432 y la base esperada. GitHub Actions usa un contenedor de servicio,
cuya dirección vista por PostgreSQL no es loopback. En ese entorno el workflow marca
la base efímera con el identificador del run; los scripts aceptan la excepción solo
cuando `CI`, `GITHUB_ACTIONS`, el formato del marcador y el comentario de la base
coinciden. Un marcador ausente o distinto conserva el rechazo del destino.

Las migraciones se aplican como administrador **solo** a
`127.0.0.1:5432/notesia_dev`. El script comprueba el destino, ejecuta todo en una
transacción, verifica el hash de cada archivo y registra lo aplicado en
`public.migraciones`:

```bash
bun run db:migrate:local
bun run db:test:migrations:local
bun run db:test:migration-data:local
bun run db:test:restore:local
bun run test:performance:local
```

`db:test:restore:local` cifra un volcado de `notesia_dev`, prueba que una clave
equivocada falla, lo restaura en una base local aislada, comprueba migraciones y
tablas y elimina el archivo y la base de prueba. Para crear un respaldo duradero,
guardar `BACKUP_ENCRYPTION_KEY` de 32 bytes en base64 fuera del repositorio y usar
`bun run db:backup:local /ruta/segura/notesia.enc`. El archivo se crea con modo
`0600`; el volcado nunca se escribe en claro. Solo acepta la base local verificada.
`test:performance:local` mide por HTTP el p95 de lista, creación de actividades y
preview con una carga sintética y limpia su usuario al terminar. La metodología
y el último resultado están en `docs/PERFORMANCE_LOCAL.md`.

Las migraciones `0001` a `0007` crearon autenticación, perfil, materias, actividades,
subtareas y eventos fijos con nombres en inglés; `0008` renombra esquemas, tablas,
columnas, índices, restricciones y trigger al español sin tocar datos. `0009` a `0017`
añaden disponibilidad, planes, tiempo real, progreso, preferencias, periodos,
claves de idempotencia, outbox, avisos internos y revisión
transaccional de sus fuentes (`0071` retiró el tiempo real y el historial de
actividades; `0081`, las claves de idempotencia). El rol
`notesia_app` solo tiene uso de los esquemas y operaciones sobre sus tablas. Desde `0078`
el perfil son columnas de la cuenta; un trigger crea sus preferencias en la misma
transacción que el usuario Better Auth.
`0023` añade proveedores de IA con clave cifrada, rutas por caso y uso auditado sin
guardar prompts ni respuestas. `AI_ENCRYPTION_KEY` debe contener 32 bytes aleatorios
en base64 para configurar proveedores; se conserva fuera del repositorio y se respalda
junto con la base, porque perderla impide descifrar las claves ya configuradas.
`0024` añade versión a roles y exige reautenticación en las mutaciones de rol y
configuración de IA. El primer administrador se provisiona fuera de la API: desde la
migración 0077 el rol son columnas de la cuenta, y se asigna como dueño de la base con
`update autenticacion.usuarios set rol = 'admin', rol_version = 1,
rol_asignado_en = now(), rol_actualizado_en = now() where correo = '...';`.
`0075` guarda el historial de cada reporte en el propio reporte (solo admite entradas
nuevas), `0076` une los correos de recuperación y verificación en
`correos_autenticacion` y `0077` pasa el rol y la solicitud de eliminación a la cuenta.
`0078` pasa el perfil, la revisión y el estado del planificador a la cuenta y une las
preferencias de avisos en `preferencias_usuario` (25 tablas); desde ella solo la zona
horaria del perfil hace replanificar. `0079` retira el latido del worker (24 tablas) e
impide a la aplicación cambiar `clave`, `tipo` o `id` de la configuración de IA. `0080` pasa
los textos legales al código y la última decisión sobre cada uno a la cuenta (22 tablas;
ver «Textos legales (0080)»). `0081` retira `claves_idempotencia` (21 tablas): solo guardaba
respuestas de 24 horas y no se copia. Se aplica con la API y el worker detenidos; si hay una
clave sin vencer con una petición en curso o creada en los últimos 5 minutos, falla con
`0081 refused` sin cambiar nada (detener la API anterior y reintentar). Su reversión recupera
la tabla vacía. `0082` retira
el segundo factor (20 tablas): su secreto y sus códigos de respaldo no se copian; la reversión
recupera la estructura vacía. Los
ejecutores abren siempre la transacción en `read committed`.
Las cinco se aplican con la API y el worker detenidos, conservan todos los datos y tienen
reversión en `packages/db/rollback`, que se ejecuta de la más nueva a la más antigua con
el código anterior desplegado.
`0025` añade preferencias versionadas de avisos y notificaciones internas de plazo,
bloque y riesgo. El worker comprueba anticipación, estado activo, zona horaria,
horas silenciosas y enfriamiento; los avisos de plazo y bloque tienen índices
únicos. Si todo el
intervalo de anticipación cae dentro de horas silenciosas, el aviso puede no
emitirse. La aplicación consulta estos avisos desde el buzón interno.
`0026` conserva el esquema histórico de dispositivos y envíos push. Ese canal no
forma parte del despliegue elegido: el cliente no registra dispositivos, la API no
acepta tokens y el worker no carga un proveedor externo.
`0027` añade arrendamientos renovables a las claves de idempotencia. Un intento
abandonado se puede reclamar después de dos minutos; el propietario anterior no
puede completar la respuesta cuando pierde el arrendamiento. `0081` retiró este mecanismo.
`0028` añade solicitud, cancelación, purga y auditoría de eliminación de cuenta.
La migración no borra cuentas existentes; las rutas y el worker quedan inactivos
hasta configurar la política aprobada en ambas aplicaciones.
`0029` añadió series finitas de actividades; `0070` las retiró.
`0030` indexa el tiempo de uso de IA para agregados administrativos acotados a
31 días UTC. `0031` añade suspensión versionada de cuentas y paginación por fecha
de creación. `GET /v1/admin/users` y `PUT /v1/admin/users/:userId/suspension`
exigen rol admin y sesión posterior al rol; la mutación pide origen, contraseña y confirmación.
La suspensión revoca sesiones y bloquea nuevos inicios hasta reactivar.
`0032` guardaba el último latido del worker; `0079` lo retiró (ver más abajo).
`0033` permite repetir una alerta de riesgo una vez vencido el enfriamiento.
El worker evita duplicarla evaluando y avisando con el plan activo bloqueado (ver
`0073`); los índices de plazo y bloque siguen evitando sus duplicados.
`0034` añadió la eliminación lógica de actividades (su evento en el historial se
retiró con `0071`). La API marca `eliminado_en` sin romper referencias; las
consultas de agenda y el planificador excluyen esa actividad.
`0035` añadió una evaluación de riesgo actual por tarea y la última comprobación
de cada plan. La comprobación sigue en `planes`; la tabla de evaluaciones la retiró
`0073`. Su rollback requiere intervención manual.
`0036` guarda precios de entrada y salida por millón de tokens USD en cada ruta
de IA y copia esos precios a cada uso nuevo. El costo usa aritmética decimal;
las filas históricas sin precios conservan costo desconocido. Su rollback manual
se niega cuando ya existen precios configurados o registros de uso.
`0037` registraba las respuestas manuales del gateway de IA sin identidad ni
contenido; `0072` las retiró.
`0038` añade la preferencia histórica `push_habilitado`. El buzón interno sigue
guardándose en PostgreSQL cuando los avisos están habilitados. El programador
vuelve a comprobar los avisos generales al insertar cada aviso, incluso si se
desactivaron durante su búsqueda.
`0043` añade continuidad de trazas a outbox, correos de recuperación y envíos
push (desde `0074`, en la notificación) mediante dos identificadores opacos validados. Las columnas son anulables
para conservar trabajos existentes. La API responde un `traceparent` W3C y API y
worker emiten spans JSON de nombres cerrados sin SQL, parámetros ni contenido
privado. La operación y el rollback están descritos en `docs/OBSERVABILITY.md`.
`0044` crea la cola cifrada de correos de verificación con expiración, reintentos
acotados y continuidad de traza. El rol de la app no puede borrar sus filas; el
worker elimina el enlace cifrado al entregar, vencer o agotar reintentos. Su
rollback manual se niega mientras exista cualquier registro.
`0045` añadió la transición `cancelled`. Cancelar conserva el progreso y reactivar
recupera `in_progress` cuando corresponde. La migración solo amplió una restricción
del historial, retirado en `0071`, y no transformó datos.
`0046` desactiva el canal push externo y elimina los tokens cifrados históricos.
Las tablas se conservan para que la migración sea compatible con instalaciones
existentes; no se exponen en la aplicación ni se procesan desde el worker.
El worker purga por lotes las sesiones y los contadores caducados del almacén
seguro. Una prueba de integración verifica que conserva las filas aún vigentes.
`0067` retira `autenticacion.verificaciones`, que Better Auth no usa. Si hay filas
sin caducar, falla sin cambiar nada; las caducadas se descartan. Su rollback manual
recrea la tabla vacía con su índice y permisos.

`0070` retira «Un día diferente» y las tareas repetidas:

- las tareas de una serie quedan como tareas sueltas con todos sus datos; la serie y
  su vínculo quedan solo en el respaldo;
- un día futuro sin horas (hoy incluido, en la zona de cada estudiante) pasa a ser la
  hora ocupada «Día sin estudio» de ese día local completo, que el estudiante puede
  editar o borrar. Si el horario semanal de ese día cruza la medianoche, sus horas
  del día siguiente vuelven a estar disponibles;
- los días pasados se descartan;
- se aplica con la API y el worker detenidos, como hace el lanzador. Con el worker
  revisando riesgos, la migración podría quedarse esperando sin que PostgreSQL
  detecte el interbloqueo;
- un día futuro con horas propias no tiene equivalente. La migración falla con
  `0070 refused` y nombra cada uno (`user <id> on <fecha> (HH:MM-HH:MM)`). No cambia
  nada: como todo lo pendiente va en una sola transacción, tampoco queda aplicada
  ninguna otra migración, y `iniciar-notesia-local.sh` se detiene ahí.

Para revisar esos días, antes de volver a migrar y con la API y el worker detenidos,
ejecutar como `postgres`. `horario_semanal` es lo que valdrá ese día sin sus horas
propias (una hora mayor que 24:00 termina al día siguiente):

```sql
with futuros as (
  select e.usuario_id, e.fecha, p.zona_horaria
  from dominio.excepciones_disponibilidad e
  join dominio.perfiles_usuario p on p.usuario_id = e.usuario_id
  where e.fecha >= (now() at time zone p.zona_horaria)::date
)
select f.usuario_id, f.zona_horaria, f.fecha,
  string_agg(to_char(make_interval(mins => v.minuto_inicio::integer), 'HH24:MI') || '-'
    || to_char(make_interval(mins => v.minuto_fin::integer), 'HH24:MI'), ', '
    order by v.posicion) as horas_del_dia,
  (select string_agg(to_char(make_interval(mins => r.minuto_inicio::integer), 'HH24:MI') || '-'
      || to_char(make_interval(mins => r.minuto_fin::integer), 'HH24:MI'), ', '
      order by r.minuto_inicio)
    from dominio.reglas_disponibilidad r
    where r.usuario_id = f.usuario_id and r.archivado_en is null
      and r.dia_semana = extract(isodow from f.fecha)) as horario_semanal
from futuros f
join dominio.ventanas_excepcion v on v.usuario_id = f.usuario_id and v.fecha = f.fecha
group by f.usuario_id, f.zona_horaria, f.fecha
order by f.usuario_id, f.fecha;
```

Resolver cada día según lo que decida su estudiante, siempre por usuario y fecha, y
volver a migrar:

```sql
-- No estudiar ese día: la migración lo convierte en hora ocupada.
delete from dominio.ventanas_excepcion where usuario_id = '<id>' and fecha = '<fecha>';

-- Usar el horario semanal: se descartan sus horas propias.
delete from dominio.excepciones_disponibilidad
where usuario_id = '<id>' and fecha = '<fecha>';
```

Si quería estudiar menos que en su horario semanal, usar la segunda opción y, ya
migrado, añadir horas ocupadas sobre lo que no quiera usar. Las horas propias fuera
del horario semanal no tienen equivalente. Estos borrados no avanzan la revisión de
planificación: el worker rehace el plan en el siguiente cambio o día. La reversión
manual recupera la estructura vacía y conserva las horas ocupadas creadas.

`0071` retira el historial de actividades (`historial_actividades`, la pantalla «Ver
historial» y `GET /v1/activities/:id/history`) y el control de tiempo
(`registros_tiempo` y las rutas `/v1/time-entries`). El Excel de la cuenta ya no trae
esas dos hojas.

- Cada actividad guarda en `ultima_mutacion_id` y `ultima_mutacion_tipo` su último
  cambio de estado, avance o eliminación, copiado del historial: así se siguen
  reconociendo los reenvíos de la cola sin conexión. Basta el último, porque un
  reenvío solo se acepta mientras la versión sea la que dejó ese cambio. Única
  diferencia: un identificador de mutación reutilizado a propósito en otra tarea u
  otro cambio posterior (la app no lo hace) se valida como un cambio nuevo, con su
  versión, en lugar de rechazarse por repetido.
- El tiempo de los registros cerrados pasa al avance de las tareas abiertas
  (también las archivadas) con estimación, sin bajarlo ni completarlas. No cambian
  las completadas, canceladas, eliminadas o sin estimación, ni cuentan los
  cronómetros abiertos. Se elige el avance (99 % como máximo) cuyo trabajo restante
  queda más cerca del que calculaba el planificador sin bajar de él.
- Cada tarea con avance nuevo salta 1000 versiones y avanza la revisión del plan, así
  que el worker lo rehace. Un cambio suyo que siguiera en la cola sin conexión,
  incluso uno ya aplicado cuya respuesta se perdió, queda como conflicto en
  «Cambios sin conexión»: no se aplica ni se repite. Subir solo una versión no
  bastaba, porque la cola encadena versiones y admite 100 cambios. En las demás
  tareas los reenvíos responden igual que antes.
- El planificador pasa a `deterministic-v3`: el trabajo restante es
  `ceil(estimado × (100 − avance) / 100)`. Para las tareas sin tiempo registrado el
  resultado es el mismo que antes.

Diferencias del trabajo restante respecto a antes de migrar:

| Caso | Diferencia |
|---|---|
| Estimación de hasta 100 min | Ninguna. |
| Estimación mayor | Puede quedar hasta `ceil(estimación / 100) − 1` min más, nunca menos: 2 min hasta 240 de estimación, 4 hasta 480 y 14 hasta 1440. La cota de 14 min solo vale para estimaciones de hasta 1440; por encima crece con esa misma fórmula. |
| Tiempo registrado igual o mayor que lo estimado | Antes no se planificaba. Ahora queda al 99 % con `ceil(estimación / 100)` min (1 min hasta 100; 15 con 1440; el intervalo de 1 a 15 min solo vale para estimaciones de hasta 1440). Si es menos que la sesión mínima aparece sin ubicar y, con fecha límite, en riesgo alto (puede generar un aviso). El aviso de riesgo se repite tras cada periodo de enfriamiento hasta completar la tarea. Se resuelve completándola. |
| Reabrir una completada o reactivar una cancelada | El tiempo registrado antes ya no descuenta. |
| Añadir o cambiar la estimación, o bajar el avance | El trabajo restante sale solo del avance. |

Se aplica con la API y el worker detenidos, con respaldo previo (es la única copia del
historial y del tiempo) y publicando juntos API, worker, panel y APK. La reversión
manual recupera las dos tablas vacías; el avance sumado se queda. Para ver antes de
migrar qué tareas cambiarán, ejecutar como `postgres` (`supera`: quedarán al 99 %;
con estimaciones de más de 100 min alguna puede no cambiar por redondeo):

```sql
with registrado as (
  select usuario_id, actividad_id, sum(duracion_segundos) / 60 as minutos
  from dominio.registros_tiempo
  where termina_en is not null
  group by usuario_id, actividad_id
)
select a.usuario_id, a.id, a.minutos_estimados, a.porcentaje_progreso, r.minutos,
  r.minutos >= a.minutos_estimados as supera
from dominio.actividades a
join registrado r on r.usuario_id = a.usuario_id and r.actividad_id = a.id
where a.eliminado_en is null and a.estado not in ('completed', 'cancelled')
  and a.minutos_estimados is not null
  and greatest(0, a.minutos_estimados - r.minutos)
    < (a.minutos_estimados::bigint * (100 - a.porcentaje_progreso) + 99) / 100
order by a.usuario_id, a.id;
```

`0072` une `proveedores_ia` y `rutas_ia` en `configuracion_ia` (una fila por proveedor
y por caso de uso) y retira el proveedor de respaldo, las transiciones, las consultas
sin respuesta y las sugerencias editables. Quedan 38 tablas.

- Cada API key cifrada se copia tal cual (su cifrado va ligado al nombre del
  proveedor) y cada proveedor conserva su id, que usa la auditoría. No hay que volver
  a escribir las claves; `AI_ENCRYPTION_KEY` no cambia.
- Solo pasan los usos `assistant_chat` y `onboarding_setup`. Los otros cinco casos no
  los usaba ninguna pantalla: se retiran sus rutas y
  `POST /v1/ai/:useCase/suggestions`. `uso_ia` conserva todas sus filas, también las de
  esos casos, y el panel las sigue mostrando.
- Sin proveedor de respaldo, un fallo del proveedor pasa a la alternativa manual. El
  panel ya no muestra «Sin respuesta» y la API deja de aceptar `alternate`.
- El chat muestra tres sugerencias al azar de una lista fija en la API, igual a las 50
  de `0061`. Las ediciones del panel y `/v1/admin/assistant-suggestions` desaparecen.
  La auditoría muestra el texto guardado en cada acción, o «Ya no existe» si no lo
  tiene.

Se aplica con la API y el worker detenidos, con respaldo previo (es la única copia de
lo retirado) y publicando juntos API, worker y panel. La reversión manual recupera las
cinco tablas con los proveedores, las dos rutas vigentes (sin respaldo) y las 50
sugerencias de `0061`; las demás quedan vacías.

`0073` retira `riesgos_plan`, `riesgos_actuales` y `trabajo_no_asignado`. Quedan
35 tablas.

- El worker calcula el riesgo en memoria y, en la misma transacción, crea los avisos
  `risk_alert`: como mucho uno por tarea en cada periodo de enfriamiento. Comprueba un
  plan activo al cambiar sus fuentes, cada 15 minutos y justo cuando vence un
  enfriamiento que retuvo un aviso. Activar los avisos o acortar el enfriamiento pide
  comprobarlo en la siguiente vuelta (dos disparadores nuevos).
- No hay traspaso: aplicar la migración no repite los avisos recientes ni pierde los
  pendientes.
- Diferencias con lo anterior: si una tarea vuelve a subir a riesgo alto dentro del
  enfriamiento, ya no se adelanta otro aviso (los siguientes siguen contando desde el
  último enviado); y no se avisa con una evaluación anterior, así que al terminar el
  horizonte de un plan no sale un último aviso.
- Los planes (`/v1/plans/*`) dejan de devolver `risk` y `unscheduled`, y el Excel de la
  cuenta pierde las hojas «Trabajo sin asignar», «Riesgos de planes» y «Riesgos
  actuales». `GET /v1/risk-assessments` no cambia.

Se aplica con la API y el worker detenidos, con respaldo previo (es la única copia de
lo retirado) y publicando juntos API, worker y APK: una APK anterior exige `risk` y
`unscheduled`. La reversión manual recupera las tres tablas vacías; el primer cálculo
del código anterior puede repetir un aviso de riesgo alto dentro del enfriamiento.

`0074` retira `envios_push` (la cola push) y `bandeja_salida`. Quedan 33 tablas. La cola
sin conexión del móvil no cambia.

- El estado del envío (estado, intentos, próxima fecha y arrendamiento) pasa a
  `notificaciones`: un envío por aviso, a todos los teléfonos del estudiante, y basta un
  éxito para terminarlo.
- Aplicar un plan ya no crea el aviso `plan_applied`. Los anteriores se conservan y se
  siguen mostrando.
- Traspaso: solo vuelve a salir lo que seguía pendiente. Un aviso con algún envío ya hecho
  o descartado queda terminado, aunque otro teléfono siguiera pendiente; si todos agotaron
  sus intentos, queda agotado; sin envíos, no sale. Lo pendiente conserva la programación
  del primer envío pendiente y los intentos del que menos llevaba; con solo envíos a
  medias, se reserva hasta que venza el último arrendamiento.
- Cada evento pendiente de la bandeja de salida crea su aviso en la app (si el estudiante
  tiene los avisos activados); solo sale como push si es de las últimas 24 horas. Los
  agotados no crean aviso.
- Diferencias con lo anterior: si un teléfono recibe el aviso y otro falla, el que falló no
  se reintenta; un teléfono registrado mientras el envío sigue pendiente también lo recibe;
  y la salud del sistema cuenta un envío por aviso, sin la cola de eventos internos.

Se aplica con la API y el worker detenidos, con respaldo previo (es la única copia del
historial de envíos y eventos) y publicando juntos API, worker y panel: un panel anterior
exige la cola `outbox` en la salud del sistema. La reversión manual repone un envío por
teléfono solo para lo que seguía pendiente y un evento ya procesado por cada aviso
`plan_applied`.

### Textos legales (0080)

`0080` retira `documentos_privacidad` y `consentimientos`. Quedan 22 tablas. Los textos
(términos en versión 1; privacidad e IA en versión 2, con los anteriores archivados en
`legal-documents-previous.ts`) van fijos en
`packages/contracts/src/legal-documents.ts` y la cuenta guarda la última decisión sobre cada
uno, con versión y fecha. El historial de decisiones y los demás textos quedan solo en el
respaldo.

- Una aceptación vigente (la última decisión de la cuenta sobre ese tipo) solo se conserva si
  el texto aceptado es exactamente la versión 1 publicada, en español: se compara la huella SHA-256 del
  contenido, no el id ni la versión. Si alguna es de otro texto, aunque cambie un salto de
  línea, la migración falla con `0080 refused`, nombra cada documento y cuántas cuentas lo
  tienen aceptado, y no cambia nada (como todo lo pendiente va en una transacción, tampoco
  queda aplicada ninguna otra migración).
- Una revocación de IA sobre la versión 1 sigue revocada. Una revocación sobre otro
  texto no se traslada: la cuenta queda sin decisión de IA, que también impide usarla.
- Sin documentos o sin decisiones, migra sin más.

Antes de migrar, con la API y el worker detenidos, ejecutar como `postgres`. Sin filas, la
migración no se negará:

```sql
with incluidos (tipo, huella) as (
  values
    ('ai', 'f215f44aeffc491f4b1a85aeaefa90bf4a646a5069e4b5476619a92f1176eb7d'),
    ('privacy', '8d1b5e083240fccdc58a75d77dc60d1a0e74f24028ab47fc3584075b874ef7e8'),
    ('terms', 'c576a9fa83f02fe9c76403cbdc6de30d4f566e427520bb669de293639c8857e9')
), ultimas as (
  select distinct on (c.usuario_id, d.tipo) c.usuario_id, c.decision, d.id, d.tipo,
    d.version, d.idioma, d.contenido
  from dominio.consentimientos c
  join dominio.documentos_privacidad d on d.id = c.documento_id
  order by c.usuario_id, d.tipo, c.orden desc
)
select u.tipo, u.version, u.idioma, u.id as documento_id, count(*) as cuentas
from ultimas u
left join incluidos i on i.tipo = u.tipo and u.idioma = 'es'
  and i.huella = encode(sha256(convert_to(u.contenido, 'UTF8')), 'hex')
where u.decision = 'accepted' and i.tipo is null
group by u.tipo, u.version, u.idioma, u.id
order by u.tipo, u.idioma, u.version;
```

La migración solo mira lo aceptado. Para saber además si lo publicado es la versión 1 que
reconoce, comparar con esas huellas la de la última versión publicada de cada tipo; una
distinta que nadie haya aceptado no detiene la migración, pero dejaría de mostrarse:

```sql
select distinct on (tipo, idioma) tipo, idioma, version, id,
  encode(sha256(convert_to(contenido, 'UTF8')), 'hex') as huella
from dominio.documentos_privacidad
where publicado_en is not null
order by tipo, idioma, version desc;
```

En producción, la primera vez que se aplica, una negativa significa que lo aceptado no es la
versión 1 que reconoce: no borrar nada y revisar los textos. Al volver a aplicarla después de
revertirla puede negarse por otra razón (ver «Volver a aplicar 0080»). Solo en una base de desarrollo con documentos de prueba, ejecutar
como `postgres` lo siguiente por cada fila de la comprobación. Borra las decisiones de ese
tipo de las cuentas afectadas, que tendrán que aceptar otra vez; después repetir la
comprobación y volver a migrar:

```sql
delete from dominio.consentimientos c
using dominio.documentos_privacidad d
where d.id = c.documento_id and d.tipo = '<tipo>'
  and c.usuario_id in (
    select usuario_id from dominio.consentimientos where documento_id = '<documento_id>');
```

Se aplica con la API y el worker detenidos, con respaldo previo (es la única copia del
historial) y publicando juntos API, panel y APK: una APK anterior pide los textos a la API y
sigue funcionando mientras no cambien; el panel anterior intenta usar rutas que ya no existen.
La reversión manual recupera las dos tablas, publica los textos del código y reconstruye la
última decisión de cada cuenta. El SQL no repite los textos: se cargan antes, en la misma
sesión, con un código que tenga todas las versiones que alguien haya aceptado (las vigentes y
las de `legal-documents-previous.ts`):

```bash
{ bun packages/db/scripts/legal-documents-sql.ts
  cat packages/db/rollback/0080_textos_legales_en_codigo.sql
} | psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d notesia_dev
```

#### Volver a aplicar 0080 después de revertirla

La reversión publica todas las versiones, así que el código anterior pide aceptar la última.
`0080` solo reconoce la versión 1: si alguna cuenta tiene aceptada una posterior (de antes de
revertir o aceptada después), vuelve a negarse con `0080 refused`, nombra esas versiones y no
cambia nada. Para volver a aplicarla, con la API y el worker detenidos, respaldo previo y como
`postgres`:

1. Guardar la constancia de las decisiones sobre versiones posteriores. El archivo contiene
   datos privados: conservarlo junto al respaldo, nunca en el repositorio.

```sql
\copy (select c.usuario_id, d.tipo, d.version, c.decision, c.registrado_en from dominio.consentimientos c join dominio.documentos_privacidad d on d.id = c.documento_id where d.version > 1 order by 1, 2, c.orden) to 'consentimientos-posteriores.csv' with (format csv, header)
```

2. Borrar solo las aceptaciones de versiones posteriores:

```sql
delete from dominio.consentimientos c
using dominio.documentos_privacidad d
where d.id = c.documento_id and d.version > 1 and c.decision = 'accepted';
```

3. Volver a migrar. Esas cuentas tendrán que aceptar otra vez la versión vigente. Una
   revocación de IA sobre una versión posterior no se traslada: la cuenta queda sin decisión
   de IA, que también impide usarla.

`db:test:migration-data:local` crea una base temporal hasta `0066`, la llena con las
filas sintéticas de `packages/db/scripts/migration-data-seed.sql`, aplica lo pendiente
y comprueba que lo que se queda no cambia. Cada migración posterior que retire o
transforme datos añade su caso en `packages/db/scripts/migration-data-cases.ts`.

## Ejecutar

### Inicio rápido con Kitty

Para levantar todo el entorno local con una sola orden:

```bash
./iniciar-notesia-local.sh
# Equivalente:
bun run dev:kitty
```

El lanzador comprueba `.env`, Bun, Kitty, PostgreSQL, Android SDK y JDK 17; instala
dependencias si faltan, aplica las migraciones locales pendientes y rechaza puertos
ocupados para evitar procesos duplicados. Después abre una ventana de Kitty con
cinco pestañas: API, worker, admin, Metro y Android. La última espera un teléfono
USB autorizado, configura `adb reverse`, compila de forma incremental e instala y
abre `ec.notesia.planner`. Si aún no conectaste el teléfono, las otras cuatro
pestañas continúan funcionando.

Para comprobar los requisitos sin abrir ninguna ventana:

```bash
./iniciar-notesia-local.sh --check
```

Cerrar la ventana **NotesIA local** detiene sus procesos. PostgreSQL sigue siendo
el servicio local compartido del sistema.

### Inicio rápido en Windows

`iniciar-notesia-local.sh` no se ejecuta en Windows: depende de bash, Kitty,
`systemctl`, `ss`, `pgrep` y `pg_isready`. La variante
`iniciar-notesia-local.ps1` reproduce sus comprobaciones con PowerShell y abre
API, worker, admin, Metro y Android en pestañas de Windows Terminal. Si Windows
Terminal no está instalado, abre cinco ventanas de PowerShell.

```powershell
.\iniciar-notesia-local.ps1
.\iniciar-notesia-local.ps1 -Check
.\iniciar-notesia-local.ps1 -Help
```

Si la política de ejecución bloquea el archivo, usar
`powershell -ExecutionPolicy Bypass -File .\iniciar-notesia-local.ps1` o
`bun run dev:windows`.

El script requiere Bun, Node.js 20.12 o superior (recomendado 22 LTS),
PostgreSQL, JDK 17 y Android platform-tools en el `PATH`. Node es necesario
porque Metro y Vite se ejecutan con Node; con versiones anteriores falla
`util.styleText`. Detecta la raíz del SDK en `ANDROID_HOME`, `ANDROID_SDK_ROOT` o
`%LOCALAPPDATA%\Android\Sdk` (debe contener la carpeta `platform-tools`), y
busca JDK 17 en `JAVA_HOME`,
`NOTESIA_JAVA_HOME` o las rutas habituales de Temurin, Microsoft y Corretto.
Como las migraciones se conectan como `postgres` por TCP, si la autenticación
falla el script pide la contraseña y la usa mediante `PGPASSWORD` solo durante
la migración; después la elimina del entorno para que las pestañas hijas no la
hereden. Si falta `apps/mobile/android/app/debug.keystore` (está fuera de Git),
el script lo genera con `keytool` del JDK 17. Los secretos de `.env` no se
generan automáticamente.

### Inicio manual

Desde la raíz del proyecto:

```bash
bun install
bun run dev:api
```

En otra terminal, iniciar el worker de avisos internos:

```bash
bun run dev:worker
```

El worker responde su salud en `http://127.0.0.1:3101/health` y la API le pregunta ahí
para el panel y las alertas. Fuera de producción no hace falta configurar nada; para otro
puerto, definir `WORKER_HEALTH_PORT` en ambos (o `WORKER_HEALTH_URL` en la API).

En otra terminal, iniciar el panel administrativo:

```bash
bun run dev:admin
```

El acceso local queda en `http://127.0.0.1:5173/login`. Definir
`ADMIN_ORIGIN=http://127.0.0.1:5173` en `.env`; Vite envía `/v1` a la API local.
La cuenta administradora entra con correo y contraseña. Si recibió el rol con la sesión
abierta, el panel le pide iniciar sesión otra vez.

En otra terminal, iniciar Metro en el puerto 8082:

```bash
bun run dev:mobile
```

Si la terminal ya está en `apps/mobile`, el comando equivalente es `bun run start`.
`dev:mobile` solo existe en el `package.json` de la raíz.

En una tercera terminal, con el dispositivo Android conectado por USB, instalar y abrir la app nativa:

```bash
adb reverse tcp:3000 tcp:3000
adb reverse tcp:8082 tcp:8082
cd apps/mobile
JAVA_HOME=/usr/lib/jvm/java-17-openjdk bun run android
```

Después de la instalación inicial, Metro recarga los cambios de JavaScript. La API local
se configura en `apps/mobile/src/core/config/api.ts`. El puerto 8082 evita interferir
con la otra app de Metro en 8081. La app usa el paquete Android `ec.notesia.planner`.

Comprobaciones:

```bash
bun run lint
bun run contracts:check
bun run typecheck
bun run test
bun run test:admin:e2e
bun run build
bun run test:bundle-secrets
(cd apps/mobile/android && JAVA_HOME=/usr/lib/jvm/java-17-openjdk ./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a)
(cd apps/mobile/android && JAVA_HOME=/usr/lib/jvm/java-17-openjdk ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a -PNOTESIA_API_BASE_URL=https://api.example.invalid/v1)
```

Antes de ejecutar la suite de integración local, detener cualquier instancia de
`dev:worker`: el worker consume deliberadamente las mismas colas persistentes que
las pruebas verifican. CI usa una base y procesos exclusivos.

`contracts/openapi.yaml` se genera con `bun run contracts:generate` a partir de
las 109 rutas explícitas de Hono y los esquemas Zod. También describe las ocho
operaciones de autenticación permitidas, incluida la verificación de correo. `contracts:check` compara el archivo con
el código y falla si una ruta Hono o el filtro de Better Auth cambian sin actualizar su
contrato. Las restricciones cruzadas y respuestas de autenticación se validan
además mediante las pruebas de integración. Otras rutas de Better Auth, como
`update-user` y `delete-user`, devuelven `404`: los cambios de perfil pasan por
la ruta versionada y la eliminación por una solicitud con auditoría.

## Alcance actual

`GET /v1/health` verifica el proceso API y `GET /v1/ready` verifica también la base.
Todas las respuestas `/v1` llevan `Cache-Control: no-store` y
`X-Content-Type-Options: nosniff`. La prueba de seguridad HTTP recorre más de 90
rutas privadas sin sesión y las 16 rutas administrativas con una sesión de
estudiante; también comprueba acceso entre cuentas a trabajo y avisos, y que la
ruta histórica de registro de dispositivos permanece deshabilitada. Se ejecuta dentro
de `bun run test` con cuentas sintéticas que se eliminan al terminar.
Tras construir API y worker, `test:bundle-secrets` busca los valores sensibles
configurados en ambos bundles y, si existe, en el bundle móvil. Solo informa el
nombre de la variable si detecta una filtración; CI ejecuta este gate después
de los builds del backend.

La API puede enviar las señales agregadas de salud a un receptor HTTPS mediante
`OPS_ALERT_WEBHOOK_URL`, `OPS_ALERT_WEBHOOK_SECRET` y `OPS_ALERT_SOURCE`. Las tres
variables son obligatorias para activarlo. La clave contiene 32 bytes en base64 y
se conserva fuera del repositorio. El destino no admite credenciales, query ni
fragmento en la URL. Por defecto la API consulta PostgreSQL cada 30 segundos y
repite una condición activa cada 15 minutos; ambos intervalos se pueden acotar con
las variables mostradas en `.env.example`. No se envían usuarios, payloads, SQL,
URLs internas ni excepciones: solo el origen del despliegue, estado, fecha y los
códigos de alerta con su cola o proveedor. Además del estado del worker y las colas, la API
agrega los resultados de IA de los 15 minutos anteriores. Señala un proveedor
indisponible desde cinco fallos de transporte sin éxitos y una tasa de error
sostenida desde diez resultados con al menos 50 % de errores. La alerta de costo
conocido solo se activa al definir el límite aprobado en
`OPS_ALERT_AI_COST_LIMIT_USD_15M`; las solicitudes sin costo calculado se informan
por separado y no se estiman.

El cuerpo exacto se firma con HMAC-SHA256 en `X-NotesIA-Signature` y cada entrega
incluye `Idempotency-Key`. El receptor debe verificar la firma antes de interpretar
JSON, deduplicar esa clave y responder con `2xx`; un fallo se reintenta en el
siguiente sondeo sin cambiar el identificador. Una primera lectura saludable no
genera tráfico. Una transición a estado saludable envía una instantánea
`resolved`. Varias réplicas pueden intentar el mismo evento y por eso la
deduplicación del receptor forma parte del contrato operativo.

El móvil ofrece los flujos funcionales del MVP: cuenta, perfil, privacidad,
actividades y estados, subtareas, horas ocupadas, agenda
diaria/semanal/mensual, disponibilidad, planes, riesgo, avance semanal,
notificaciones, preferencias, cuenta, sincronización offline e IA. La barra
inferior da acceso a las pantallas principales. La cookie se guarda en Android Keystore/iOS Keychain y SQLite
usa una clave aleatoria guardada en el almacén seguro. Al cerrar sesión, cambiar
de cuenta o detectar una sesión vencida se limpian la caché y los datos privados.
El flujo se renderizó y recorrió en un Android físico con Metro 8082.

## Integraciones nativas del móvil

Los cambios en Kotlin, Objective-C++, permisos, SQLite o Keychain exigen
recompilar e instalar la aplicación; Metro solo actualiza JavaScript. El dictado
solicita el micrófono al pulsar su botón. Android intenta reconocimiento local y
puede usar el servicio de voz configurado por el sistema si falta el paquete del
idioma. iOS usa `SFSpeechRecognizer`. NotesIA no guarda audio: conserva el texto
que la persona revisa antes de enviarlo a la función de IA.

Los avisos se guardan en PostgreSQL y aparecen dentro de la pantalla Notificaciones al
consultar la API; en Android se envían además como push (Firebase) cuando el worker
tiene sus credenciales. Dokploy alojará API, worker, panel y PostgreSQL cuando se prepare
el entorno remoto; durante la validación actual todos los procesos son locales.

La variante Android `release` nunca usa el keystore de depuración. Para firmarla,
entregar por variables de entorno o propiedades privadas de Gradle los cuatro
valores siguientes:

```text
NOTESIA_UPLOAD_STORE_FILE
NOTESIA_UPLOAD_STORE_PASSWORD
NOTESIA_UPLOAD_KEY_ALIAS
NOTESIA_UPLOAD_KEY_PASSWORD
```

Sin esos valores, Gradle crea un APK release sin firma para validar la compilación.
Una configuración parcial falla de forma explícita. Los archivos `*.jks` y
`*.keystore` están excluidos del repositorio. El manifiesto release desactiva el
tráfico HTTP. `NOTESIA_API_BASE_URL` es obligatoria al compilar release, debe usar
HTTPS y terminar exactamente en `/v1`. El valor `example.invalid` del comando de
verificación solo valida el build y se reemplaza por la URL desplegada al publicar.

El proyecto iOS toma la misma variable desde el ajuste
`NOTESIA_API_BASE_URL`: Debug usa loopback y Release exige definir la URL HTTPS en
Xcode o en su configuración privada. Requiere macOS, Xcode y `pod install` para
validar enlace, firma, notificaciones y dictado. En Linux se validan TypeScript,
plist y referencias del proyecto, pero no se declara un build iOS aprobado.

## Disponibilidad y planes en API

- `DELETE /v1/activities/:id` recibe `{version, mutationId}` en JSON y devuelve
  `204`. Es una eliminación lógica versionada: la misma mutación se puede reintentar;
  otras versiones o mutaciones reciben conflicto o recurso no encontrado. Repetir
  `PATCH /v1/activities/:id` con idénticos campos y la versión anterior devuelve
  el estado confirmado si ninguna otra edición intervino.

- `GET/POST /v1/availability-rules`, `PATCH /v1/availability-rules/:id` y acciones
  `archive`/`restore`. `weekday` usa 1 = lunes a 7 = domingo. `startMinute` y
  `endMinute` son minutos locales desde el inicio del día; un `endMinute` mayor que
  1440 representa una ventana que cruza medianoche.
- `GET /v1/availability/capacity?from=...&through=...` entrega huecos UTC después de
  descontar eventos fijos. `through` es exclusivo y el rango máximo es 31 días.
- `GET /v1/calendar-events?from=...&through=...` y
  `GET /v1/activities?dueFrom=...&dueThrough=...` consultan la agenda por rango con cursor.
- `POST /v1/plans/preview` requiere UUID de la propuesta y horizonte. Usa las
  preferencias guardadas si no se envían `minSessionMinutes`, `maxSessionMinutes`
  y `maxDailyMinutes`. `PATCH /v1/plans/:id/blocks/:blockId`
  mueve o bloquea un bloque. `DELETE /v1/plans/:id/blocks/:blockId` con `{version}`
  quita un bloque desbloqueado del borrador. Los planes solo devuelven sus bloques;
  `POST /v1/plans/:id/apply` aplica expresamente con `version`.
  Repetir `apply` con la versión del borrador ya aplicado devuelve el plan activo
  sin volver a aplicarlo.
  `GET /v1/plans/active`, `GET /v1/plans/history` y `GET /v1/plans/:id` consultan versiones.
  El plan activo informa `sourceRevision`, `currentSourceRevision` e `isStale` para
  mostrar cuándo sus fuentes cambiaron sin alterar el historial guardado.
  Si cambian actividades, eventos, disponibilidad o perfil, aplicar una propuesta previa
  devuelve `409` y exige generar otra.
- `GET /v1/risk-assessments?from=...&through=...` recalcula el riesgo con las fuentes
  actuales y las preferencias. Conserva los bloques bloqueados solo si el plan activo
  sigue vigente para esa revisión, rango y límites. No crea otra versión del plan.
  `through` es exclusivo y el rango máximo es 31 días.
- El trabajo restante de cada tarea es su estimación por lo que falta de avance,
  redondeado hacia arriba. Una actividad sin minutos pendientes no recibe riesgo
  actual. El worker recalcula en memoria el riesgo de un plan activo tras cambiar las
  fuentes y crea ahí sus avisos. El historial del plan no se modifica.

## Progreso y preferencias en API

- `PATCH /v1/activities/:id/progress` actualiza el porcentaje de 0 a 100 con
  `version` y `mutationId` y ajusta el estado. Reenviar el último cambio de avance,
  estado (`complete`, `reopen`, `cancel`, `start`, `pause`) o eliminación de una
  tarea, con el mismo cuerpo, devuelve el resultado sin aplicarlo otra vez mientras
  ningún cambio posterior haya subido su versión; en otro caso responde conflicto
  (`404` si la tarea ya está eliminada).
- `GET/PATCH /v1/me/preferences` consulta y actualiza límites de sesión,
  notificaciones y horas silenciosas con control de versión. `notificationsEnabled`
  controla los avisos del buzón. El contrato todavía devuelve el campo histórico
  `pushNotificationsEnabled` para clientes anteriores, siempre desactivado en la
  configuración actual. Los avisos y la preferencia se guardan en PostgreSQL.

## Reintentos de mutaciones

La API no guarda respuestas para repetirlas: una cabecera `Idempotency-Key` se ignora y la
solicitud se atiende igual que sin ella (desde `0081`). Las creaciones de actividades,
subtareas, horas ocupadas, reglas de disponibilidad, reportes y avisos del panel llevan un
`id` generado por el cliente, que es la clave primaria: repetirlas no crea otra fila (la
respuesta de cada una está en `DOCUMENTACION_SISTEMA.md`, apartado 13.3). Los cambios usan sus
propias reglas de versión y de `mutationId`.

Los cursores de avisos, registros de tiempo, historial de planes y listas
administrativas conservan los microsegundos de PostgreSQL. El JSON de los recursos
sigue usando instantes ISO 8601 en UTC; el cursor es opaco para el cliente.

La API devuelve `X-Request-Id` en `/v1`; para Problem Details coincide con
`requestId` del cuerpo. El proceso API emite eventos JSON de duración y estado
HTTP por área permitida, sin URL completa, query, cuerpo, identidad ni cabeceras.
El worker emite eventos JSON al procesar trabajo o fallar un ciclo, con duración
y contadores por tipo de trabajo; omite el mensaje de la excepción para no filtrar
datos privados. Los ciclos vacíos no generan un evento por cada sondeo.

## Avisos internos

El programador del worker crea avisos de plazo y bloque, y la comprobación de riesgo los
de riesgo alto, según las preferencias; el panel crea los anuncios y el soporte, los de
reportes. Aplicar un plan ya no crea avisos (`0074`); los `plan_applied` anteriores se
siguen mostrando. `GET /v1/notifications` lista el buzón paginado y
`POST /v1/notifications/:id/read` marca leído con control de versión.

El envío push es opcional y su estado vive en la propia notificación (`envio_estado`):
queda `pending` si al crearla el estudiante tenía el push activado y algún teléfono usado
en los últimos 30 días; si no, nunca sale. El worker reserva un aviso con
`FOR UPDATE SKIP LOCKED` durante cinco minutos y lo envía a todos sus teléfonos: basta un
éxito. Si ninguno lo recibe y alguno falla, reintenta con espera creciente hasta diez veces
y queda `dead`. Las horas de silencio lo posponen 15 minutos sin gastar intentos, y no se
envía si el aviso es de hace más de un día, si ya pasó lo que anuncia o si el estudiante
apagó los avisos o el push. Un token que FCM declara no registrado borra ese teléfono. El
estado del envío no cambia la versión del aviso.
La selección descarta candidatos en horas silenciosas antes de limitar el lote,
para que esos candidatos no retrasen avisos elegibles de otras cuentas.
La inserción vuelve a comprobar las horas silenciosas y bloquea brevemente las
preferencias: un cambio confirmado durante la búsqueda impide crear un aviso con la
configuración anterior. La cuenta (donde está la zona horaria) no se bloquea.
Al insertar recordatorios de plazo o bloque, el worker vuelve a comprobar y bloquear
la actividad y el plan: una actividad ya terminada o un plan reemplazado no genera
un aviso seleccionado previamente.

## Recuperación de contraseña

La API expone `POST /v1/auth/request-password-reset` con `{ "email": "..." }`
y `POST /v1/auth/reset-password` con `{ "token": "...", "newPassword": "..." }`.
La solicitud devuelve la misma respuesta exista o no el correo. El token vence en
15 minutos, se consume una sola vez y el cambio revoca las sesiones existentes.

Para habilitar el envío, configurar `PASSWORD_RESET_URL` (pantalla HTTPS que lee
el parámetro `token`), `SMTP_HOST` y `SMTP_FROM` tanto en API como en worker.
Opcionales: `SMTP_PORT` (587 por defecto), `SMTP_SECURE` (`true` para 465),
`SMTP_USER` y `SMTP_PASSWORD` juntos, y `SMTP_TLS_SERVERNAME` si se conecta por IP.
El worker exige TLS o STARTTLS y recibe el mismo `BETTER_AUTH_SECRET` que la API.
Sin esa configuración, la recuperación permanece deshabilitada. No registrar el
enlace ni el token; `correos_autenticacion` lo guarda cifrado y borra su contenido tras entregar
o agotar los reintentos. Si el worker cae después de entregar un correo, puede
reenviarlo al recuperar el trabajo, pero el token mantiene un único uso.

## Registro y verificación de correo

Con `ALLOW_SIGNUP=true`, la API exige `SMTP_HOST` y `SMTP_FROM` tanto en API como
en worker. El registro crea la cuenta con `correo_verificado=false`, responde sin
token ni cookie y encola un enlace cifrado que vence en una hora. Hasta verificar,
el inicio de sesión responde `EMAIL_NOT_VERIFIED`, las rutas privadas responden
`401` y cualquier sesión creada antes de aplicar esta política deja de autorizar.

El enlace apunta a `GET /v1/auth/verify-email` y verifica la cuenta al abrirse, sin
necesitar la app. Redirige a la página web `/email-verified` del panel (en
`ADMIN_ORIGIN`, con `?error=…` si el enlace falló o venció), que ofrece un botón
opcional para abrir la app. Los enlaces enviados antes usan el retorno
`notesia://email-verified`, declarado en Android e iOS, y siguen siendo válidos
hasta que caduquen. La verificación no crea sesión: la persona vuelve a la pantalla de acceso e inicia
sesión con su contraseña. `POST /v1/auth/send-verification-email` permite reenviar;
su respuesta no distingue entre una dirección inexistente, pendiente o ya
verificada. No registrar correo, URL ni token. El worker borra el contenido cifrado
después de entregar, vencer o agotar cinco intentos.

`PASSWORD_RESET_URL` sigue siendo opcional y habilita además la recuperación de
contraseña con el mismo transporte SMTP. Sin SMTP, la API solo puede arrancar con
el registro cerrado. Para una prueba real queda configurar un remitente y revisar
la entrega, reputación y enlaces en el entorno objetivo.
