import { expect, test } from "@playwright/test";

const queue = { pending: 0, ready: 0, inFlight: 0, dead: 0, oldestReadyAt: null };
const health = {
  database: "ready",
  checkedAt: "2026-09-25T05:00:00.000Z",
  queues: {
    push: queue,
    recoveryMail: queue,
    verificationMail: queue,
  },
  worker: { lastSeenAt: "2026-09-25T04:59:59.000Z", seenRecently: true },
  ai: { windowMinutes: 15, knownCostUsd: "0.000000000", uncostedRequests: 0, providers: [] },
  alerts: [],
};

const me = {
  userId: "11111111-1111-4111-8111-111111111111",
  email: "admin@example.test",
  role: "admin",
};

test("an administrator signs in with a password and reaches system health", async ({ page }) => {
  let signedIn = false;
  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/v1/auth/get-session") {
      await route.fulfill({
        json: signedIn
          ? {
              session: {
                id: "session-test",
                createdAt: "2026-09-25T05:00:00.000Z",
                expiresAt: "2026-09-26T05:00:00.000Z",
              },
              user: {
                id: "11111111-1111-4111-8111-111111111111",
                email: "admin@example.test",
                name: "Admin",
                emailVerified: true,
              },
            }
          : null,
      });
      return;
    }
    if (path === "/v1/auth/sign-in/email") {
      signedIn = true;
      await route.fulfill({ json: {} });
      return;
    }
    if (path === "/v1/admin/me") {
      await route.fulfill({ json: me });
      return;
    }
    if (path === "/v1/admin/system-health") {
      await route.fulfill({ json: health });
      return;
    }
    await route.fulfill({ status: 404, json: { error: "unhandled test route" } });
  });

  await page.goto("/login");
  await page.getByLabel("Correo").fill("admin@example.test");
  await page.getByLabel("Contraseña").fill("ExamplePassword2026!");
  await page.getByRole("button", { name: "Entrar" }).click();

  await expect(page.getByRole("heading", { name: "Salud del sistema" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
});

test("an authenticated administrator can open every functional section", async ({ page }) => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const targetId = "22222222-2222-4222-8222-222222222222";
  await page.route("**/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/v1/auth/get-session") {
      await route.fulfill({
        json: {
          session: {
            id: "session-test",
            createdAt: "2026-09-25T05:00:00.000Z",
            expiresAt: "2026-09-26T05:00:00.000Z",
          },
          user: {
            id: userId,
            email: "admin@example.test",
            name: "Admin",
            emailVerified: true,
          },
        },
      });
      return;
    }
    if (path === "/v1/admin/me") {
      await route.fulfill({ json: me });
      return;
    }
    if (path === "/v1/admin/system-health") {
      await route.fulfill({ json: health });
      return;
    }
    if (path === "/v1/admin/users") {
      await route.fulfill({
        json: {
          items: [
            {
              id: targetId,
              email: "student@example.test",
              name: "Student",
              role: null,
              suspendedAt: null,
              version: 1,
              createdAt: "2026-09-20T05:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      });
      return;
    }
    if (path === "/v1/admin/roles") {
      await route.fulfill({
        json: {
          items: [
            {
              userId,
              email: "admin@example.test",
              role: "admin",
              version: 1,
              assignedAt: "2026-09-24T05:00:00.000Z",
              updatedAt: "2026-09-24T05:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      });
      return;
    }
    if (path === "/v1/admin/ai/providers") {
      await route.fulfill({
        json: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            provider: "openai",
            enabled: true,
            keyConfigured: true,
            updatedAt: "2026-09-24T05:00:00.000Z",
          },
        ],
      });
      return;
    }
    if (path === "/v1/admin/ai/routes") {
      await route.fulfill({
        json: [
          {
            useCase: "assistant_chat",
            provider: "openai",
            modelId: "gpt-5-mini-2026-08-01",
            timeoutMs: 10000,
            maxOutputTokens: 512,
            dailyBudgetTokens: 100000,
            inputPriceUsdPerMillion: "0.25",
            outputPriceUsdPerMillion: "2.00",
            enabled: false,
          },
        ],
      });
      return;
    }
    if (path === "/v1/admin/ai/usage") {
      await route.fulfill({
        json: {
          from: url.searchParams.get("from"),
          through: url.searchParams.get("through"),
          items: [
            {
              useCase: "assistant_chat",
              provider: "openai",
              status: "success",
              requests: 2,
              reservedTokens: 0,
              inputTokens: 20,
              outputTokens: 10,
              knownCostUsd: "0.000025000",
              totalCostUsd: "0.000025000",
              uncostedRequests: 0,
              averageDurationMs: 100,
              p95DurationMs: 120,
              unmeasuredRequests: 0,
            },
          ],
        },
      });
      return;
    }
    if (path === "/v1/admin/audit") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "55555555-5555-4555-8555-555555555555",
              actorId: userId,
              action: "account.suspended",
              targetId,
              actorEmail: "admin@example.test",
              target: { kind: "user", email: "student@example.test" },
              recordedAt: "2026-09-25T05:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: `unhandled ${path}` } });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Salud del sistema" })).toBeVisible();

  await page.getByRole("link", { name: "Usuarios" }).click();
  await expect(page.getByRole("heading", { name: "Usuarios" })).toBeVisible();
  await expect(page.getByText("student@example.test")).toBeVisible();

  await page.getByRole("link", { name: "Roles" }).click();
  await expect(page.getByRole("heading", { name: "Roles" })).toBeVisible();
  await expect(page.getByText("admin@example.test").last()).toBeVisible();

  await page.getByRole("link", { name: "Privacidad" }).click();
  await expect(page.getByRole("heading", { name: "Privacidad y términos" })).toBeVisible();
  await expect(page.getByText("Política de privacidad")).toBeVisible();

  await page.getByRole("link", { name: "IA" }).click();
  await expect(page.getByRole("heading", { name: "Configuración de IA" })).toBeVisible();
  await expect(page.getByText("Activo · la API key guardada nunca se muestra")).toBeVisible();
  await page.getByRole("tab", { name: "Usos de la IA" }).click();
  await expect(page.getByText("Asistente de IA")).toBeVisible();
  await page.getByRole("tab", { name: "Uso", exact: true }).click();
  await expect(page.getByRole("cell", { name: "Correcta" })).toBeVisible();

  await page.getByRole("link", { name: "Auditoría" }).click();
  await expect(page.getByRole("heading", { name: "Auditoría administrativa" })).toBeVisible();
  await expect(page.getByText("Cuenta suspendida")).toBeVisible();
});
