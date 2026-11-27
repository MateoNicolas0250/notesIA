import {
  readAuthMailConfig,
  readDeletionPolicy,
  readWorkerHealthListenConfig,
} from "@notesia/config";
import {
  createAccountDeletionRepository,
  createAiRepository,
  createIdempotencyRepository,
  createNotificationSchedulerRepository,
  createPushDeliveryRepository,
  createPushTokenCipher,
  createRecoveryMailRepository,
  createTracedPool,
  createVerificationMailRepository,
  purgeExpiredSecureStorage,
  purgeOldNotifications,
  purgeOldPlans,
  purgeUnverifiedAccounts,
} from "@notesia/db";
import {
  configureTraceObserver,
  writeTraceObservation,
  writeWorkerObservation,
} from "@notesia/observability";
import { Pool } from "pg";
import { createAuthSmtpSender } from "./auth-smtp";
import { createAutoPlanner } from "./auto-planner";
import { createFcmSender } from "./fcm";
import { createWorkerHealthServer } from "./health-server";
import { createRiskReassessment } from "./risk-reassessment";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
configureTraceObserver(writeTraceObservation);
const pool = createTracedPool(new Pool({ connectionString: databaseUrl, max: 2 }));
const scheduler = createNotificationSchedulerRepository(pool);
const riskReassessment = createRiskReassessment(pool);
const autoPlanner = createAutoPlanner(pool);
const pushCipher = process.env.PUSH_ENCRYPTION_KEY
  ? createPushTokenCipher(process.env.PUSH_ENCRYPTION_KEY)
  : null;
const fcmSender = process.env.FCM_PROJECT_ID
  ? createFcmSender({
      projectId: process.env.FCM_PROJECT_ID,
      serviceAccountJson: process.env.FCM_SERVICE_ACCOUNT_JSON,
    })
  : null;
if (fcmSender && !pushCipher)
  throw new Error("PUSH_ENCRYPTION_KEY is required when FCM_PROJECT_ID is set");
const push = pushCipher && fcmSender ? createPushDeliveryRepository(pool, pushCipher) : null;
const mailConfig = readAuthMailConfig(process.env);
const mailSender = mailConfig ? createAuthSmtpSender(mailConfig.smtp) : null;
if (mailSender && !process.env.BETTER_AUTH_SECRET)
  throw new Error("BETTER_AUTH_SECRET is required for authentication mail");
const recovery = mailSender
  ? createRecoveryMailRepository(pool, process.env.BETTER_AUTH_SECRET as string)
  : null;
const verification = mailSender
  ? createVerificationMailRepository(pool, process.env.BETTER_AUTH_SECRET as string)
  : null;
const deletionPolicy = readDeletionPolicy(process.env);
if (deletionPolicy && !process.env.BETTER_AUTH_SECRET)
  throw new Error("BETTER_AUTH_SECRET is required for account deletion");
const deletion = deletionPolicy
  ? createAccountDeletionRepository(pool, deletionPolicy, process.env.BETTER_AUTH_SECRET)
  : null;
let nextAuditCleanup = 0;
const idempotency = createIdempotencyRepository(pool);
const ai = createAiRepository(pool);
const health = createWorkerHealthServer(readWorkerHealthListenConfig(process.env));
let nextStorageCleanup = 0;
let nextAiReconciliation = 0;
let running = true;
const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

process.on("SIGTERM", () => {
  running = false;
});
process.on("SIGINT", () => {
  running = false;
});

while (running) {
  const started = performance.now();
  try {
    // Sin base no hay trabajo: la vuelta solo cuenta como sana si la base responde.
    await pool.query("SELECT 1");
    health.beat();
    const verificationResult =
      verification && mailSender
        ? await verification.processOne(mailSender.verification)
        : { kind: "empty" as const };
    const recoveryResult =
      recovery && mailSender
        ? await recovery.processOne(mailSender.recovery)
        : { kind: "empty" as const };
    const planResult = await autoPlanner.processOne();
    const riskResult = await riskReassessment.processOne();
    const scheduled =
      (await scheduler.processDue()) + (riskResult.kind === "assessed" ? riskResult.alerts : 0);
    const pushResult =
      push && fcmSender ? await push.processOne(fcmSender) : { kind: "empty" as const };
    const deletionResult = deletion ? await deletion.processDue() : "empty";
    let aiReconciled = 0;
    if (Date.now() >= nextAiReconciliation) {
      aiReconciled = await ai.reconcileAbandoned();
      nextAiReconciliation = aiReconciled === 500 ? 0 : Date.now() + 60_000;
    }
    if (deletion && Date.now() >= nextAuditCleanup) {
      await deletion.purgeExpiredAudit();
      nextAuditCleanup = Date.now() + 60 * 60 * 1000;
    }
    if (Date.now() >= nextStorageCleanup) {
      const expiredSessions = await purgeExpiredSecureStorage(pool);
      const expiredKeys = await idempotency.purgeExpired();
      const unverified = await purgeUnverifiedAccounts(pool);
      // Primero los avisos viejos: así sus planes también pueden borrarse.
      const oldNotices = await purgeOldNotifications(pool);
      const oldPlans = await purgeOldPlans(pool);
      if (
        expiredSessions < 500 &&
        expiredKeys < 500 &&
        unverified < 500 &&
        oldPlans < 500 &&
        oldNotices < 500
      )
        nextStorageCleanup = Date.now() + 60 * 60 * 1000;
    }
    const idle =
      planResult.kind === "empty" &&
      riskResult.kind === "empty" &&
      verificationResult.kind === "empty" &&
      recoveryResult.kind === "empty" &&
      scheduled === 0 &&
      pushResult.kind === "empty" &&
      deletionResult === "empty" &&
      aiReconciled === 0;
    if (idle) {
      await pause(3000);
    } else {
      writeWorkerObservation({
        outcome: "processed",
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        verification: Number(verificationResult.kind !== "empty"),
        recovery: Number(recoveryResult.kind !== "empty"),
        plan: Number(planResult.kind !== "empty"),
        risk: Number(riskResult.kind !== "empty"),
        scheduled,
        push: Number(pushResult.kind !== "empty"),
        deletion: Number(deletionResult !== "empty"),
        aiReconciled,
      });
    }
  } catch {
    // Payloads and database errors may contain private data. Retry without logging them.
    writeWorkerObservation({
      outcome: "error",
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    });
    await pause(5000);
  }
}
health.stop();
await pool.end();
