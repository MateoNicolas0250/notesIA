import type { OperationalHealth } from "@notesia/observability";
import { z } from "zod";

type WorkerHealth = OperationalHealth["worker"];

const responseSchema = z.object({
  status: z.enum(["ok", "stale"]),
  lastCycleAt: z.iso.datetime().nullable(),
});

/**
 * Pregunta al worker en el momento. Sin dirección, sin respuesta a tiempo o con una respuesta
 * que no es la suya, se muestra caído: nunca hace fallar la salud del sistema ni sus alertas.
 */
export function createWorkerHealthProbe(url: string | null, { timeoutMs = 2000 } = {}) {
  return async (): Promise<WorkerHealth> => {
    const down = { lastSeenAt: null, seenRecently: false };
    if (!url) return down;
    try {
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = responseSchema.safeParse(await response.json());
      if (!body.success) return down;
      return {
        lastSeenAt: body.data.lastCycleAt,
        seenRecently: response.ok && body.data.status === "ok",
      };
    } catch {
      return down;
    }
  };
}
