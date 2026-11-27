import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { requestJson } from "@/core/api/client";
import { ActivityFormScreen } from "@/features/activities/ActivityFormScreen";

const mockGoBack = jest.fn();
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => ({ isConnected: true }) }));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: mockGoBack }),
}));
jest.mock("uuid", () => ({ v4: () => "11111111-1111-4111-8111-111111111111" }));
jest.mock("@/core/api/client", () => ({ requestJson: jest.fn() }));

type Options = { method?: string; body?: unknown };
const writes = () =>
  (requestJson as jest.Mock).mock.calls
    .map(([path, , options]: [string, unknown, Options | undefined]) => ({
      method: options?.method ?? "GET",
      path,
      body: options?.body,
    }))
    .filter((call) => call.method !== "GET");
let client: QueryClient;

async function showNewTask() {
  (requestJson as jest.Mock).mockImplementation(async (path: string) =>
    path === "/me"
      ? { timeZone: "America/Guayaquil" }
      : { id: "11111111-1111-4111-8111-111111111111" },
  );
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  await render(
    <QueryClientProvider client={client}>
      <PaperProvider>
        <ActivityFormScreen date="2026-10-05" />
      </PaperProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("Guardar tarea");
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => client.clear());

test("la tarea nueva ya no ofrece repetirse", async () => {
  await showNewTask();
  expect(screen.queryByText("Repetir")).toBeNull();
});

test("guardar una tarea nueva crea una sola tarea y sus subtareas igual que antes", async () => {
  await showNewTask();
  await fireEvent.changeText(screen.getByLabelText("Título de la tarea"), "Informe de laboratorio");
  await fireEvent.changeText(screen.getByLabelText("Nueva subtarea"), "Leer el capítulo 3");
  await fireEvent(screen.getByLabelText("Nueva subtarea"), "submitEditing");
  await fireEvent.press(screen.getByText("Guardar tarea"));
  await waitFor(() => expect(mockGoBack).toHaveBeenCalled());
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/activities",
      body: {
        id: "11111111-1111-4111-8111-111111111111",
        kind: "academic_task",
        title: "Informe de laboratorio",
        description: null,
        priority: "medium",
        startAfterAt: null,
        // 23:59 del día elegido en America/Guayaquil.
        deadlineAt: "2026-10-06T04:59:00.000Z",
        estimatedMinutes: null,
      },
    },
    {
      method: "POST",
      path: "/activities/11111111-1111-4111-8111-111111111111/subtasks",
      body: {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Leer el capítulo 3",
        estimatedMinutes: null,
      },
    },
  ]);
});
