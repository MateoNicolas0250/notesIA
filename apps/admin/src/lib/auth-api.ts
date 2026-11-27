import { authSessionSchema, authSignInResultSchema } from "@notesia/contracts";
import { z } from "zod";
import { apiRequest } from "./api";

const successSchema = z.unknown();

export type AuthSession = NonNullable<z.infer<typeof authSessionSchema>>;

export const authApi = {
  session: () => apiRequest("/v1/auth/get-session", authSessionSchema),
  signIn: (email: string, password: string) =>
    apiRequest("/v1/auth/sign-in/email", authSignInResultSchema, {
      method: "POST",
      body: { email, password },
    }),
  signOut: () => apiRequest("/v1/auth/sign-out", successSchema, { method: "POST" }),
  resetPassword: (token: string, newPassword: string) =>
    apiRequest("/v1/auth/reset-password", successSchema, {
      method: "POST",
      body: { token, newPassword },
    }),
};
