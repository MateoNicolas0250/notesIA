import { afterEach, expect, test } from "bun:test";
import { createWorkerHealthServer } from "../../worker/src/health-server";
import { createWorkerHealthProbe } from "./worker-health";

const down = { lastSeenAt: null, seenRecently: false };
const servers: Array<{ stop(force?: boolean): unknown }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function fake(respond: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: respond });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/health`;
}

test("the probe asks the running worker and reports it down once it is gone", async () => {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const worker = createWorkerHealthServer({ hostname: "127.0.0.1", port: 0, now: () => now });
  const probe = createWorkerHealthProbe(`http://127.0.0.1:${worker.port}/health`);
  expect(await probe()).toEqual(down);
  worker.beat();
  expect(await probe()).toEqual({ lastSeenAt: now.toISOString(), seenRecently: true });
  now = new Date("2026-01-01T00:03:00.000Z");
  expect(await probe()).toEqual({
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    seenRecently: false,
  });
  worker.stop();
  expect(await probe()).toEqual(down);
});

test("a missing, slow or unexpected endpoint shows the worker as down without failing", async () => {
  expect(await createWorkerHealthProbe(null)()).toEqual(down);

  const slow = fake(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return Response.json({ status: "ok", lastCycleAt: "2026-01-01T00:00:00.000Z" });
  });
  const started = performance.now();
  expect(await createWorkerHealthProbe(slow, { timeoutMs: 50 })()).toEqual(down);
  expect(performance.now() - started).toBeLessThan(450);

  for (const response of [
    () => new Response("<html>ok</html>"),
    () => Response.json({ status: "ok" }),
    () => Response.json({ status: "ok", lastCycleAt: "ayer" }),
    () => new Response(null, { status: 500 }),
  ])
    expect(await createWorkerHealthProbe(fake(response))()).toEqual(down);

  // No sigue redirecciones: solo vale la dirección configurada.
  const target = fake(() =>
    Response.json({ status: "ok", lastCycleAt: "2026-01-01T00:00:00.000Z" }),
  );
  const redirect = fake(() => new Response(null, { status: 302, headers: { location: target } }));
  expect(await createWorkerHealthProbe(redirect)()).toEqual(down);
});
