import {
  createActivityRepository,
  createAvailabilityRepository,
  createCalendarEventRepository,
  createPlanRepository,
  createPreferenceRepository,
  createProfileRepository,
  insertRiskAlerts,
} from "@notesia/db";
import { computePlanning, localDayBounds, remainingWorkMinutes } from "@notesia/domain";
import type { Pool } from "pg";

type Candidate = { userId: string; planId: string };
type LockedPlan = {
  id: string;
  from: string;
  through: string;
  sourceRevision: string;
  checkedRevision: string | null;
  checkAt: Date | null;
  minSessionMinutes: number;
  maxSessionMinutes: number;
  maxDailyMinutes: number;
};

/** Cada cuánto se vuelve a evaluar un plan aunque nada cambie. */
const RECHECK_MINUTES = 15;

/**
 * Evalúa en memoria el riesgo de un plan activo y, en la misma transacción, crea los avisos
 * `risk_alert` y anota la comprobación. El riesgo no se guarda.
 */
export function createRiskReassessment(pool: Pool) {
  const activities = createActivityRepository(pool);
  const availability = createAvailabilityRepository(pool);
  const events = createCalendarEventRepository(pool);
  const plans = createPlanRepository(pool);
  const preferences = createPreferenceRepository(pool);
  const profiles = createProfileRepository(pool);

  return {
    /** `onlyUserId` limita la búsqueda a un estudiante (para pruebas). */
    async processOne(now: Date = new Date(), onlyUserId: string | null = null) {
      const candidates = await pool.query<Candidate>(
        `SELECT p.usuario_id AS "userId", p.id AS "planId"
         FROM dominio.planes p
         JOIN dominio.revisiones_planificacion revision ON revision.usuario_id = p.usuario_id
         WHERE p.estado = 'active' AND ($2::uuid IS NULL OR p.usuario_id = $2) AND (
           p.riesgo_revision_comprobada IS DISTINCT FROM revision.revision
           OR p.riesgo_comprobar_en IS NULL OR p.riesgo_comprobar_en <= $1)
         ORDER BY p.riesgo_comprobar_en NULLS FIRST, p.id LIMIT 1`,
        [now, onlyUserId],
      );
      const candidate = candidates.rows[0];
      if (!candidate) return { kind: "empty" as const };
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Mismo orden que quien guarda: sus preferencias o su perfil y después la revisión.
        // Crear un aviso también las lee bloqueadas.
        await client.query(
          "SELECT 1 FROM dominio.preferencias_usuario WHERE usuario_id = $1 FOR SHARE",
          [candidate.userId],
        );
        await client.query(
          "SELECT 1 FROM dominio.perfiles_usuario WHERE usuario_id = $1 FOR SHARE",
          [candidate.userId],
        );
        const revisionRow = await client.query<{ revision: string }>(
          `SELECT revision::text FROM dominio.revisiones_planificacion
           WHERE usuario_id = $1 FOR SHARE`,
          [candidate.userId],
        );
        const revision = revisionRow.rows[0]?.revision;
        const planRow = await client.query<LockedPlan>(
          `SELECT id, fecha_desde::text AS "from", fecha_hasta::text AS "through",
             revision_origen::text AS "sourceRevision",
             riesgo_revision_comprobada::text AS "checkedRevision",
             riesgo_comprobar_en AS "checkAt",
             sesion_minima AS "minSessionMinutes", sesion_maxima AS "maxSessionMinutes",
             maximo_diario AS "maxDailyMinutes"
           FROM dominio.planes WHERE usuario_id = $1 AND id = $2 AND estado = 'active'
           FOR UPDATE`,
          [candidate.userId, candidate.planId],
        );
        const plan = planRow.rows[0];
        if (
          !revision ||
          !plan ||
          (plan.checkedRevision === revision && plan.checkAt && plan.checkAt > now)
        ) {
          await client.query("COMMIT");
          return { kind: "skipped" as const };
        }
        const [profile, prefs, storedPlan] = await Promise.all([
          profiles.get(candidate.userId),
          preferences.get(candidate.userId),
          plans.get(candidate.userId, plan.id),
        ]);
        if (!profile || !prefs || !storedPlan) throw new Error("Planning source is unavailable");
        const startsAt = localDayBounds(plan.from, profile.timeZone).startsAt;
        const endsAt = localDayBounds(plan.through, profile.timeZone).startsAt;
        const [rules, fixedEvents, pending] = await Promise.all([
          availability.listRules(candidate.userId),
          events.listInRange(candidate.userId, {
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
          }),
          activities.listForPlanning(candidate.userId),
        ]);
        const source = {
          calendar: {
            from: plan.from,
            through: plan.through,
            timeZone: profile.timeZone,
            rules: rules.filter((rule) => !rule.archivedAt),
            blocked: fixedEvents.map((event) => ({
              startsAt: event.startsAt.toISOString(),
              endsAt: event.endsAt.toISOString(),
            })),
          },
          activities: pending
            .map((activity) => ({
              id: activity.id,
              remainingMinutes: remainingWorkMinutes({
                estimatedMinutes: activity.estimatedMinutes ?? 0,
                progressPercent: activity.progressPercent,
              }),
              priority: activity.priority,
              startAfterAt: activity.startAfterAt?.toISOString() ?? null,
              deadlineAt: activity.deadlineAt?.toISOString() ?? null,
              createdAt: activity.createdAt.toISOString(),
            }))
            .filter((activity) => activity.remainingMinutes > 0),
          startsAt,
          endsAt,
        };
        const limits = {
          minSessionMinutes: prefs.minSessionMinutes,
          maxSessionMinutes: prefs.maxSessionMinutes,
          maxDailyMinutes: prefs.maxDailyMinutes,
        };
        const preserveLocks =
          plan.sourceRevision === revision &&
          plan.minSessionMinutes === limits.minSessionMinutes &&
          plan.maxSessionMinutes === limits.maxSessionMinutes &&
          plan.maxDailyMinutes === limits.maxDailyMinutes;
        const lockedBlocks = preserveLocks
          ? storedPlan.blocks
              .filter((block) => block.isLocked)
              .map((block) => ({
                activityId: block.activityId,
                startsAt: block.startsAt.toISOString(),
                endsAt: block.endsAt.toISOString(),
              }))
          : [];
        const assessment =
          pending.length <= 500
            ? computePlanning({ source, lockedBlocks, now: now.toISOString(), limits })
            : { kind: "too_many_activities" as const };
        const risk = assessment.kind === "computed" ? assessment.summary.risk : [];
        const alerts = await insertRiskAlerts(
          client,
          {
            userId: candidate.userId,
            planId: plan.id,
            activityIds: risk
              .filter((item) => item.level === "high")
              .map((item) => item.activityId),
          },
          now,
        );
        // Si un enfriamiento vence antes de la próxima comprobación, se vuelve justo entonces.
        const periodic = new Date(now.getTime() + RECHECK_MINUTES * 60000);
        const checkAt =
          alerts.nextCooldownEndsAt && alerts.nextCooldownEndsAt < periodic
            ? alerts.nextCooldownEndsAt
            : periodic;
        await client.query(
          `UPDATE dominio.planes SET riesgo_revision_comprobada = $3,
             riesgo_comprobar_en = $4 WHERE usuario_id = $1 AND id = $2`,
          [candidate.userId, plan.id, revision, checkAt],
        );
        await client.query("COMMIT");
        return assessment.kind === "computed"
          ? { kind: "assessed" as const, alerts: alerts.created, risk }
          : { kind: "skipped" as const };
      } catch (caught) {
        await client.query("ROLLBACK").catch(() => {});
        throw caught;
      } finally {
        client.release();
      }
    },
  };
}
