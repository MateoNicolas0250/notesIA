import { enqueueMutation, syncOutbox } from "@/core/offline/outbox";

const mockExecute = jest.fn();

jest.mock("@/core/offline/database", () => ({
  localDatabase: async () => ({
    execute: mockExecute,
    transaction: async (run: (tx: { execute: typeof mockExecute }) => Promise<void>) =>
      run({ execute: mockExecute }),
  }),
}));
jest.mock("@/core/auth/session-storage", () => ({
  getSessionCookie: async () => "session=synthetic",
  getSessionScope: async () => "scope-1",
}));
jest.mock("@/core/config/api", () => ({ getApiBaseUrl: () => "https://api.example.invalid/v1" }));

// Fila tal como la dejó en el teléfono la versión anterior: la columna de la clave sigue en la
// tabla local. Aunque tuviera un valor, ya no se envía.
const queued = {
  id: "mutation-1",
  entity: "activity",
  operation: "create",
  entity_id: "activity-1",
  base_version: null,
  method: "POST",
  path: "/activities",
  body_json: '{"id":"activity-1"}',
  idempotency_key: "d4000000-0000-4000-8000-000000000001",
  created_at: "2026-11-27T00:00:00.000Z",
  status: "pending",
  attempt_count: 0,
  next_attempt_at: null,
  error_code: null,
  error_title: null,
};

beforeEach(() => mockExecute.mockReset());

test("envía un cambio pendiente sin Idempotency-Key y lo quita de la cola", async () => {
  let pending = [queued];
  mockExecute.mockImplementation(async (sql: string) => {
    if (sql.startsWith("DELETE")) pending = [];
    return { rows: sql.startsWith("SELECT") ? pending : [] };
  });
  const fetchMock = jest.fn().mockResolvedValue({ status: 201 });
  global.fetch = fetchMock as unknown as typeof fetch;

  await expect(syncOutbox()).resolves.toEqual({ synced: 1, unresolved: 0 });
  expect(fetchMock.mock.calls).toEqual([
    [
      "https://api.example.invalid/v1/activities",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Cookie: "session=synthetic",
          "Content-Type": "application/json",
        },
        body: '{"id":"activity-1"}',
      },
    ],
  ]);
});

test("encola sin escribir la columna de la clave, que queda sin uso", async () => {
  mockExecute.mockResolvedValue({ rows: [{ count: 0 }] });
  await enqueueMutation(
    { id: "mutation-2", entity: "activity", operation: "create", entityId: "activity-2" },
    { method: "POST", path: "/activities", body: { id: "activity-2" } },
  );
  const [sql, values] = mockExecute.mock.calls.at(-1) as [string, unknown[]];
  expect(sql).toContain("INSERT OR IGNORE INTO mutation_outbox");
  expect(sql).not.toContain("idempotency_key");
  expect(sql.match(/\?/g)).toHaveLength(values.length);
});
