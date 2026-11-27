# Arquitectura del sistema

## Vista general

```mermaid
flowchart LR
    M[App móvil\nReact Native CLI + Paper] -->|HTTPS JSON| API[API\nBun + Hono]
    A[Admin\nReact + shadcn/ui] -->|HTTPS JSON| API
    API --> AUTH[Auth y autorización]
    API --> DOMAIN[Casos de uso]
    API --> PLANNER[Motor determinístico]
    API --> DB[(PostgreSQL)]
    W[Worker] --> DB
    W --> GATEWAY[AI Gateway]
    GATEWAY --> OAI[OpenAI]
    GATEWAY --> ANT[Anthropic]
    GATEWAY --> DS[DeepSeek]
    M --> LOCAL[(SQLite / caché)]
```

## Responsabilidades

### Mobile

- experiencia del estudiante;
- caché y mutaciones offline permitidas;
- agenda, tareas, horario (franjas de estudio y horas ocupadas), preview y ejecución;
- almacenamiento seguro de sesión;
- nunca contiene secretos ni reglas de autorización.

### Admin

- cuentas, configuración IA, textos legales (solo lectura), auditoría y salud;
- no accede directamente a DB;
- no recupera secrets guardados.

### API

- autenticación y autorización;
- validación;
- transacciones;
- casos de uso;
- motor de planificación y riesgo;
- contratos;
- auditoría.

### Worker

- notificaciones;
- colas de correo y envío push guardadas en sus propias tablas;
- tareas programadas;
- reintentos y dead-letter operativo.

### PostgreSQL

Fuente de verdad. Redis, si se añade, sirve para cache, rate limit, coordinación o cola; nunca sustituye la persistencia transaccional.

## Monorepo

```text
apps/
  mobile/
  admin/
  api/
  worker/
packages/
  contracts/
  domain/
  db/
  config/
  observability/
```

Se usan workspaces de Bun. No se añade un orquestador adicional sin beneficio medido y ADR.

## Módulos API

```text
apps/api/src/
  app/
  middleware/
  modules/
    auth/
    users/
    activities/
    calendar/
    availability/
    planning/
    risk/
    notifications/
    privacy/
    ai/
    admin/
  shared/
```

Flujo pragmático:

```text
route -> validator -> use case -> repository -> PostgreSQL
                         |-> domain service
                         |-> auditoría
```

No crear una clase por cada función. Las abstracciones obligatorias son fronteras externas o variantes reales: DB, reloj, IDs, notificaciones, secrets y proveedores IA.

## Módulos mobile

```text
apps/mobile/src/
  navigation/             # React Navigation
  core/
    api/
    auth/
    config/
    errors/
    storage/
    theme/
  features/
    activities/
    calendar/
    availability/
    planning/
    notifications/
    settings/
  shared/
```

Cada feature crea solo carpetas necesarias: `api`, `components`, `hooks`, `screens`, `schemas`, `types`, `__tests__`.

## Estado mobile

- **TanStack Query:** datos del servidor, cache, invalidación y mutations.
- **Zustand:** estado efímero como filtros o borrador de preview; no duplicar recursos del servidor.
- **React Hook Form + Zod:** formularios.
- **Android Keystore/iOS Keychain:** cookie de sesión mediante react-native-keychain.
- **SQLite:** cache y outbox local acotado.

## Flujo de replanificación

```mermaid
sequenceDiagram
    actor U as Estudiante
    participant M as Mobile
    participant API as API
    participant P as Planner
    participant DB as PostgreSQL

    U->>M: Reorganizar
    M->>API: POST /v1/plans/preview
    API->>DB: Lee actividades, disponibilidad y eventos
    API->>P: Calcula huecos y bloques
    P-->>API: Plan + riesgo + no asignado
    API->>DB: Guarda plan draft
    API-->>M: Preview
    U->>M: Edita y acepta
    M->>API: POST /v1/plans/{id}/apply
    API->>DB: Activa en transacción
    API-->>M: Plan activo
```

## Motor determinístico

