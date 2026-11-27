import { createActivity } from "@/core/api/activities";
import { OfflineQueuedError } from "@/core/api/api-error";
import { createCalendarEvent } from "@/core/api/calendar-events";
import { createSubtask } from "@/core/api/subtasks";
import { applyAssistantAction } from "@/features/ai/assistant-actions";

jest.mock("@/core/api/activities", () => ({ createActivity: jest.fn() }));
jest.mock("@/core/api/calendar-events", () => ({ createCalendarEvent: jest.fn() }));
jest.mock("@/core/api/subtasks", () => ({ createSubtask: jest.fn() }));
let mockCounter = 0;
jest.mock("uuid", () => ({
  v4: () => `00000000-0000-4000-8000-${String(++mockCounter).padStart(12, "0")}`,
}));

type Action = Parameters<typeof applyAssistantAction>[0];
const actionId = "5f0c1c9e-2b7a-4d3e-9a51-0c4e7b2d9fff";
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sentIds = (mock: unknown, argument: number) =>
  (mock as jest.Mock).mock.calls.map((call) => (call[argument] as { id: string }).id);

beforeEach(() => jest.clearAllMocks());

test("reintentar la creación de una tarea propuesta usa el mismo id", async () => {
  const action = { type: "create_activity", activity: { title: "Informe" } } as unknown as Action;
  await applyAssistantAction(action, actionId);
  await applyAssistantAction(action, actionId);
  expect(sentIds(createActivity, 0)).toEqual([actionId, actionId]);
});

test("reintentar la creación de una hora ocupada propuesta usa el mismo id", async () => {
  const action = { type: "create_event", event: { title: "Clase" } } as unknown as Action;
  await applyAssistantAction(action, actionId);
  await applyAssistantAction(action, actionId);
  expect(sentIds(createCalendarEvent, 0)).toEqual([actionId, actionId]);
});

test("reintentar subtareas que fallaron a medias no cambia sus ids", async () => {
  const action = {
    type: "create_subtasks",
    activityId: "a1",
    subtasks: [{ title: "Uno" }, { title: "Dos" }, { title: "Tres" }],
  } as unknown as Action;
  (createSubtask as jest.Mock)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("falló la segunda"))
    .mockResolvedValue(undefined);

  await expect(applyAssistantAction(action, actionId)).rejects.toThrow("falló la segunda");
  await applyAssistantAction(action, actionId);

  const [first, second, ...retry] = sentIds(createSubtask, 1);
  expect(retry.slice(0, 2)).toEqual([first, second]);
  expect(new Set([actionId, ...retry]).size).toBe(4);
  for (const id of retry) expect(id).toMatch(uuidV4);
});

test("dos propuestas distintas no comparten ids de subtareas", async () => {
  const action = {
    type: "create_subtasks",
    activityId: "a1",
    subtasks: [{ title: "Uno" }, { title: "Dos" }],
  } as unknown as Action;
  await applyAssistantAction(action, actionId);
  await applyAssistantAction(action, "9a7e4b12-6c3d-4f81-8b20-5d1c0e9a4c17");
  expect(new Set(sentIds(createSubtask, 1)).size).toBe(4);
});

const threeSubtasks = {
  type: "create_subtasks",
  activityId: "a1",
  subtasks: [{ title: "Uno" }, { title: "Dos" }, { title: "Tres" }],
} as unknown as Action;
const sentTitles = () =>
  (createSubtask as jest.Mock).mock.calls.map((call) => (call[1] as { title: string }).title);

test("sin conexión, todas las subtareas propuestas quedan en la cola", async () => {
  (createSubtask as jest.Mock).mockRejectedValue(new OfflineQueuedError());
  await expect(applyAssistantAction(threeSubtasks, actionId)).rejects.toBeInstanceOf(
    OfflineQueuedError,
  );
  expect(sentTitles()).toEqual(["Uno", "Dos", "Tres"]);
});

test("si la conexión se corta a medias, las restantes también quedan en la cola", async () => {
  (createSubtask as jest.Mock)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new OfflineQueuedError());
  await expect(applyAssistantAction(threeSubtasks, actionId)).rejects.toBeInstanceOf(
    OfflineQueuedError,
  );
  expect(sentTitles()).toEqual(["Uno", "Dos", "Tres"]);
});

test("un error que no es de conexión sigue deteniendo las subtareas", async () => {
  (createSubtask as jest.Mock).mockRejectedValue(new Error("rechazada"));
  await expect(applyAssistantAction(threeSubtasks, actionId)).rejects.toThrow("rechazada");
  expect(sentTitles()).toEqual(["Uno"]);
});
