// Textos legales vigentes de NotesIA, fijos en el código. Van dentro de la APK y los usan también
// la API y el panel. La versión 1 de cada uno es la que estaba publicada.
//
// Para cambiar un texto: súbele la versión, dale un `id` y una `publishedAt` nuevos, mueve el
// texto anterior a legal-documents-previous.ts y añade su identidad a `legalDocumentIdentities`,
// para seguir mostrando quién lo aceptó. La API pedirá aceptar la nueva, así que la APK y la API
// se publican a la vez.
// La prueba packages/db/src/legal-documents.test.ts fija el contenido de cada versión.

export type LegalDocumentType = "terms" | "privacy" | "ai";

export type LegalDocument = Readonly<{
  id: string;
  type: LegalDocumentType;
  version: number;
  language: "es" | "en";
  publishedAt: string;
  content: string;
}>;

/** La versión vigente de cada documento, ordenadas por tipo. */
export const legalDocuments: readonly LegalDocument[] = [
  {
    id: "9dfc0573-0391-4eb3-b019-c9aca696b60f",
    type: "ai",
    version: 2,
    language: "es",
    publishedAt: "2026-11-27T15:35:39.051656+00:00",
    content: `CONSENTIMIENTO PARA EL USO DE INTELIGENCIA ARTIFICIAL EN NOTESIA
Versión 2 · Vigente desde 27 de noviembre de 2026

Este documento explica cómo NotesIA usa inteligencia artificial (IA) y qué datos tuyos intervienen. Complementa la Política de privacidad y se rige por la Ley Orgánica de Protección de Datos Personales del Ecuador (LOPDP). Responsable: Universidad Estatal de Bolívar (UEB), info@ueb.edu.ec.

1. PARA QUÉ SE USA LA IA
• Asistente: le escribes o le hablas para consultar tus tareas y compromisos, y para que te proponga crearlos, editarlos, completarlos o eliminarlos.
• Configuración inicial: al registrarte, le cuentas tu semana y arma tu horario de estudio y tus compromisos fijos.
El plan de estudio y el aviso de riesgo NO los decide la IA: los calcula la app con reglas fijas a partir de tus tareas, tu horario y tus compromisos.

2. SIEMPRE DECIDES TÚ
La IA solo propone. Nada se guarda ni se cambia hasta que confirmas cada propuesta. La IA puede equivocarse: revisa fechas, horas y nombres antes de confirmar.

3. QUÉ DATOS SE ENVÍAN
• Lo que escribes o dictas al asistente y los últimos mensajes de la conversación, para que entienda el contexto.
• Cuando hace falta para responder: título, tipo, prioridad, fechas, tiempo estimado y avance de tus tareas, y título y horario de tus compromisos.
• La fecha y hora actuales y tu zona horaria.
Antes de enviar tus mensajes, NotesIA oculta los correos, teléfonos y enlaces que escribas. No se envían tu contraseña ni el correo de tu cuenta.
El dictado por voz lo convierte en texto el servicio de voz de tu teléfono (por ejemplo, el de Google en Android), según sus propias condiciones.

4. PROVEEDOR DE IA
Tus datos se procesan con Anthropic (Estados Unidos).
Esto implica una transferencia internacional de datos. El proveedor los procesa para generar la respuesta, según sus condiciones de uso por API. NotesIA no vende tus datos ni los usa para publicidad.

5. CONVERSACIONES GUARDADAS
• Tus conversaciones con el asistente se guardan en nuestros servidores, no en tu teléfono.
• Cada conversación admite hasta 30 mensajes. Al empezar una nueva, la anterior deja de mostrarse, pero se conserva para mejorar el asistente y para atender problemas que reportes.
• También registramos si confirmaste o descartaste cada propuesta, y datos de uso sin el contenido (cantidad de texto procesado, costo y tiempo de respuesta).
• Las conversaciones se incluyen cuando exportas tus datos y se eliminan cuando eliminas tu cuenta.

6. QUÉ NO DEBES ESCRIBIR
No escribas datos sensibles (salud, religión, orientación sexual, datos de otras personas, contraseñas o datos bancarios). El asistente solo está pensado para organizar tus estudios.

7. SI LA IA NO ESTÁ DISPONIBLE
El uso de IA tiene un límite diario. Si se alcanza o el servicio falla, puedes seguir usando NotesIA sin IA: crear tareas y compromisos a mano y llenar tu horario con el formulario.

8. TUS DERECHOS
Puedes pedir acceso, rectificación, eliminación u oposición al tratamiento de tus datos (LOPDP), exportar tus datos desde Perfil > Privacidad y datos, o eliminar tu cuenta. Escríbenos a info@ueb.edu.ec o desde Perfil > Ayuda y reportes.

9. ACEPTACIÓN
Al registrarte aceptas este documento junto con los Términos y la Política de privacidad. Si publicamos una versión nueva, te pediremos aceptarla otra vez antes de seguir usando la app.`,
  },
  {
    id: "9fb89880-3305-476a-9d11-b6aa2d27196a",
    type: "privacy",
    version: 2,
    language: "es",
    publishedAt: "2026-11-27T15:35:39.051656+00:00",
    content: `POLÍTICA DE PRIVACIDAD DE NOTESIA
Versión 2 · Vigente desde 27 de noviembre de 2026

Esta política explica cómo NotesIA trata tus datos personales, conforme a la Ley Orgánica de Protección de Datos Personales del Ecuador (LOPDP) y su Reglamento. Léela antes de aceptar.

1. RESPONSABLE DEL TRATAMIENTO
Responsable: Universidad Estatal de Bolívar (UEB)
Domicilio: Av. Ernesto Che Guevara s/n y Av. Gabriel Secaira, Guaranda, Bolívar, Ecuador
Teléfono: (593) 3 220 6010
Correo para protección de datos: info@ueb.edu.ec

2. QUÉ DATOS TRATAMOS
a) Cuenta: nombre, correo electrónico, contraseña (guardada solo como huella cifrada, nunca en texto plano), avatar elegido, idioma y zona horaria.
b) Planificación: actividades, subtareas, prioridades, fechas límite, tiempos estimados, progreso, estados, eventos fijos, disponibilidad y planes de estudio.
c) Avisos: tus preferencias de notificación y, si activas los avisos en el teléfono, un identificador del dispositivo que guardamos cifrado.
d) Uso de IA (solo si das el consentimiento de IA): los textos que envías al asistente y las sugerencias que devuelve.
e) Datos técnicos de seguridad: sesiones, fechas de acceso y registros necesarios para proteger la cuenta y detectar abusos.
No pedimos datos sensibles (salud, religión, orientación, datos biométricos, etc.). Te pedimos no escribirlos en tus actividades.

3. PARA QUÉ LOS USAMOS (FINES)
- Crear y proteger tu cuenta.
- Guardar y organizar tus actividades y mostrarte tu agenda y estadísticas.
- Calcular una planificación sugerida y detectar riesgo de retraso.
- Enviarte recordatorios y alertas que tú configuras.
- Con tu consentimiento de IA: analizar actividades, estimar tiempos, proponer subtareas y explicar recomendaciones.
- Cumplir obligaciones legales y atender tus solicitudes.
No vendemos tus datos ni los usamos para publicidad.

4. BASE LEGAL
Tratamos tus datos con base en tu consentimiento (art. 7 y 8 de la LOPDP), que das al aceptar esta política, y en la ejecución del servicio que solicitas. El uso de IA requiere un consentimiento aparte y opcional.

5. DECISIONES AUTOMATIZADAS Y PERFILES
NotesIA calcula automáticamente planes de estudio y niveles de riesgo de retraso a partir de tus actividades, tiempos y disponibilidad. Son solo sugerencias: tú decides si aplicarlas, cambiarlas o rechazarlas, y no producen efectos jurídicos. Conforme al art. 20 de la LOPDP puedes pedir una explicación de cualquier recomendación, los criterios usados y los datos considerados, y presentar observaciones.

6. CON QUIÉN SE COMPARTEN (TRANSFERENCIAS)
Solo con proveedores que necesitamos para prestar el servicio, que actúan como encargados:
- Servidor de alojamiento de la aplicación y la base de datos, ubicado en Brasil (Hostinger).
- Brevo (Francia, Unión Europea): envío de correos de verificación y recuperación de cuenta.
- Google Firebase Cloud Messaging (Estados Unidos): entrega de avisos al teléfono, solo si los activas. No recibe el contenido de tus actividades.
- Proveedor de inteligencia artificial Anthropic (Estados Unidos): solo si das el consentimiento de IA y solo con el texto que envías al asistente.
Algunas de estas transferencias son internacionales. Se realizan con tu consentimiento y con las garantías de seguridad exigidas por la LOPDP (arts. 55 a 57) y la normativa de la Superintendencia de Protección de Datos Personales. No compartimos tus datos con otros terceros salvo por orden de autoridad competente.

7. CUÁNTO TIEMPO LOS CONSERVAMOS
Mientras tu cuenta esté activa. Si solicitas eliminar tu cuenta, tus datos se borran al terminar el período de gracia que se te indica al solicitarlo, salvo registros mínimos que la ley obligue a conservar, que se guardan de forma seudonimizada y solo por el tiempo exigido.

8. SEGURIDAD
Usamos conexión cifrada (HTTPS), contraseñas protegidas con Argon2, cifrado de claves e identificadores sensibles y control de acceso por usuario. Si ocurre una vulneración que ponga en riesgo tus derechos, te avisaremos en un término de tres días y notificaremos a la Autoridad en un término de cinco días (arts. 43 y 46 de la LOPDP).

9. TUS DERECHOS
Puedes ejercer en cualquier momento y gratuitamente tus derechos de información, acceso, rectificación y actualización, eliminación, oposición, portabilidad, suspensión del tratamiento y a no ser objeto de decisiones basadas únicamente en valoraciones automatizadas (arts. 12 a 21 de la LOPDP).
Cómo hacerlo:
- Desde la app: editar tu perfil, exportar tus datos (Perfil → Cuenta), eliminar tu cuenta y revocar el consentimiento de IA (Perfil → Privacidad).
- Por correo a info@ueb.edu.ec, indicando tu solicitud desde el correo de tu cuenta.
Responderemos en un plazo máximo de quince (15) días.
Si no estás conforme con la respuesta, puedes presentar un reclamo ante la Superintendencia de Protección de Datos Personales (https://spdp.gob.ec).

10. CONSECUENCIAS DE NO ENTREGAR TUS DATOS
Sin correo y contraseña no es posible crear la cuenta. Los demás datos son opcionales: si no los registras, las funciones de planificación y estadísticas serán más limitadas. Si registras datos erróneos, los planes y recordatorios pueden ser inexactos.

11. MENORES DE EDAD
NotesIA está dirigida a estudiantes universitarios. Si tienes entre 15 y 18 años puedes ejercer tus derechos directamente; si eres menor de 15 años necesitas autorización de tu representante legal para usar la app.

12. REVOCAR TU CONSENTIMIENTO
Puedes retirar tu consentimiento en cualquier momento. Revocar el consentimiento de IA desactiva solo las funciones de IA. Revocar el consentimiento de esta política implica dejar de usar NotesIA; puedes solicitar la eliminación de tu cuenta.

13. CAMBIOS A ESTA POLÍTICA
Si la cambiamos, publicaremos una nueva versión y te pediremos aceptarla antes de seguir usando la app.`,
  },
  {
    id: "adf7e894-f998-4404-8e9f-0a1c2a3d0577",
    type: "terms",
    version: 1,
    language: "es",
    publishedAt: "2026-09-26T02:53:05.345017+00:00",
    content: `TÉRMINOS DE USO DE NOTESIA
Versión 1 · Vigentes desde 25 de septiembre de 2026

1. QUÉ ES NOTESIA
NotesIA es una aplicación para que estudiantes planifiquen y den seguimiento a sus actividades académicas, personales y cotidianas, con apoyo opcional de inteligencia artificial. La presta Universidad Estatal de Bolívar (UEB) (en adelante, "nosotros"), con domicilio en Av. Ernesto Che Guevara s/n y Av. Gabriel Secaira, Guaranda, Bolívar, Ecuador. Contacto: info@ueb.edu.ec.

2. ACEPTACIÓN
Al crear una cuenta y marcar "He leído y acepto" aceptas estos Términos y la Política de Privacidad. Si no estás de acuerdo, no uses la app.

3. TU CUENTA
- Debes dar datos reales y mantener tu contraseña en secreto. Eres responsable de lo que se haga con tu cuenta.
- Avísanos a info@ueb.edu.ec si crees que alguien accedió sin permiso.
- Si tienes menos de 15 años necesitas autorización de tu representante legal.

4. USO PERMITIDO
Te comprometes a no:
- Usar la app para fines ilícitos o para guardar contenido que vulnere derechos de terceros.
- Intentar acceder a cuentas o datos ajenos, vulnerar la seguridad, sobrecargar el servicio o extraer datos de forma automatizada.
- Registrar datos personales sensibles tuyos o de otras personas.
Podemos suspender cuentas que incumplan estas reglas, informándote el motivo cuando sea posible.

5. TU CONTENIDO
Las actividades y datos que registras son tuyos. Solo los usamos para prestarte el servicio, según la Política de Privacidad. Puedes exportarlos o eliminar tu cuenta cuando quieras desde la app.

6. INTELIGENCIA ARTIFICIAL Y PLANIFICACIÓN AUTOMÁTICA
- Las funciones de IA son opcionales y requieren un consentimiento aparte.
- Los planes, estimaciones, alertas de riesgo y recomendaciones son sugerencias y pueden contener errores. Tú decides si aceptarlas, cambiarlas o rechazarlas; revísalas antes de aplicarlas.
- NotesIA no reemplaza la información oficial de tus docentes o de tu universidad: verifica siempre fechas y requisitos con la fuente oficial.

7. DISPONIBILIDAD
Procuramos que el servicio esté disponible y que tus datos se respalden, pero puede haber interrupciones por mantenimiento, fallas o causas ajenas. Los recordatorios dependen de tu conexión y de la configuración de tu teléfono, por lo que no garantizamos que siempre lleguen a tiempo.

8. RESPONSABILIDAD
El servicio se ofrece tal como está, con fines de apoyo a la organización personal. En la medida que permita la ley ecuatoriana, no respondemos por la pérdida de calificaciones, plazos u oportunidades derivada de confiar únicamente en la app. Nada de lo anterior limita los derechos que te reconocen la Ley Orgánica de Protección de Datos Personales ni la Ley Orgánica de Defensa del Consumidor.

9. PROPIEDAD INTELECTUAL
El software, diseño y marca de NotesIA nos pertenecen o los usamos con licencia. No puedes copiarlos ni redistribuirlos sin autorización. Los avatares incluidos se usan conforme a sus licencias.

10. TERMINACIÓN
Puedes dejar de usar NotesIA y eliminar tu cuenta cuando quieras desde Perfil → Cuenta. Podemos dar por terminado el servicio o una cuenta que incumpla estos Términos.

11. CAMBIOS
Si cambiamos estos Términos publicaremos una nueva versión y te pediremos aceptarla antes de seguir usando la app.

12. LEY Y JURISDICCIÓN
Estos Términos se rigen por las leyes de la República del Ecuador. Cualquier controversia se someterá a los jueces competentes de Guaranda, provincia de Bolívar, sin perjuicio de tu derecho a acudir a la Superintendencia de Protección de Datos Personales o a otras autoridades de protección.`,
  },
];

/** Qué texto es cada versión aceptada, sin su contenido. Incluye las versiones anteriores. */
export const legalDocumentIdentities: ReadonlyArray<
  Pick<LegalDocument, "id" | "type" | "version" | "language">
> = [
  ...legalDocuments.map(({ id, type, version, language }) => ({ id, type, version, language })),
  // Versiones anteriores: su texto está en legal-documents-previous.ts.
  { id: "92dffa9e-bfaf-48c8-91a7-caca4a9b8dca", type: "ai", version: 1, language: "es" },
  { id: "79d07638-e342-49d2-8f6f-7e7ae22cb984", type: "privacy", version: 1, language: "es" },
];
