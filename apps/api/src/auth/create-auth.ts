import { avatarIdSchema } from "@notesia/contracts";
import {
  createPrivacyRepository,
  createRecoveryMailRepository,
  createSecureStorage,
  createTracedPool,
  createVerificationMailRepository,
} from "@notesia/db";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { PostgresDialect } from "kysely";
import { Pool } from "pg";
import { hashPassword, verifyPassword } from "./password";

type AuthOptions = {
  databaseUrl: string;
  secret: string;
  baseURL: string;
  allowSignUp?: boolean;
  rateLimitEnabled?: boolean;
  recovery?: { resetUrl: string; tokenTtlSeconds?: number };
  verificationMail?: { tokenTtlSeconds?: number };
  allowUnverifiedEmailForTests?: boolean;
  trustedOrigins?: string[];
  /**
   * Página web a la que lleva el enlace del correo de verificación. El correo se verifica al
   * abrir el enlace, sin necesitar la app; la página solo muestra el resultado. Sin esto, el
   * enlace redirige a notesia://email-verified (abre la app).
   */
  verificationReturnUrl?: string;
  /** Exige aceptar los términos y la privacidad vigentes al registrarse y lo guarda. */
  requireSignupConsent?: boolean;
};

/** Idioma de los documentos que la app muestra al registrarse. */
const CONSENT_LANGUAGE = "es";

