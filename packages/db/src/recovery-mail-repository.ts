import type { Pool } from "pg";
import { type AuthMailRepository, createAuthMailRepository } from "./auth-mail-repository";

export function createRecoveryMailRepository(pool: Pool, secret: string) {
  return createAuthMailRepository(pool, secret, "recovery");
}

export type RecoveryMailRepository = AuthMailRepository;
