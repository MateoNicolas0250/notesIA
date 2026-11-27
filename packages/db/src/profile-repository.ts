import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { userProfiles } from "./schema";

type ProfileChanges = {
  displayName: string;
  language: "es" | "en";
  timeZone: string;
  avatar?: string;
  version: number;
};

/** Lo que el perfil lee de la cuenta: nada más de esa fila sale de aquí. */
const profile = {
  userId: userProfiles.userId,
  displayName: userProfiles.displayName,
  language: userProfiles.language,
  timeZone: userProfiles.timeZone,
  avatar: userProfiles.avatar,
  onboardingCompletedAt: userProfiles.onboardingCompletedAt,
  version: userProfiles.version,
  createdAt: userProfiles.createdAt,
  updatedAt: userProfiles.updatedAt,
};

export function createProfileRepository(pool: Pool) {
  const db = drizzle({ client: pool });

  return {
    async get(userId: string) {
      const rows = await db
        .select(profile)
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      return rows[0] ?? null;
    },
    async update(userId: string, changes: ProfileChanges) {
      const rows = await db
        .update(userProfiles)
        .set({
          displayName: changes.displayName,
          language: changes.language,
          timeZone: changes.timeZone,
          ...(changes.avatar ? { avatar: changes.avatar } : {}),
          version: sql`${userProfiles.version} + 1`,
          updatedAt: new Date(),
          // En SET, las columnas todavía tienen el valor anterior.
          accountUpdatedAt: sql`CASE WHEN ${userProfiles.displayName} IS DISTINCT FROM
            ${changes.displayName} THEN now() ELSE ${userProfiles.accountUpdatedAt} END`,
        })
        .where(and(eq(userProfiles.userId, userId), eq(userProfiles.version, changes.version)))
        .returning(profile);
      return rows[0] ?? null;
    },
    /** Marca terminada la configuración inicial; repetirlo no cambia la fecha. */
    async completeOnboarding(userId: string) {
      await pool.query(
        `UPDATE autenticacion.usuarios SET configuracion_inicial_en = now()
         WHERE id = $1 AND configuracion_inicial_en IS NULL`,
        [userId],
      );
      return this.get(userId);
    },
  };
}

export type ProfileRepository = ReturnType<typeof createProfileRepository>;
