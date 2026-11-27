import { afterEach, expect, test } from "bun:test";
import { createWorkerHealthServer, type WorkerHealthServer } from "./health-server";

let server: WorkerHealthServer | undefined;
afterEach(() => server?.stop());

test("the health endpoint only reports whether the loop keeps turning", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  server = createWorkerHealthServer({ hostname: "127.0.0.1", port: 0, now: () => now });
  const origin = `http://127.0.0.1:${server.port}`;
  const read = async () => {
    const response = await fetch(`${origin}/health`);
    return { status: response.status, body: await response.json() };
  };

  // Sin ningún ciclo completo con la base disponible, no está sano.
  expect(await read()).toEqual({ status: 503, body: { status: "stale", lastCycleAt: null } });
  server.beat();
  const alive = { status: "ok", lastCycleAt: "2026-01-01T00:00:00.000Z" };
  expect(await read()).toEqual({ status: 200, body: alive });
  now = new Date("2026-01-01T00:02:00.000Z");
  expect(await read()).toEqual({ status: 200, body: alive });
  now = new Date("2026-01-01T00:02:00.001Z");
  expect(await read()).toEqual({ status: 503, body: { ...alive, status: "stale" } });

  expect((await fetch(`${origin}/`)).status).toBe(404);
  expect((await fetch(`${origin}/health`, { method: "POST" })).status).toBe(404);
});