function acceptedDocumentIds(body: unknown) {
  const value = (body as { acceptedDocuments?: unknown } | null)?.acceptedDocuments;
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

/** Origen con que la app móvil firma sus peticiones de autenticación. */
const MOBILE_ORIGIN = "notesia://";
const VERIFICATION_CALLBACK_URL = "notesia://email-verified";

export function createAuth(options: AuthOptions) {
  const recoveryUrl = options.recovery ? new URL(options.recovery.resetUrl) : null;
  if (
    recoveryUrl &&
    (recoveryUrl.protocol !== "https:" ||
      recoveryUrl.username ||
      recoveryUrl.password ||
      recoveryUrl.hash ||
      recoveryUrl.searchParams.has("token"))
  )
    throw new Error("PASSWORD_RESET_URL must be HTTPS without credentials, hash or token");
  const returnUrl = options.verificationReturnUrl ? new URL(options.verificationReturnUrl) : null;
  if (
    returnUrl &&
    (!["http:", "https:"].includes(returnUrl.protocol) ||
      returnUrl.username ||
      returnUrl.password ||
      returnUrl.hash ||
      returnUrl.search)
  )
    throw new Error("Verification return URL must be HTTP(S) without credentials, query or hash");
  const verificationCallbackUrl = returnUrl?.toString() ?? VERIFICATION_CALLBACK_URL;
  // Los correos ya enviados con el retorno anterior siguen siendo válidos hasta que caduquen.
  const allowedCallbackUrls = new Set([verificationCallbackUrl, VERIFICATION_CALLBACK_URL]);
  const tokenTtlSeconds = options.recovery?.tokenTtlSeconds ?? 900;
  if (!Number.isInteger(tokenTtlSeconds) || tokenTtlSeconds < 1 || tokenTtlSeconds > 3600)
    throw new Error("Invalid recovery token lifetime");
  // El enlace de verificación vale 15 minutos; después se pide otro desde la app.
  const verificationTtlSeconds = options.verificationMail?.tokenTtlSeconds ?? 900;
  if (
    !Number.isInteger(verificationTtlSeconds) ||
    verificationTtlSeconds < 1 ||
    verificationTtlSeconds > 86400
  )
    throw new Error("Invalid email verification token lifetime");
  const requireEmailVerification = options.allowUnverifiedEmailForTests !== true;
  if (options.allowSignUp && requireEmailVerification && !options.verificationMail)
    throw new Error("SMTP configuration is required when account registration is enabled");
  const pool = createTracedPool(new Pool({ connectionString: options.databaseUrl, max: 5 }));
  const recoveryMail = options.recovery ? createRecoveryMailRepository(pool, options.secret) : null;
  const verificationMail = options.verificationMail
    ? createVerificationMailRepository(pool, options.secret)
    : null;
  const privacy = options.requireSignupConsent ? createPrivacyRepository(pool) : null;
  const auth = betterAuth({
    appName: "NotesIA",
    hooks: {
      // Sin aceptar la versión vigente de los documentos obligatorios no hay cuenta.
      before: createAuthMiddleware(async (ctx) => {
        if (!privacy || ctx.path !== "/sign-up/email") return;
        const accepted = acceptedDocumentIds(ctx.body);
        const required = await privacy.requiredDocumentIds(CONSENT_LANGUAGE);
        if (required.some((id) => !accepted.includes(id)))
          throw APIError.from("BAD_REQUEST", {
            code: "CONSENT_REQUIRED",
            message: "Acepta los términos de uso y la política de privacidad para crear tu cuenta.",
          });
      }),
    },
    baseURL: options.baseURL,
    basePath: "/v1/auth",
    secret: options.secret,
    database: {
      dialect: new PostgresDialect({ pool }),
      type: "postgres",
      schemaName: "autenticacion",
    },
    user: {
      modelName: "usuarios",
      fields: {
        name: "nombre",
        email: "correo",
        emailVerified: "correo_verificado",
        image: "imagen",
        createdAt: "creado_en",
        updatedAt: "actualizado_en",
      },
      // Avatar elegido al registrarse. Es la única columna del perfil que se declara: el resto,
      // la revisión de planificación, el estado del planificador, el rol y la eliminación de la
      // cuenta quedan fuera, así que Better Auth no las lee ni las escribe.
      additionalFields: {
        avatar: {
          type: "string",
          required: false,
          input: true,
          returned: false,
          fieldName: "avatar",
          validator: { input: avatarIdSchema },
        },
      },
    },
    account: {
      modelName: "cuentas",
      fields: {
        accountId: "cuenta_id",
        providerId: "proveedor_id",
        userId: "usuario_id",
        accessToken: "token_acceso",
        refreshToken: "token_refresco",
        idToken: "token_id",
        accessTokenExpiresAt: "token_acceso_expira_en",
        refreshTokenExpiresAt: "token_refresco_expira_en",
        scope: "alcance",
        password: "contrasena",
        createdAt: "creado_en",
        updatedAt: "actualizado_en",
      },
    },
    // Las verificaciones viven solo en el almacenamiento secundario cifrado: no tienen tabla
    // (migración 0067), así que no activar storeInDatabase.
    verification: {
      storeIdentifier: "hashed",
      storeInDatabase: false,
    },
    secondaryStorage: createSecureStorage(pool, options.secret, {
      requireVerifiedEmail: requireEmailVerification,
    }),
    emailVerification: verificationMail
      ? {
          expiresIn: verificationTtlSeconds,
          sendOnSignUp: true,
          sendOnSignIn: false,
          autoSignInAfterVerification: false,
          sendVerificationEmail: async ({ user, token }) => {
            const url = new URL("/v1/auth/verify-email", options.baseURL);
            url.searchParams.set("token", token);
            url.searchParams.set("callbackURL", verificationCallbackUrl);
            await verificationMail.enqueue(user.id, url.toString(), verificationTtlSeconds);
          },
        }
      : undefined,
    databaseHooks: {
      user: {
        create: {
          // Registra la aceptación hecha en el formulario de registro, con su versión.
          after: async (user, ctx) => {
            if (!privacy || ctx?.path !== "/sign-up/email") return;
            const accepted = acceptedDocumentIds(ctx.body);
            const required = await privacy.requiredDocumentIds(CONSENT_LANGUAGE);
            for (const id of required.filter((id) => accepted.includes(id)))
              await privacy.accept(user.id, id);
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            const account = await pool.query<{
              active: boolean;
              emailVerified: boolean;
              version: number;
              staff: boolean;
            }>(
              `SELECT suspendido_en IS NULL AS active, estado_version AS version
                 , correo_verificado AS "emailVerified"
                 , rol IS NOT NULL AS staff
               FROM autenticacion.usuarios WHERE id = $1`,
              [session.userId],
            );
            // Las cuentas de administración solo entran al panel web, nunca a la app.
            if (account.rows[0]?.staff && ctx?.headers?.get("origin") === MOBILE_ORIGIN)
              throw APIError.from("FORBIDDEN", {
                code: "STAFF_ACCOUNT",
                message: "Esta cuenta es de administración. Entra desde el panel web.",
              });
            if (!account.rows[0]?.active)
              throw APIError.from("FORBIDDEN", {
                code: "ACCOUNT_SUSPENDED",
                message: "Esta cuenta está suspendida.",
              });
            if (requireEmailVerification && !account.rows[0].emailVerified)
              throw APIError.from("FORBIDDEN", {
                code: "EMAIL_NOT_VERIFIED",
                message: "Verifica tu correo antes de iniciar sesión.",
              });
            return { data: { ...session, notesiaAccountVersion: account.rows[0].version } };
          },
        },
      },
    },
    rateLimit: { enabled: options.rateLimitEnabled ?? true, storage: "secondary-storage" },
    advanced: {
      database: { generateId: "uuid" },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !options.allowSignUp,
      requireEmailVerification,
      autoSignIn: !requireEmailVerification,
      minPasswordLength: 12,
      resetPasswordTokenExpiresIn: tokenTtlSeconds,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: recoveryMail
        ? async ({ user, token }) => {
            if (!recoveryUrl) throw new Error("Recovery URL unavailable");
            const url = new URL(recoveryUrl);
            url.searchParams.set("token", token);
            await recoveryMail.enqueue(user.id, url.toString(), tokenTtlSeconds);
          }
        : undefined,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    trustedOrigins: [
      MOBILE_ORIGIN,
      VERIFICATION_CALLBACK_URL,
      ...(returnUrl ? [returnUrl.origin] : []),
      ...(options.trustedOrigins ?? []),
    ],
    plugins: [
      twoFactor({
        issuer: "NotesIA",
        twoFactorTable: "segundos_factores",
        skipVerificationOnEnable: false,
        trustDeviceMaxAge: 0,
        schema: {
          user: { fields: { twoFactorEnabled: "segundo_factor_habilitado" } },
          twoFactor: {
            fields: {
              userId: "usuario_id",
              secret: "secreto",
              backupCodes: "codigos_respaldo",
              verified: "verificado",
              failedVerificationCount: "fallos_verificacion",
              lockedUntil: "bloqueado_hasta",
            },
          },
        },
      }),
    ],
  });

  const getSession = async (headers: Headers) => {
    const session = await auth.api.getSession({ headers });
    return !requireEmailVerification || session?.user.emailVerified ? session : null;
  };
  const handler = async (request: Request) => {
    const requestUrl = new URL(request.url);
    const callbackUrl = requestUrl.searchParams.get("callbackURL");
    if (
      requestUrl.pathname === "/v1/auth/verify-email" &&
      callbackUrl !== null &&
      !allowedCallbackUrls.has(callbackUrl)
    )
      return Response.json(
        { code: "INVALID_CALLBACK_URL", message: "El retorno de verificación no es válido." },
        { status: 400 },
      );
    const response = await auth.handler(request);
    if (!requireEmailVerification || !response.ok || requestUrl.pathname !== "/v1/auth/get-session")
      return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as {
      user?: { emailVerified?: boolean };
    } | null;
    if (!body?.user || body.user.emailVerified) return response;
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    headers.set("Content-Type", "application/json");
    return new Response("null", { status: 200, headers });
  };

  return { auth, pool, getSession, handler };
}
