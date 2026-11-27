import type { Pool } from "pg";
import { type AuthMailRepository, createAuthMailRepository } from "./auth-mail-repository";

export function createVerificationMailRepository(pool: Pool, secret: string) {
  return createAuthMailRepository(pool, secret, "verification");
}

export type VerificationMailRepository = AuthMailRepository;
