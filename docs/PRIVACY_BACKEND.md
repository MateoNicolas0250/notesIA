# Textos legales y consentimiento en el backend

Los textos legales (términos, privacidad y consentimiento de IA) van fijos en el código:
`packages/contracts/src/legal-documents.ts` es la única copia, incluida en la APK y usada
también por la API y el panel. Desde `0080` no hay tablas de documentos ni de historial de
decisiones: cada cuenta guarda en `autenticacion.usuarios` la versión y la fecha de su última
decisión sobre cada texto (la de IA puede ser una revocación). El servidor decide: solo acepta
el identificador de un texto vigente, pone él la versión y la fecha, y ninguna ruta de Better
Auth lee ni escribe esas columnas.

## Contratos

- `GET /v1/privacy/documents?language=es`: texto vigente de cada tipo incluido en el código
  (solo hay español; `en` devuelve una lista vacía). La app muestra su copia incluida, también
  sin conexión, y no usa esta ruta.
- `GET /v1/me/consents`: decisión vigente de cada tipo para la sesión actual.
- `POST /v1/me/consents` con `{ "documentId": "uuid" }`: acepta solo el texto vigente;
  otro identificador responde `409`. Repetir la misma aceptación devuelve el mismo
  registro y conserva la fecha. El `id` del registro es el del documento.
- `POST /v1/me/consents/ai/revoke`: revoca solo el consentimiento de IA. Sin
  aceptación previa devuelve `204`; repetir una revocación devuelve el registro
  anterior.
- `POST /v1/me/export` con `{ "password": "..." }`: descarga JSON con los datos
  propios desde una transacción de solo lectura, incluidos rol y estado de cuenta,
  preferencias de avisos, referencias de notificaciones, la última decisión sobre cada
  texto legal y el estado de una solicitud de eliminación. Exige contraseña actual, no incluye
  credenciales, tokens ni datos de otras cuentas y usa `Cache-Control: no-store`.
- `GET /v1/me/deletion-request`: consulta la solicitud propia, o `null`.
- `POST /v1/me/deletion-request` con contraseña y `confirmation: "ELIMINAR"`:
  programa la eliminación tras el plazo configurado. Repetirla conserva la fecha.
  La última cuenta administradora no puede solicitarla.
- `DELETE /v1/me/deletion-request` con contraseña y `confirmation: "CANCELAR"`:
  cancela la solicitud durante el plazo de gracia.

`0028_eliminacion_cuenta.sql` crea solicitudes y auditoría de eliminación. El
worker procesa solicitudes vencidas en una transacción: revoca sesiones del
almacén cifrado, elimina la cuenta y sus datos privados relacionados y añade un
evento de finalización con HMAC del ID. La auditoría administrativa permanece
inmutable; tras el borrado, sus UUID no tienen cuenta asociada. El worker purga
únicamente eventos de eliminación cuya retención registrada ya venció. Una
solicitud puede quedar bloqueada si es la última cuenta administradora o si la
política del worker difiere de la usada al solicitarla.

`ACCOUNT_DELETION_GRACE_DAYS`, `ACCOUNT_DELETION_AUDIT_RETENTION_DAYS` y
`ACCOUNT_DELETION_AUDIT_KEY` deben configurarse juntas en API y worker. La
solicitud guarda una huella de la política; el worker no purga con una política
diferente. Sin configuración, las rutas responden `503` y el worker no elimina
cuentas. Antes de habilitarla hay que aprobar los plazos, la retención de la
auditoría administrativa y el tratamiento de cuentas borradas en los backups.
El rollback de `0028` se niega si existe alguna solicitud o evento.

Los consentimientos de términos y privacidad no tienen endpoint de revocación; el de IA se
revoca y se puede volver a aceptar. Solo se guarda la última decisión: el historial anterior a
`0080` queda en el respaldo. El gateway comprueba que la decisión de IA sea una aceptación de la
versión vigente antes y después de cada llamada externa. Una revocación durante la llamada
descarta la sugerencia.

## Cambiar un texto

Un texto nuevo es una versión nueva en `legal-documents.ts`: sube `version`, usa `id` y
`publishedAt` nuevos y conserva en `legalDocumentIdentities` la identidad de la anterior, para
seguir mostrando quién la aceptó. Actualice la prueba `packages/db/src/legal-documents.test.ts`
(las huellas de la versión 1 y la migración `0080` no cambian). La API pedirá la nueva versión
a todas las cuentas, así que la API y la APK deben publicarse a la vez: una app anterior envía
identificadores que ya no valen.

## Cuenta y cierre pendiente

Las rutas administrativas verifican el rol en servidor y exigen TOTP activo y una sesión
posterior a la activación y a la concesión del rol. Solo un
administrador de PostgreSQL puede asignar el primer rol `admin`; después, un
administrador con MFA y contraseña verificada puede asignar o quitar roles. La API
impide quitar el propio rol o el último administrador. Limita a cada administrador
a 120 lecturas y 30 mutaciones por minuto; después responde `429` con
`Retry-After`. El registro crea
una cuenta pendiente y bloquea toda la app hasta verificar el correo; la
recuperación de contraseña también tiene flujo de API y worker con SMTP
configurable. Falta conectar un proveedor real y la pantalla de restablecimiento.
La eliminación ya tiene
flujo de backend probado, pero requiere una política aprobada para habilitarse.

La reversión de `0080` recupera las dos tablas con los textos del código y la última decisión
de cada cuenta; ver `docs/LOCAL_DEVELOPMENT.md`. No hay rollback automático de datos privados.

## Administración local

- El panel muestra los textos legales en solo lectura desde la copia incluida en el código;
  no hay rutas para crearlos ni publicarlos.
- `GET /v1/admin/audit` lista las operaciones por cursor. Las antiguas sobre documentos siguen
  mostrando su tipo y versión.
- `GET /v1/admin/users` lista cuentas y estado por cursor. Solo un administrador
  con TOTP y sesión nueva puede verla.
- `PUT /v1/admin/users/:userId/suspension` exige `suspended`, `version`,
  `confirmation` (`SUSPENDER` o `REACTIVAR`), contraseña actual y origen del panel.
  La suspensión revoca sesiones cifradas y bloquea nuevos inicios; la reactivación
  exige iniciar sesión otra vez. Ambas acciones se auditan. Un administrador no
  puede suspenderse a sí mismo ni dejar sin acceso al último administrador activo.

`0024_roles_versionados.sql` añade control de versión y auditoría
para `GET/PUT/DELETE /v1/admin/roles`; su rollback se niega tras cambios de rol.
`0031_suspension_cuentas.sql` añade estado versionado e índice de paginación; el
rollback se niega si ya hay cambios de suspensión o eventos de auditoría.
El primer administrador debe ser provisionado por el operador de PostgreSQL. El
panel cliente debe incorporar alta y desafío TOTP antes de su uso operativo.
