# Cierre funcional del MVP

Fecha de revisión: 2026-09-25. El alcance de este cierre es funcional. El trabajo
visual y la identidad final de la interfaz quedan para una etapa posterior.
Las tablas y flujos de este documento describen el sistema vigente (21 tablas, migración
`0081`); la «Evidencia del cierre local» conserva las cifras de aquella fecha.

## Estado por etapa

| Etapa | Estado del código | Evidencia principal |
|---|---|---|
| 0. Fundaciones | Completa | Monorepo, contratos Zod/OpenAPI, Problem Details, PostgreSQL y migraciones desde cero. |
| 1. Cuenta y privacidad | Completa | Registro pendiente, verificación obligatoria, sesión revocable en Keychain/Keystore, recuperación, perfil, consentimientos, exportación y solicitud de eliminación. |
| 2. Organización | Completa | Actividades, estados, cancelación, subtareas, horas ocupadas y agenda diaria/semanal/mensual. |
| 3. Disponibilidad | Completa | Reglas semanales, cruce de medianoche, conflictos y capacidad visible. |
| 4. Planificación y riesgo | Completa | Preview determinístico, diferencias, edición validada, bloqueos, trabajo no asignado, aplicación/rechazo e historial. |
| 5. Ejecución | Completa | Estado, progreso y avance semanal. |
| 6. Conectividad y avisos | Completa | Caché SQLite cifrada, outbox local acotado, conflictos visibles, avisos internos, push Android y preferencias. |
| 7. IA | Completa en código | Asistente y configuración inicial, entrada por texto o dictado, confirmación, tres proveedores y respuesta manual segura. |
| 8. Administración | Completa | Panel web para TOTP, salud, cuentas, roles, textos legales de solo lectura, proveedores/modelos/rutas de IA, uso, avisos, reportes y auditoría. |
| 9. Hardening | Completa en código local | Trazas, alertas firmadas, apagado limpio, backup/restauración, rendimiento, escaneo de secretos, builds y gates de CI. |

## Flujos disponibles en el móvil

- Registro, reenvío de verificación, acceso, recuperación y cierre de sesión.
- Perfil, tareas, subtareas y horas ocupadas del horario.
- Agenda por día, semana o mes con plazos, eventos y bloques del plan.
- Disponibilidad semanal y capacidad.
- Planificación, riesgo, edición de bloques, aplicación, rechazo e historial.
- Progreso y avance semanal.
- Notificaciones, preferencias, privacidad, exportación y eliminación de cuenta.
- Cambios offline para actividades y progreso, con revisión de
  fallos y conflictos.
- Ayuda de IA con confirmación; el dictado usa el servicio de voz configurado en
  el sistema y conserva únicamente el texto revisado por la persona.

## Flujos disponibles en administración

- Inicio de sesión con cookie HttpOnly y segundo factor obligatorio.
- Enrolamiento TOTP y códigos de respaldo.
- Salud operativa, colas, worker, alertas y consumo de IA.
- Consulta, suspensión y reactivación de cuentas.
- Gestión versionada de roles y textos legales en solo lectura.
- Configuración write-only de proveedores, modelos y rutas de IA, incluida prueba
  de conexión.
- Auditoría paginada de operaciones sensibles.

## Activación externa pendiente

Estos puntos requieren decisiones o credenciales del entorno y no se resuelven
inventando valores en el repositorio:

1. Aprobar la política de eliminación/retención.
2. Enrolar TOTP para la cuenta administradora del entorno objetivo.
3. Registrar modelos y credenciales reales para habilitar IA.
4. Configurar el receptor de alertas, el colector de trazas y el límite de costo IA.
5. Crear la clave de firma Android, los perfiles/certificados iOS y las URLs HTTPS
   del despliegue.
6. Configurar en Dokploy la API, el worker, el panel y PostgreSQL, y repetir allí
   las pruebas de entrega, backup y restauración.
7. Compilar y probar iOS en Xcode y hardware Apple; el entorno local disponible
   solo permite validar Android y la sintaxis del proyecto iOS.

## Evidencia del cierre local

- 46 migraciones validadas desde una base vacía y restauración cifrada aislada.
- 100 operaciones Hono y 13 flujos de autenticación documentados en OpenAPI.
- 134 pruebas Bun, 20 pruebas de interfaz móvil, 2 pruebas unitarias del panel y
  2 recorridos Playwright, todos aprobados.
- Lint, tipos, auditoría de dependencias, contratos, builds de API, worker, admin
  y bundle móvil aprobados.
- APK Android `debug` y paquete `release` compilados; el paquete de publicación se
  deja sin firma hasta recibir una clave privada.
- Escaneo de secretos sobre los tres bundles sin hallazgos.
- Rendimiento local dentro de RNF-01/RNF-02 y backup/restauración comprobados.

La evidencia local prueba el código y el entorno descrito. La aceptación de un
despliegue exige repetir entrega externa, rendimiento, backup y restauración en
ese destino.
