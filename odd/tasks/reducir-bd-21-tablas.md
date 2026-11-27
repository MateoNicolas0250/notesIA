# Reducir la base de datos de 51 a 22 tablas
Rama `feature/reducir-bd-21` · entrega `ask-on-risk`, todo se acumula en esta rama y pasa junto a `main` al final (L18) · pronóstico 11 000–16 000 líneas cambiadas · pruebas: `bun run test` y las de cada app.
Estado: T0–T2 verificadas y guardadas (L15–L24); sigue T3.

## Specs
- **S1** Motivo: «Me acaban de decir que toca hacer más pequeña la bd»; «dicen que hay demasiadas tablas, que está muy grande la bd».
- **S2** Enfoque: «la app es de tareas, con capacidades de IA qué podría hacerlo el usuario normal, nada más, no es para tanto».
- **S3** Resultado («22 adelante», L14): 22 tablas: `preferencias_usuario` (aparte, absorbe `preferencias_avisos`), `usuarios`, `cuentas`, `almacen_seguro`, `correos_autenticacion`, `segundos_factores`, `actividades`, `subtareas`, `eventos_calendario`, `reglas_disponibilidad`, `planes`, `bloques_plan`, `configuracion_ia`, `sesiones_asistente`, `uso_ia`, `notificaciones`, `dispositivos_push`, `anuncios`, `reportes`, `auditoria`, `claves_idempotencia`, `migraciones`.
- **S4** «Conservar los datos» de las funciones que se quedan. Lo de funciones eliminadas sale de la base activa y queda en respaldo.
- **S5** Panel: «Avisos se queda, reportes, auditoria, privacidad, roles y salud creo que sería mediante solo http request, no crees? no con tablas». Opción A: usuarios, IA, avisos (`anuncios`), reportes (tabla, historial en JSONB; también en la app), auditoría (tabla), roles (columna en `usuarios`), salud calculada en vivo, privacidad de solo lectura con textos fijos y última aceptación en `usuarios`, inicio de sesión con segundo factor.
- **S6** Salen: «Un día diferente», racha, tareas repetidas, historial de actividades, control de tiempo (el planificador usa el avance), sugerencias editables (fijas en código), proveedor de IA de respaldo, consultas sin respuesta, cola de envíos push y bandeja de salida, tablas de riesgo y de trabajo sin asignar. Perfil, plazo de eliminación de cuenta y estado del planificador pasan a columnas de `usuarios`; las preferencias quedan en `preferencias_usuario`. El planificador se queda.
- **S7** Solo local. Producción no está autorizada. Solo el usuario levanta API, worker, panel, Metro y la app. L14 autoriza una PostgreSQL temporal y aislada, con datos de prueba, solo para pruebas y apagada al terminar.
- **S8** Diseño propuesto (supuestos técnicos de la revisión de código, no requisitos del usuario):
  - `actividades` recibe `ultima_mutacion_id` y `ultima_mutacion_tipo` (repeticiones offline hoy dependen del historial).
  - Revisión del plan en `usuarios`: trigger `BEFORE UPDATE` con `WHEN` (zona horaria); los límites siguen avisando desde `preferencias_usuario`; usar `FOR NO KEY UPDATE`.
  - Better Auth: quitar triggers de nombre, perfil y preferencias; `avatar` real con valor por defecto; no declarar rol ni estado interno.
  - `configuracion_ia`: PK `clave`, `tipo` con CHECK, autorreferencia a proveedor; copiar claves cifradas sin recifrar.
  - Push: estado, intentos, próxima fecha y arrendamiento en `notificaciones`. `plan_applied` deja de generarse.
  - Riesgo: el worker lo calcula en memoria e inserta `risk_alert` con deduplicación y enfriamiento.
  - Consentimiento: versión y fecha en `usuarios`; textos e identificadores fijos en código.
  - Salud: endpoint HTTP en el worker y URL configurada en la API.
  - Tablas nuevas: repetir los `REVOKE` (los permisos por defecto dan CRUD a `notesia_app`).
  - Valores por defecto: series quedan como tareas sueltas; avisos de racha se borran; sugerencias de la migración 0061; se quitan los casos de IA sin interfaz; detalle de auditoría antigua se copia antes de borrar; tiempo registrado se suma al avance de tareas abiertas sin bajarlo ni completarlas; días futuros totalmente bloqueados pasan a hora ocupada y los parciales se listan antes de descartarlos.

