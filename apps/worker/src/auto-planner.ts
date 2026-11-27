import {
  createActivityRepository,
  createAvailabilityRepository,
  createCalendarEventRepository,
  createPlanRepository,
  createPreferenceRepository,
  createProfileRepository,
} from "@notesia/db";
import {
  computePlanning,
  localDayBounds,
  remainingWorkMinutes,
  shiftLocalDate,
} from "@notesia/domain";
import type { Pool } from "pg";

/** Días que cubre el plan automático, empezando hoy. */
export const AUTO_PLAN_DAYS = 7;

type Candidate = { userId: string; today: string };

/**
 * Plan automático: cuando cambian las tareas, las horas ocupadas, el horario de
 * estudio o las preferencias (la revisión de planificación), o empieza un día
 * nuevo, rehace el plan de hoy a 7 días con el planificador determinístico y lo
 * aplica sin pedir confirmación ni avisar "Plan aplicado". Lo que no alcance lo
 * avisa la reevaluación de riesgo, como siempre.
 */
export function createAutoPlanner(pool: Pool) {
  const activities = createActivityRepository(pool);
  const availability = createAvailabilityRepository(pool);
  const events = createCalendarEventRepository(pool);
  const plans = createPlanRepository(pool);
  const preferences = createPreferenceRepository(pool);
  const profiles = createProfileRepository(pool);

  const remember = (userId: string, revision: string, today: string) =>
    pool.query(
      `UPDATE autenticacion.usuarios SET plan_automatico_revision = $2,
         plan_automatico_fecha = $3, plan_automatico_intentado_en = now()
       WHERE id = $1`,
      [userId, revision, today],
    );

  return {
    /** `onlyUserId` limita la búsqueda a un estudiante (para pruebas). */
    async processOne(now: Date = new Date(), onlyUserId: string | null = null) {
      const candidates = await pool.query<Candidate>(
        `SELECT account.id AS "userId", local_day.today::text AS today
         FROM autenticacion.usuarios account
         CROSS JOIN LATERAL (
           SELECT timezone(account.zona_horaria, $1::timestamptz)::date AS today
         ) local_day
         WHERE account.configuracion_inicial_en IS NOT NULL
           AND ($2::uuid IS NULL OR account.id = $2)
           AND EXISTS (SELECT 1 FROM dominio.reglas_disponibilidad rule
             WHERE rule.usuario_id = account.id AND rule.archivado_en IS NULL)
           AND (account.plan_automatico_intentado_en IS NULL
             OR account.plan_automatico_revision IS DISTINCT FROM account.revision_planificacion
             OR account.plan_automatico_fecha <> local_day.today)
         ORDER BY account.plan_automatico_intentado_en NULLS FIRST, account.id LIMIT 1`,
        [now, onlyUserId],
      );
      const candidate = candidates.rows[0];
      if (!candidate) return { kind: "empty" as const };
      const { userId, today } = candidate;

      const revision = await plans.getRevision(userId);
      const [profile, prefs, active] = await Promise.all([
        profiles.get(userId),
        preferences.get(userId),
        plans.getActive(userId),
      ]);
      if (!profile || !prefs) {
        await remember(userId, revision, today);
        return { kind: "skipped" as const };
      }
      const from = today;
      const through = shiftLocalDate(today, AUTO_PLAN_DAYS);
      const startsAt = localDayBounds(from, profile.timeZone).startsAt;
      const endsAt = localDayBounds(through, profile.timeZone).startsAt;
      const [rules, busy, pending] = await Promise.all([
        availability.listRules(userId),
        events.listInRange(userId, { startsAt: new Date(startsAt), endsAt: new Date(endsAt) }),
        activities.listForPlanning(userId),
      ]);
      if (pending.length > 500) {
        await remember(userId, revision, today);
        return { kind: "skipped" as const };
      }
      const limits = {
        minSessionMinutes: prefs.minSessionMinutes,
        maxSessionMinutes: prefs.maxSessionMinutes,
        maxDailyMinutes: prefs.maxDailyMinutes,
      };
      const computed = computePlanning({
        source: {
          calendar: {
            from,
            through,
            timeZone: profile.timeZone,
            rules: rules.filter((rule) => !rule.archivedAt),
            blocked: busy.map((event) => ({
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
        },
        lockedBlocks: [],
        now: now.toISOString(),
        limits,
      });
      if (computed.kind !== "computed") {
        await remember(userId, revision, today);
        return { kind: "skipped" as const };
      }
      const draft = await plans.createDraft(userId, {
        id: crypto.randomUUID(),
        from,
        through,
        ...limits,
        algorithmVersion: computed.algorithmVersion,
        sourceRevision: revision,
        basePlanId: active?.id ?? null,
        blocks: computed.blocks.map((block) => ({
          id: crypto.randomUUID(),
          activityId: block.activityId,
          startsAt: new Date(block.startsAt),
          endsAt: new Date(block.endsAt),
          isLocked: false,
        })),
      });
      if (!draft) throw new Error("Automatic plan draft was not persisted");
      const applied = await plans.apply(userId, draft.id, draft.version);
      if (applied.kind !== "applied") {
        // Los datos cambiaron mientras se calculaba: se intenta de nuevo en la próxima vuelta.
        await plans.reject(userId, draft.id, draft.version);
        return { kind: "retry" as const };
      }
      await remember(userId, revision, today);
      return { kind: "planned" as const };
    },
  };
}
