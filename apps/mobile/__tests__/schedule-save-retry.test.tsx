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
let mockCounter = 0;
jest.mock("uuid", () => ({
  v4: () => `00000000-0000-4000-8000-${String(++mockCounter).padStart(12, "0")}`,
}));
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
type Rule = { id: string; weekday: number; startMinute: number; endMinute: number };
const writes = () =>
  (requestJson as jest.Mock).mock.calls
    .filter(([, , options]: [string, unknown, Options | undefined]) => options?.method)
    .map(([path, , options]: [string, unknown, Options]) => ({ path, body: options.body }));
const createdIds = () =>
  writes()
    .filter((call) => call.path === "/availability-rules")
    .map((call) => (call.body as { id: string }).id);
let client: QueryClient;
// Lo que el servidor tiene guardado y si ahora mismo se puede leer.
let stored: Rule[];
let online: boolean;
let loseNextResponse: boolean;

async function showSchedule() {
  (requestJson as jest.Mock).mockImplementation(
    async (path: string, _schema, options?: Options) => {
      if (path === "/availability-rules" && !options?.method) {
        if (!online) throw new Error("Sin red");
        return { items: stored.map((rule) => ({ ...rule, version: 1, archivedAt: null })) };
      }
      if (path === "/availability-rules") {
        const body = options?.body as Rule;
        if (!stored.some((rule) => rule.id === body.id)) stored.push(body);
        if (loseNextResponse) {
          loseNextResponse = false;
          throw new Error("Se perdió la respuesta");
        }
        return {};
      }
      if (path === "/me/preferences") return preferences;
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

async function addMondayAndLoseResponse() {
  await fireEvent.press(screen.getAllByText("Agregar")[0] as never);
  await fireEvent.press(screen.getByText("Guardar"));
  await waitFor(() => expect(createdIds()).toHaveLength(1));
}

beforeEach(() => {
  jest.clearAllMocks();
  stored = [];
  online = true;
  loseNextResponse = true;
});
afterEach(() => client.clear());

test("sin poder recargar, guardar otra vez reutiliza el id y no duplica la franja", async () => {
  await showSchedule();
  online = false;
  await addMondayAndLoseResponse();
  await screen.findByText("Reintentar");

  await fireEvent.press(screen.getByText("Guardar"));

  await waitFor(() => expect(createdIds()).toHaveLength(2));
  expect(createdIds()[1]).toBe(createdIds()[0]);
  expect(stored).toHaveLength(1);
});

test("si la recarga vuelve antes de guardar, no se archiva la franja ya creada", async () => {
  await showSchedule();
  online = false;
  await addMondayAndLoseResponse();
  online = true;
  await fireEvent.press(await screen.findByText("Reintentar"));
  await waitFor(() => expect(screen.queryByText("Reintentar")).toBeNull());

  await fireEvent.press(screen.getByText("Guardar"));

  await waitFor(() => expect(screen.getByText("Horario guardado.")).toBeOnTheScreen());
  expect(writes().filter((call) => call.path.endsWith("/archive"))).toEqual([]);
  expect(stored).toHaveLength(1);
});

test("si se puede recargar, el formulario muestra lo guardado como antes", async () => {
  await showSchedule();
  await addMondayAndLoseResponse();
  await waitFor(() => expect(client.isMutating()).toBe(0));

  await fireEvent.press(screen.getByText("Guardar"));

  await waitFor(() => expect(screen.getByText("Horario guardado.")).toBeOnTheScreen());
  expect(createdIds()).toHaveLength(1);
  expect(stored).toHaveLength(1);
});
