import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { UsersPage } from "./users-page";

afterEach(() => {
  vi.unstubAllGlobals();
});

const account = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "estudiante@example.test",
  name: "Estudiante Sintético",
  role: null,
  suspendedAt: null,
  version: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const detail = {
  ...account,
  emailVerified: true,
  twoFactorEnabled: false,
  updatedAt: "2026-01-02T00:00:00.000Z",
  profile: null,
  counts: {
    activities: 7,
    completedActivities: 4,
    commitments: 2,
    studyHours: 3,
    pushDevices: 1,
    // Un dato que la API ya no envía no debe volver a mostrarse.
    streakDays: 5,
  },
  deletionRequestedAt: null,
};

test("la ficha de una cuenta resume el uso de la app sin la racha", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/v1/admin/me")
        return Response.json({ userId: account.id, email: "admin@example.test", role: "support" });
      if (path === "/v1/admin/users") return Response.json({ items: [account], nextCursor: null });
      if (path === `/v1/admin/users/${account.id}`) return Response.json(detail);
      return Response.json({ title: "Ruta inesperada" }, { status: 500 });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <UsersPage />
    </QueryClientProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "Abrir acciones" }));
  await user.click(await screen.findByRole("menuitem", { name: "Ver" }));
  const usage = (await screen.findByRole("heading", { name: "Uso de la app" })).parentElement;
  if (!usage) throw new Error("Falta la sección de uso");

  const rows = within(usage)
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
  expect(rows).toEqual([
    ["Tareas", "7 (4 completadas)"],
    ["Horas ocupadas", "2"],
    ["Tramos de horario de estudio", "3"],
    ["Dispositivos con notificaciones", "1"],
  ]);
});
