import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { requestJson } from "@/core/api/client";
import { AvailabilityScreen } from "@/features/availability/AvailabilityScreen";

jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => ({ isConnected: true }) }));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));
jest.mock("uuid", () => ({ v4: () => "11111111-1111-4111-8111-111111111111" }));
jest.mock("@/core/api/client", () => ({ requestJson: jest.fn() }));

const preferences = {
  minSessionMinutes: 25,
  maxSessionMinutes: 90,
  maxDailyMinutes: 240,
  notificationsEnabled: true,
  quietStartMinute: 1320,
  quietEndMinute: 420,
  version: 3,
};

type Options = { method?: string; body?: unknown };
const calls = () =>
  (requestJson as jest.Mock).mock.calls.map(
    ([path, , options]: [string, unknown, Options | undefined]) => ({
      method: options?.method ?? "GET",
      path: path.split("?")[0],
      body: options?.body,
    }),
  );
let client: QueryClient;

async function showSchedule() {
  (requestJson as jest.Mock).mockImplementation(
    async (path: string, _schema, options?: Options) => {
      if (path === "/availability-rules" && !options?.method) return { items: [] };
      if (path === "/me/preferences") return { ...preferences, ...(options?.body as object) };
      if (path === "/me") return { timeZone: "America/Guayaquil" };
      if (path.startsWith("/calendar-events")) return { items: [], nextCursor: null };
      return {};
    },
  );
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  await render(
    <QueryClientProvider client={client}>
      <PaperProvider>
        <AvailabilityScreen />
      </PaperProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("Franjas posibles para estudiar");
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => client.clear());

test("Horario ya no ofrece cambiar un día suelto", async () => {
  await showSchedule();
  expect(screen.queryByText("Un día diferente (opcional)")).toBeNull();
});

test("guardar el horario crea las franjas y el máximo diario igual que antes", async () => {
  await showSchedule();
  await fireEvent.press(screen.getAllByText("Agregar")[0] as never);
  await fireEvent.press(screen.getByText("3 h"));
  await fireEvent.press(screen.getByText("Guardar"));
  await waitFor(() => expect(screen.getByText("Horario guardado.")).toBeOnTheScreen());
  expect(calls().filter((call) => call.method !== "GET")).toEqual([
    {
      method: "POST",
      path: "/availability-rules",
      body: {
        id: "11111111-1111-4111-8111-111111111111",
        weekday: 1,
        startMinute: 900,
        endMinute: 1020,
      },
    },
    {
      method: "PATCH",
      path: "/me/preferences",
      body: { ...preferences, maxDailyMinutes: 180 },
    },
  ]);
});