## Tasks
Cada tarea incluye migración (desde 0067), traspaso, pruebas, contratos y documentación, y deja build y pruebas en verde. Ruta: por decidir. «quedan» = tablas al terminar.
- [x] **T0** Prueba de migración con datos + quitar `verificaciones` · quedan 50 · S4, S7 · bajo · delegada (contexto largo) · commit `eb3fb0c`
- [x] **T1** Primero endurecer la prueba de datos (A1, L16); luego `auditoria` única (copiar detalle) · 49 · S4, S5 · alto · delegada (contexto largo) · commit `3b8fd87`
- [x] **T2** Racha y cursor · 47 · S6 · medio · delegada (contexto largo)
- [ ] **T3** Excepciones, ventanas y series · 44 · S6, S8 · medio
- [ ] **T4** Historial y tiempo registrado · 42 · S6, S8 · alto
- [ ] **T5** `configuracion_ia` y sugerencias · 38 · S3, S6 · alto
- [ ] **T6** Tres tablas de riesgo y trabajo sin asignar · 35 · S6 · alto
- [ ] **T7** Cola push y bandeja de salida · 33 · S6 · alto
- [ ] **T8** Historial de reportes en JSONB (sin UUID ni correos del personal hacia el estudiante) · 32 · S5 · medio
- [ ] **T9** `correos_autenticacion` (`tipo` elige la clave de cifrado; sin DELETE) · 31 · S3 · medio
- [ ] **T10** Documentos y consentimientos · 29 · S5 · alto · necesita los textos publicados
- [ ] **T11** Rol y eliminación de cuenta en `usuarios` · 27 · S5, S6 · alto
- [ ] **T12** Perfil y estado del planificador en `usuarios`; unir preferencias en `preferencias_usuario` · 23 · S3, S6, S8 · alto
- [ ] **T13** Latido por HTTP y verificación final de 22 · 22 · S3, S5 · medio
Orden obligatorio: T1 antes de T5 y T10; T2 antes de T4.

