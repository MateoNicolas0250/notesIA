# Seguridad y privacidad

## Autenticación

- Argon2id mediante biblioteca mantenida.
- Verificación obligatoria del correo antes de crear una sesión y acceder a la app.
- El registro y el reenvío no revelan si una cuenta ya existe o está verificada.
- El enlace vence en una hora, usa retorno móvil fijo y nunca inicia sesión automáticamente.
- Recuperación con token de un solo uso, hash y expiración corta.
- Sesiones revocables y rotación.
- Contraseñas largas y únicas para administradores: el panel no tiene segundo factor.
- No revelar si un correo existe.

## Autorización

- Denegar por defecto.
- Rol validado en servidor.
- Todo recurso personal se carga por `id + user_id`.
- Pruebas de acceso horizontal y vertical.
- Operaciones admin auditadas.
- No confiar en permisos de UI.

## API

- TLS.
- CORS allowlist.
- límites de body;
- validación estricta;
- rate limit en auth, IA y admin;
- creaciones con `id` del cliente, sin filas repetidas;
- errores sin stack/SQL;
- cabeceras de seguridad;
- request ID.

## Móvil

- No secrets en bundle.
- Android Keystore/iOS Keychain para la cookie de sesión.
- Deep links con allowlist.
- No confiar en validación cliente.
- Minimizar datos SQLite.
- Borrar cache al cerrar/eliminar cuenta.
- No registrar payloads offline.

## Admin

- Cookie HttpOnly, Secure y SameSite apropiado.
- CSRF según estrategia.
- No token persistente en localStorage.
- Reautenticación para roles/keys.
- Secretos write-only.
- Confirmación reforzada para acciones destructivas.

## IA

- Keys solo servidor.
- Secret manager o cifrado envelope.
- Consentimiento vigente.
- PII mínima.
- Salida no confiable y validada.
- Sin tools con acceso general a DB.
- Cuota, presupuesto y timeout.
- Prompt injection tratada como dato, no instrucción.
- No guardar cadena de pensamiento ni prompts completos.

## Privacidad

Consentimientos separados:

1. términos;
2. privacidad;
3. uso de IA.

Revocar IA conserva CRUD, agenda, motor, riesgo y notificaciones.

Los textos de los tres consentimientos van fijos en el código y la cuenta guarda la última
decisión, con versión y fecha. A la IA se envía solo lo que necesita el asistente o la
configuración inicial.

No enviar nombre, correo, ID institucional o historial completo si no aportan.

## Retención

Antes de producción definir plazos para:

- cuenta;
- auditoría;
- usage IA;
- notificaciones;
- backups;
- solicitudes de eliminación.

## Eliminación

- confirmar identidad;
- periodo de gracia;
- revocar sesiones;
- eliminar/anonimizar;
- conservar solo lo legalmente justificado;
- registrar finalización auditada.

## Amenazas iniciales

| Amenaza | Control |
|---|---|
| Acceso a actividad ajena | Scoping por usuario + pruebas. |
| Robo de sesión | Keystore/Keychain en móvil; cookie HttpOnly en admin, rotación y revocación. |
| Key IA en bundle | Solo servidor + secret manager. |
| Prompt injection | Delimitación, sin tools, salida validada. |
| Duplicación por reintento | `id` generado por el cliente como clave primaria. |
| Conflicto offline | Versionado y 409. |
| Abuso/costo IA | Rate limit, cuota y presupuesto. |
| Log sensible | Redacción y allowlist. |
| Escalada admin | RBAC servidor + pruebas. |
| Bloques manipulados por cliente | Revalidación completa en servidor. |

Use OWASP MASVS, OWASP API Security y OWASP ASVS como referencias de control.
