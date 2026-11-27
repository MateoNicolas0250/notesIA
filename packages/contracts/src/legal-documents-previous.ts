// Versiones anteriores de los textos legales, byte a byte como se aceptaron. La app no las
// incluye (index.ts no las exporta): son la constancia de lo aceptado y las usa la reversión
// de 0080.
import type { LegalDocument } from "./legal-documents";

export const previousLegalDocuments: readonly LegalDocument[] = [
  {
    id: "92dffa9e-bfaf-48c8-91a7-caca4a9b8dca",
    type: "ai",
    version: 1,
    language: "es",
    publishedAt: "2026-09-27T00:38:29.155752+00:00",
    content: `CONSENTIMIENTO PARA EL USO DE INTELIGENCIA ARTIFICIAL EN NOTESIA
Versión 1 · Vigente desde 26 de septiembre de 2026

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

4. PROVEEDORES DE IA
Tus datos se procesan con el proveedor configurado para cada función:
• Anthropic (Estados Unidos).
• DeepSeek (República Popular China).
Esto implica una transferencia internacional de datos. Los proveedores los procesan para generar la respuesta, según sus condiciones de uso por API. NotesIA no vende tus datos ni los usa para publicidad.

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
    id: "79d07638-e342-49d2-8f6f-7e7ae22cb984",
    type: "privacy",
    version: 1,
    language: "es",
    publishedAt: "2026-09-26T02:53:05.345017+00:00",
    content: `POLÍTICA DE PRIVACIDAD DE NOTESIA
Versión 1 · Vigente desde 25 de septiembre de 2026

Esta política explica cómo NotesIA trata tus datos personales, conforme a la Ley Orgánica de Protección de Datos Personales del Ecuador (LOPDP) y su Reglamento. Léela antes de aceptar.

1. RESPONSABLE DEL TRATAMIENTO
Responsable: Universidad Estatal de Bolívar (UEB)
Domicilio: Av. Ernesto Che Guevara s/n y Av. Gabriel Secaira, Guaranda, Bolívar, Ecuador
Teléfono: (593) 3 220 6010
Correo para protección de datos: info@ueb.edu.ec

2. QUÉ DATOS TRATAMOS
a) Cuenta: nombre, correo electrónico, contraseña (guardada solo como huella cifrada, nunca en texto plano), avatar elegido, idioma y zona horaria.
b) Planificación: actividades, subtareas, prioridades, fechas límite, tiempos estimados, progreso, estados, eventos fijos, disponibilidad, planes de estudio y tiempo registrado.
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
- Proveedores de inteligencia artificial OpenAI y Anthropic (Estados Unidos): solo si das el consentimiento de IA y solo con el texto que envías al asistente.
Algunas de estas transferencias son internacionales. Se realizan con tu consentimiento y con las garantías de seguridad exigidas por la LOPDP (arts. 55 a 57) y la normativa de la Superintendencia de Protección de Datos Personales. No compartimos tus datos con otros terceros salvo por orden de autoridad competente.

7. CUÁNTO TIEMPO LOS CONSERVAMOS
Mientras tu cuenta esté activa. Si solicitas eliminar tu cuenta, tus datos se borran al terminar el período de gracia que se te indica al solicitarlo, salvo registros mínimos que la ley obligue a conservar, que se guardan de forma seudonimizada y solo por el tiempo exigido.

8. SEGURIDAD
Usamos conexión cifrada (HTTPS), contraseñas protegidas con Argon2, cifrado de claves e identificadores sensibles, verificación en dos pasos para administradores y control de acceso por usuario. Si ocurre una vulneración que ponga en riesgo tus derechos, te avisaremos en un término de tres días y notificaremos a la Autoridad en un término de cinco días (arts. 43 y 46 de la LOPDP).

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
];