Debe ser una librería pura dentro de `packages/domain/planning` con entradas/salidas serializables, reloj inyectado y versión explícita.

Submódulos sugeridos:

- intervalos;
- disponibilidad;
- ranking;
- chunking;
- asignación;
- riesgo;
- validación de invariantes.

Invariantes:

- ningún bloque activo se solapa;
- todo bloque cabe en disponibilidad;
- no cruza un evento fijo;
- duración positiva;
- no asigna más trabajo del restante;
- misma entrada + versión produce mismo resultado.

## Contratos

`packages/contracts` contiene:

- los textos legales vigentes (`legal-documents.ts`), única copia que usan app, API y panel;
- schemas Zod;
- DTO públicos;
- tipos derivados;
- códigos de error;
- paginación;
- Problem Details.

No contiene:

- filas Drizzle;
- entidades con métodos;
- secretos;
- lógica de acceso.

El OpenAPI se genera o se valida contra estos contratos. No mantener dos contratos divergentes.

## Autenticación

Selección base: Better Auth en la API y cliente React Native sin Expo. Reglas:

- el esquema de auth se genera desde la versión real;
- mobile almacena la cookie de sesión solo en Android Keystore/iOS Keychain;
- admin usa cookie HttpOnly/Secure;
- sesiones revocables;
- password reset de un solo uso;
- MFA admin antes de producción;
- ninguna ruta confía en rol del cliente.

## Manejo de errores

Modelo:

```ts
type Problem = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  requestId: string;
  errors?: Array<{ path: string; message: string }>;
};
```

Códigos estables:

- `AUTH_REQUIRED`
- `FORBIDDEN`
- `NOT_FOUND`
- `VALIDATION_FAILED`
- `VERSION_CONFLICT`
- `SCHEDULE_CONFLICT`
- `AI_UNAVAILABLE`
- `RATE_LIMITED`

No filtrar stack, SQL ni respuesta cruda del proveedor.

## Colas y procesos externos

No hay tabla de outbox. Cada trabajo diferido vive en su propia fila: el envío push en
`notificaciones` y los correos en `correos_autenticacion`. El worker reclama filas con
`FOR UPDATE SKIP LOCKED`, usa backoff, idempotencia y límite de intentos.

No se llama a IA dentro de una transacción de negocio. Los avisos internos se
persisten en PostgreSQL y el móvil los consulta por la API.

## AI Gateway

```ts
interface AiGateway {
  generateStructured<T>(request: {
    useCase: AiUseCase;
    schema: unknown;
    payload: unknown;
    consentConfirmed: boolean;
    requestId: string;
  }): Promise<{
    value: T;
    provider: "openai" | "anthropic" | "deepseek";
    modelId: string;
    usage?: { inputTokens?: number; outputTokens?: number };
  }>;
}
```

Cada adaptador traduce autenticación, endpoint, formato, timeout, estructura, usage y errores. El dominio nunca importa SDK de proveedor.

## Admin

```text
apps/admin/src/
  app/
  features/
    users/
    ai-providers/
    ai-routing/
    audit/
    privacy/
    system-health/
  components/
  lib/
```

- Vite + React + shadcn/ui.
- TanStack Router/Query.
- React Hook Form + Zod.
- tablas paginadas desde servidor;
- acciones sensibles con confirmación;
- secretos write-only;
- test de proveedor con datos sintéticos.

## Observabilidad

- logs JSON estructurados;
- request/trace ID;
- `traceparent` W3C y contexto asíncrono entre API, PostgreSQL y worker;
- continuidad persistida mínima en los avisos con envío push y en el correo;
- métricas de latencia, error, colas, IA y costo;
- OpenTelemetry o equivalente;
- crash reporting móvil con redacción;
- no capturar SQL, parámetros, cuerpos privados ni respuesta cruda de proveedores.

## Despliegue conceptual

- API, worker y panel como servicios separados en Dokploy;
- PostgreSQL administrado o con backup automatizado;
- secret manager;
- almacenamiento de artefactos si se añade importación;
- entornos dev/staging/prod;
- migración antes de activar código incompatible;
- health y readiness independientes.