## Log
- **L1** (2026-11-26) «Me acaban de decir que toca hacer más pequeña la bd, cuantas tablas hay actualmente?»
- **L2** «dicen que hay demasiadas tablas, que está muy grande la bd, qué piensas?»
- **L3** «chuta, menos incluso, la verdad, 44 sigue siendo demasiado aún»
- **L4** «ok veamos 36»
- **L5** «creo que hay muchas cosas raras que hay, como el de  ventanas excepcion, qué es eso???»
- **L6** «es que mira, la app es de tareas, con capacidades de IA qué podría hacerlo el usuario normal, nada más, no es para tanto»
- **L7** «hagamos las 17»
- **L8** «Conservar los datos»
- **L9** «explicame bien que nomás se quedaría ene admin»
- **L10** «Avisos se queda, reportes, auditoria, privacidad, roles y salud creo que sería mediante solo http request, no crees? no con tablas»
- **L11** «ok hagamos»
- **L12** Evidencia: producción (catálogo, solo lectura) tenía 51 tablas y 14 MB. Revisión de código de solo lectura: las 21 cierran con S8; nada ejecutado. Hallazgos: `usuarios` quedaría con unas 35 columnas; API y APK deben actualizarse juntos (`streakDays` y campos de riesgo son obligatorios); el Excel de la cuenta pierde hojas; se pierde el aviso anticipado cuando un riesgo vuelve a subir dentro del enfriamiento; la cola outbox sale de Salud. Varias pruebas de integración escriben en `notesia_dev` y Bun carga `.env`: no ejecutarlas sin una base aislada.
- **L13** Pendiente: confirmar los efectos de L12 y los valores de S8; elegir 21, o 22 con `preferencias_usuario` aparte; autorizar una PostgreSQL temporal aislada para pruebas. Más adelante: origen de los textos legales (T10; leerlos de producción requiere autorización) y estrategia de entrega antes del primer commit que pase de unas 400 líneas.
- **L14** (2026-11-26) «22 adelante»: elige 22 y acepta los efectos de L12, los valores de S8 y la base temporal de pruebas. Antes preguntó «ok y ahora?». Ruta de T0: escritor acotado por contexto largo de la sesión principal.
- **L15** T0 (escritor): RED sin 0067, 2 pasan y 3 fallan; GREEN 5/5. Cada tarea añade su caso en `packages/db/scripts/migration-data-cases.ts` (`seed`, `removes`, `intendedChanges`, `verify`). Unas 747 líneas en 16 archivos. La sesión principal repitió `db:test:migration-data:local`: 5/5. Pruebas en base aislada: `/var/tmp/notesia-t0.C6Pwyp/bin/isolated.sh -- bash -c 'bun run db:test:migrations:local && bun run db:test:migration-data:local && bun run db:migrate:local && bun run test'` (si cambian dependencias, recopiar `node_modules` en `tree/`; para `--base` hay que recrear `base/`, borrada al limpiar).
- **L16** Verificador independiente (riesgo alto, ítem 1; RDD apagado): sin bloqueantes. 178 pasan y 2 fallan, igual que en `76c3590`: `risk-reassessment.integration.test.ts:95` y `plans.integration.test.ts:878`; revisarlos en T6. Lint, typecheck, contratos, builds de API, worker y panel, restauración, móvil 27/27 y panel 4/4 pasan. Avisos: **A1** la semilla deja 38 de 424 columnas en NULL y 13 en su valor por defecto, y no detecta perder esos datos ni reiniciar la secuencia de orden: corregir al empezar T1, con valores reales, comprobación por columna y excepciones explícitas. A2 faltan pruebas del `lock` y de filas a punto de vencer. A3 la guarda puede omitir filas con `repeatable read`. A4 `typecheck` no incluye `packages/db/scripts`. A6 respaldar antes de producción. Sin verificar: PostgreSQL 16, CI, e2e, Android, build móvil.
- **L17** Pendiente: estrategia de entrega (todo en la rama hasta el final, o integrar cada parte en `main`) antes del primer commit.
- **L18** (2026-11-26) «no entiendo, todo a main supongo». Supuesto explicado al usuario: se hacen commits locales en la rama y todo pasa junto a `main` cuando esté terminado y probado. Push, merge y producción requieren pedirlo antes.
- **L19** T1 (escritor): `0068_unir_auditoria.sql` y `packages/db/src/audit.ts`; quedan 49 tablas. A1 de L16 atendido (campo `relocated` en el caso de datos). Informa 13/13 en la prueba de datos (repetida por la sesión principal), 178 correctas y los 2 fallos conocidos. Para T5: las sugerencias de auditoría aún se leen de su tabla (`detalle` guarda el texto de acciones nuevas); decidir qué mostrar al retirarla. Verificación independiente en curso.
- **L20** Riesgo: `iniciar-notesia-local.sh` (línea 107) ejecuta `db:migrate:local`. Con la carpeta del usuario en esta rama, arrancar aplicaría migraciones destructivas a `notesia_dev`. Avisado el usuario. Tras verificar y guardar T1: devolver su carpeta a `main` y seguir en un worktree aparte (actualizar la ruta `REPO` del ejecutor aislado).
- **L21** Verificador independiente de T1: sin bloqueantes. Filas y permisos conservados, reversión igual al esquema de 0067, pantalla de auditoría igual (comparada en el repositorio, no por HTTP), 426 de 427 columnas protegidas (3 excepciones documentadas; la restante es generada), 178 correctas y los 2 fallos conocidos. **Antes de producción:** (1) forzar o comprobar `read committed`: con `repeatable read` 0068 puede perder sin aviso una fila confirmada mientras espera el bloqueo (igual que A3 de 0067); (2) detener o actualizar juntos API y worker al migrar; (3) respaldo previo. Avisos menores: el CHECK de `detalle` solo valida `kind` y un documento mal formado rompería `listAudit`; la reversión pierde el texto histórico de sugerencias editadas; la prueba de datos no detecta reducir precisión o truncar textos largos, ni la falta del bloqueo en la auditoría de eliminación; `MODELO_ER.drawio` desactualizado.
- **L22** Separación hecha (L20 resuelto): la carpeta del usuario `notesIA` volvió a `main` (`76c3590`, migraciones hasta 0066). El trabajo sigue en el worktree `../notesIA-reducir-bd` (rama `feature/reducir-bd-21`, sin `.env`). El ejecutor aislado apunta al worktree. No se sabe si el usuario ejecutó el arranque mientras su carpeta estuvo en la rama.
- **L23** T2 (escritor): `0069_quitar_racha.sql`; quedan 47 tablas; la prueba de datos declara `deletedRows`. Informa 169 correctas y solo los 2 fallos conocidos (se quitaron 11 pruebas de racha y se añadieron 2). La sesión principal repitió la prueba de datos: 17/17. Pendiente de vista: Inicio y borrado de tarea en el teléfono, ficha de usuario en el panel. Quedan menciones en `MODELO_ER.drawio`, el `.docx` y un icono sin uso. Verificación independiente en curso.
- **L24** Verificador independiente de T2: sin bloqueantes. Solo se borran avisos y envíos de racha; resto de API, planificador y push igual a `3b8fd87`; 169 correctas y los 2 fallos conocidos; móvil 29/29, panel 5/5. **Antes de producción (amplía L21):** detener API y worker durante la migración (se reprodujeron dos interbloqueos 40P01, sin pérdida) y publicar juntos API, worker, panel y APK. Restos: `MODELO_ER.drawio`, `fire: Flame` en `core/theme/icons.tsx` y el `.docx` sin revisar. Pendiente de vista en teléfono y panel.
