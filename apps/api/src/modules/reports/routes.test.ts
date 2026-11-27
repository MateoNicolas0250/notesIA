import { expect, test } from "bun:test";
import type { ReportRepository } from "@notesia/db";
import { Hono } from "hono";
import { registerReportRoutes } from "./routes";

test("student responses never carry staff identifiers, e-mails or the report history", async () => {
  const staffId = "a0000000-0000-4000-8000-000000000002";
  const row = {
    id: "c0000000-0000-4000-8000-000000000001",
    userId: "a0000000-0000-4000-8000-000000000001",
    type: "bug",
    title: "Título",
    description: "Descripción",
    context: { platform: null, osVersion: null, appVersion: null },
    status: "resolved",
    assigneeId: staffId,
    assigneeEmail: "staff@example.test",
    history: [{ action: "replied", actorId: staffId, actorEmail: "staff@example.test" }],
    historial: [{ action: "replied", actorId: staffId }],
    reply: "Respuesta",
    repliedAt: new Date(),
    closedAt: null,
    version: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const app = new Hono();
  registerReportRoutes(app, {
    getSession: async () => ({ user: { id: row.userId } }),
    reports: {
      listMine: async () => [row],
      create: async () => row,
    } as unknown as ReportRepository,
  });
  const listed = await app.request("/v1/reports");
  const created = await app.request("/v1/reports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: row.id,
      type: row.type,
      title: row.title,
      description: row.description,
      context: row.context,
    }),
  });
  expect([listed.status, created.status]).toEqual([200, 201]);
  for (const response of [listed, created])
    expect(await response.text()).not.toMatch(new RegExp(`${staffId}|staff@|history|historial`));
});
