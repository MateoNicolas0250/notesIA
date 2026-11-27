/** Sin un ciclo del worker en este tiempo, no está sano. */
const STALE_AFTER_MS = 2 * 60_000;

type Options = { hostname: string; port: number; now?: () => Date };

/**
 * Salud del worker para el panel y las alertas. Solo responde `GET /health` con el estado y la
 * hora del último ciclo que encontró la base disponible: nada de datos, versiones ni errores.
 * Un proceso vivo con el bucle detenido o sin base deja de estar sano a los dos minutos.
 */
export function createWorkerHealthServer({ hostname, port, now = () => new Date() }: Options) {
  let lastCycleAt: Date | null = null;
  const server = Bun.serve({
    hostname,
    port,
    fetch(request) {
      if (request.method !== "GET" || new URL(request.url).pathname !== "/health")
        return new Response(null, { status: 404 });
      const alive =
        lastCycleAt !== null && now().getTime() - lastCycleAt.getTime() <= STALE_AFTER_MS;
      return Response.json(
        { status: alive ? "ok" : "stale", lastCycleAt: lastCycleAt?.toISOString() ?? null },
        { status: alive ? 200 : 503, headers: { "Cache-Control": "no-store" } },
      );
    },
  });
  return {
    port: server.port as number,
    /** Lo llama el bucle en cada vuelta, después de comprobar la base. */
    beat() {
      lastCycleAt = now();
    },
    stop() {
      server.stop(true);
    },
  };
}

export type WorkerHealthServer = ReturnType<typeof createWorkerHealthServer>;
