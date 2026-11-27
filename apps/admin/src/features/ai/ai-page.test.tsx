import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { AiPage } from "./ai-page";

afterEach(() => {
  vi.unstubAllGlobals();
});

const queue = { pending: 0, ready: 0, inFlight: 0, dead: 0, oldestReadyAt: null };
const health = {
  database: "ready",
  checkedAt: "2026-09-25T05:00:00.000Z",
  queues: { outbox: queue, push: queue, recoveryMail: queue, verificationMail: queue },
  worker: { lastSeenAt: "2026-09-25T04:59:59.000Z", seenRecently: true },
  ai: { windowMinutes: 15, knownCostUsd: "0.000000000", uncostedRequests: 0, providers: [] },
  alerts: [],
};
const route = {
  useCase: "assistant_chat",
  provider: "openai",
  modelId: "gpt-6-luna",
  timeoutMs: 30000,
  maxOutputTokens: 2048,
  dailyBudgetTokens: 4000000,
  inputPriceUsdPerMillion: "0.100000",
  outputPriceUsdPerMillion: "0.500000",
  enabled: true,
};
const usage = {
  from: "2026-09-20",
  through: "2026-09-27",
  items: [
    {
      // El consumo de un caso retirado sigue visible.
      useCase: "extract_activity",
      provider: "openai",
      status: "success",
      requests: 2,
      reservedTokens: 40,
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
};

function renderPage() {
  const sent: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        sent.push({ path, body });
        return Response.json({ useCase: "assistant_chat", ...body });
      }
      if (path === "/v1/admin/system-health") return Response.json(health);
      if (path === "/v1/admin/ai/providers")
        return Response.json([
          {
            id: "44444444-4444-4444-8444-444444444444",
            provider: "openai",
            enabled: true,
            keyConfigured: true,
          },
        ]);
      if (path === "/v1/admin/ai/routes") return Response.json([route]);
      if (path.startsWith("/v1/admin/ai/usage")) return Response.json(usage);
      return Response.json({ title: "Ruta inesperada" }, { status: 500 });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AiPage />
    </QueryClientProvider>,
  );
  return sent;
}

test("la pantalla de IA no tiene sugerencias editables ni consultas sin respuesta", async () => {
  renderPage();
  const user = userEvent.setup();
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "Proveedores",
    "Usos de la IA",
    "Uso",
  ]);
  await user.click(screen.getByRole("tab", { name: "Uso" }));
  expect(await screen.findByText("Extraer tarea de un texto")).toBeVisible();
  expect(screen.getByText("Consultas a la IA")).toBeVisible();
  expect(screen.queryByText("Sin respuesta")).toBeNull();
});

test("guardar un uso de la IA envía un solo proveedor, sin respaldo", async () => {
  const sent = renderPage();
  const user = userEvent.setup();
  await user.click(screen.getByRole("tab", { name: "Usos de la IA" }));
  const [saveAssistant] = await screen.findAllByRole("button", { name: "Guardar" });
  await user.click(saveAssistant as HTMLElement);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.path).toBe("/v1/admin/ai/routes/assistant_chat");
  expect(Object.keys(sent[0]?.body as object).sort()).toEqual(
    Object.keys(route)
      .filter((key) => key !== "useCase")
      .sort(),
  );
});
