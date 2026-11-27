# Estado verificable de NotesIA

Fecha de revisión: 2026-09-25. Esta revisión separa implementación, verificación
local y activación en un entorno real. Ningún resultado local valida por sí solo
un servidor de producción.

| Área | Implementación comprobada | Activación pendiente |
|---|---|---|
| Base y contratos | 81 migraciones (21 tablas), migración desde cero, restauración cifrada, Zod, Problem Details y OpenAPI generado. | Repetir migración y restauración en el entorno objetivo con su procedimiento aprobado. |
| Auth y cuenta | Verificación de correo antes de sesión, reenvío, recuperación, sesión revocable, perfil, exportación y eliminación condicionada por política. | SMTP y URL HTTPS del entorno y política de retención aprobada. |
| Dominio estudiantil | Actividades, cancelación, subtareas, horario de estudio, horas ocupadas y agenda con aislamiento por cuenta. | Ningún pendiente de código identificado. |
| Motor | Disponibilidad, capacidad, planificación determinística, preview editable, historial de planes, riesgo (calculado sin tablas propias) y reprogramación manual. | Ningún pendiente de código identificado. |
| Ejecución | Estado, progreso y avance semanal. | Ningún pendiente de código identificado. |
| Offline y avisos | SQLite cifrado, outbox local acotado, creaciones sin duplicados por reintento, conflictos visibles, notificaciones internas, push Android y preferencias. | Credenciales de FCM del entorno. |
| IA | Asistente y configuración inicial, salida validada, consentimiento, cuotas, tres adaptadores, métricas y respuesta manual segura; sin proveedor de respaldo. | Modelos, precios, claves y evaluación real antes de habilitar rutas. |
| Admin | Panel funcional con TOTP, cuentas, roles, textos legales de solo lectura, IA, avisos, reportes, salud y auditoría. La primera cuenta admin local está provisionada. | Enrolar TOTP y repetir el bootstrap controlado en el entorno objetivo. |
| Operación | Trazas correlacionadas, alertas HTTPS firmadas, lifecycle, rendimiento, backup, escaneo de secretos y CI de toda la aplicación. | Receptor de alertas, colector de logs/trazas, límite de costo y monitoreo del entorno. |
| Móvil nativo | Android debug instalado y probado; Android release compila con tráfico claro desactivado y firma externa; proyecto iOS contiene Keychain, deep link y dictado. | Firma de tiendas y validación iOS con Xcode/hardware Apple. |

## Estado observado en la base local

Lo que sigue, hasta «Entradas necesarias», es el registro de la revisión del 2026-09-25 y
sus cifras son de esa fecha. Después se retiraron, entre otros, el historial de actividades y
el temporizador (`0071`), el push volvió (`0051`) y los textos legales pasaron al código (`0080`).

La base persistente es `127.0.0.1:5432/notesia_dev` y registra 46 migraciones.
Contiene una cuenta administrativa local ya verificada. No hay proveedores ni
rutas de IA habilitados. SMTP está configurado únicamente en el `.env` local;
cifrado de IA, política de eliminación, webhook operativo y límite de
costo siguen sin configurar. Las pruebas de integración crean identidades
sintéticas y las eliminan al terminar.

La migración `0045_cancelacion_actividades.sql` incorpora `cancelled` al historial
de actividad. La operación conserva el progreso, retira la actividad de planes,
riesgo, temporizador y avisos, y permite reactivarla de manera versionada e
idempotente.

La migración `0046_desactivar_push_remoto.sql` elimina registros de dispositivos
push existentes y deja ese canal desactivado. La entrega escogida es el buzón
interno; API, worker y panel se desplegarán posteriormente en Dokploy.

## Evidencia ejecutada

El pase de cierre aprobó:

- 134 pruebas Bun con 2472 aserciones;
- 20 pruebas de interfaz móvil y 2 pruebas unitarias del panel;
- 2 recorridos E2E Playwright del acceso, TOTP y secciones administrativas;
- lint, tipos, contrato OpenAPI y auditoría de dependencias alta;
- builds de API, worker, admin, bundle móvil, Android debug y Android release;
- 46 migraciones desde cero y restauración cifrada de 44 tablas;
- escaneo de 3 bundles contra los valores sensibles configurados;
- carga local p95 de 18,2 ms en lista, 49,8 ms en creación idempotente y
  98,3 ms en preview semanal.

El primer pase de pruebas falló porque dos workers de desarrollo consumían la
misma cola local de la suite. Tras detener esos procesos, la prueba aislada y el
pase completo aprobaron. En CI se usa una base y procesos exclusivos.

## Entradas necesarias para publicar

1. URLs HTTPS finales de API, panel y restablecimiento.
2. Plazos de eliminación, auditoría y backups aprobados.
3. Credenciales, modelos y precios de los proveedores IA que se vayan a habilitar.
4. Receptor de alertas, secreto HMAC, origen y límite de costo aprobado.
5. Keystore de carga Android y contraseñas entregadas como secretos
   `NOTESIA_UPLOAD_*`; certificados y perfiles de iOS.
6. Servicios de Dokploy para repetir carga, backup, restauración, SMTP, trazas y
   alertas antes de publicar.

Nunca se deben copiar esas claves a este documento, al chat ni al repositorio.
