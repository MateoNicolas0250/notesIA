import {
  readApiRuntimeConfig,
  readDeletionPolicy,
  readOperationalAlertConfig,
  readWorkerHealthUrl,
} from "@notesia/config";
import {
  createAccountDeletionRepository,
  createAccountExportRepository,
  createActivityRepository,
  createAdminRateLimiter,
  createAdminRepository,
  createAiContextRepository,
  createAiRepository,
  createAnnouncementRepository,
  createAssistantSessionRepository,
  createAvailabilityRepository,
  createCalendarEventRepository,
  createNotificationPreferenceRepository,
  createNotificationRepository,
  createPlanRepository,
  createPreferenceRepository,
  createPrivacyRepository,
  createProfileRepository,
  createPushDeviceRepository,
  createPushTokenCipher,
  createReportRepository,
  createSubtaskRepository,
  createTracedPool,
} from "@notesia/db";
import {
  configureTraceObserver,
  writeHttpObservation,
  writeTraceObservation,
} from "@notesia/observability";
import { Pool } from "pg";
import { createApiShutdown } from "./api-lifecycle";
import { createApp } from "./app";
import {
  adminOrigin,
  auth,
  handler as authHandler,
  pool as authPool,
  getSession,
} from "./auth/auth";
import { createAiGateway } from "./modules/ai/gateway";
import { createAiKeyCipher } from "./modules/ai/key-cipher";
import { createOperationalMonitor } from "./operational-monitor";
import { createWorkerHealthProbe } from "./worker-health";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}
const runtime = readApiRuntimeConfig(process.env);

configureTraceObserver(writeTraceObservation);
const domainPool = createTracedPool(new Pool({ connectionString: databaseUrl, max: 10 }));
const aiRepository = createAiRepository(domainPool);
const aiKeyCipher = process.env.AI_ENCRYPTION_KEY
  ? createAiKeyCipher(process.env.AI_ENCRYPTION_KEY)
  : null;
const pushCipher = process.env.PUSH_ENCRYPTION_KEY
  ? createPushTokenCipher(process.env.PUSH_ENCRYPTION_KEY)
  : null;
const deletionPolicy = readDeletionPolicy(process.env);
const operationalAlertConfig = readOperationalAlertConfig(process.env);
const adminRepository = createAdminRepository(
  domainPool,
  process.env.BETTER_AUTH_SECRET as string,
  createWorkerHealthProbe(readWorkerHealthUrl(process.env)),
);
const app = createApp(
  async () => {
    await domainPool.query("SELECT 1");
  },
  authHandler,
  {
    getSession,
    profiles: createProfileRepository(domainPool),
    preferences: createPreferenceRepository(domainPool),
  },
  {
    getSession,
    activities: createActivityRepository(domainPool),
    profiles: createProfileRepository(domainPool),
  },
  {
    getSession,
    activities: createActivityRepository(domainPool),
    subtasks: createSubtaskRepository(domainPool),
  },
  {
    getSession,
    events: createCalendarEventRepository(domainPool),
    profiles: createProfileRepository(domainPool),
  },
  {
    getSession,
    availability: createAvailabilityRepository(domainPool),
    events: createCalendarEventRepository(domainPool),
    profiles: createProfileRepository(domainPool),
  },
  {
    getSession,
    plans: createPlanRepository(domainPool),
    preferences: createPreferenceRepository(domainPool),
    activities: createActivityRepository(domainPool),
    availability: createAvailabilityRepository(domainPool),
    events: createCalendarEventRepository(domainPool),
    profiles: createProfileRepository(domainPool),
  },
  {
    getSession,
    notifications: createNotificationRepository(domainPool),
    preferences: createNotificationPreferenceRepository(domainPool),
  },
  {
    getSession,
    privacy: createPrivacyRepository(domainPool),
  },
  {
    getSession,
    admin: adminRepository,
    reports: createReportRepository(domainPool),
    announcements: createAnnouncementRepository(domainPool),
    rateLimiter: createAdminRateLimiter(domainPool, process.env.BETTER_AUTH_SECRET as string),
    verifyPassword: async (headers, password) => {
      try {
        return (await auth.api.verifyPassword({ headers, body: { password } })).status;
      } catch {
        return false;
      }
    },
    ai: aiRepository,
    aiKeyCipher,
    allowedOrigin: adminOrigin,
    alertPolicy: { aiCostLimitUsd15m: operationalAlertConfig?.aiCostLimitUsd15m ?? null },
  },
  {
    getSession,
    gateway: createAiGateway(aiRepository, aiKeyCipher),
    context: createAiContextRepository(domainPool),
    sessions: createAssistantSessionRepository(domainPool),
  },
  {
    getSession,
    verifyPassword: async (headers, password) => {
      try {
        return (await auth.api.verifyPassword({ headers, body: { password } })).status;
      } catch {
        return false;
      }
    },
    exports: createAccountExportRepository(domainPool),
  },
  {
    getSession,
    devices: createPushDeviceRepository(domainPool),
    cipher: pushCipher,
  },
  {
    getSession,
    verifyPassword: async (headers, password) => {
      try {
        return (await auth.api.verifyPassword({ headers, body: { password } })).status;
      } catch {
        return false;
      }
    },
    deletions: deletionPolicy
      ? createAccountDeletionRepository(domainPool, deletionPolicy, process.env.BETTER_AUTH_SECRET)
      : null,
  },
  writeHttpObservation,
  writeTraceObservation,
);

const server = Bun.serve({
  hostname: runtime.hostname,
  port: runtime.port,
  fetch: app.fetch,
});

const operationalMonitor = operationalAlertConfig
  ? createOperationalMonitor({
      config: operationalAlertConfig,
      readHealth: () => adminRepository.systemHealth(),
    })
  : null;
operationalMonitor?.start();

const shutdown = createApiShutdown({
  server,
  monitor: operationalMonitor,
  pools: [domainPool, authPool],
  graceMs: runtime.shutdownGraceMs,
});
const handleShutdown = () => {
  void shutdown().catch(() => {
    process.exitCode = 1;
    console.error("API graceful shutdown failed");
  });
};
process.once("SIGTERM", handleShutdown);
process.once("SIGINT", handleShutdown);
