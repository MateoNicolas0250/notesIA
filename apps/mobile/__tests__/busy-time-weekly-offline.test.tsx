import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { OfflineQueuedError } from "@/core/api/api-error";
import { createCalendarEvent } from "@/core/api/calendar-events";
import { EventFormScreen } from "@/features/calendar/EventFormScreen";

const mockGoBack = jest.fn();
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-native-community/netinfo", () => ({
  useNetInfo: () => ({ isConnected: false }),
}));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: mockGoBack, navigate: jest.fn() }),
}));
let mockCounter = 0;
jest.mock("uuid", () => ({
  v4: () => `00000000-0000-4000-8000-${String(++mockCounter).padStart(12, "0")}`,
}));
jest.mock("@/core/api/profile", () => ({
  getProfile: jest.fn(async () => ({ timeZone: "America/Guayaquil" })),
}));
jest.mock("@/core/api/calendar-events", () => ({
  createCalendarEvent: jest.fn(),
  getCalendarEvent: jest.fn(),
  updateCalendarEvent: jest.fn(),
}));
// El selector de fecha del sistema no existe en las pruebas.
jest.mock("@/shared/fields", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("@/shared/fields"),
    DateField: ({ onChange }: { onChange(value: string): void }) => (
      <Text onPress={() => onChange("2026-12-28")}>Elegir hasta</Text>
    ),
  };
});

let client: QueryClient;
const sent = () =>
  (createCalendarEvent as jest.Mock).mock.calls.map(
    ([event]: [{ id: string; startsAt: string }]) => event,
  );

async function saveFourWeeks() {
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  await render(
    <QueryClientProvider client={client}>
      <PaperProvider>
        <EventFormScreen date="2026-12-07" />
      </PaperProvider>
    </QueryClientProvider>,
  );
  await fireEvent.changeText(await screen.findByLabelText("Nombre de la hora ocupada"), "Clase");
  await fireEvent.press(screen.getByText("Cada semana"));
  await fireEvent.press(screen.getByText("Elegir hasta"));
  await fireEvent.press(screen.getByText("Guardar hora ocupada"));
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => client.clear());

test("sin conexión, todas las semanas quedan en la cola", async () => {
  (createCalendarEvent as jest.Mock).mockRejectedValue(new OfflineQueuedError());
  await saveFourWeeks();
  await waitFor(() => expect(mockGoBack).toHaveBeenCalledTimes(1));
  expect(sent().map((event) => event.startsAt.slice(0, 10))).toEqual([
    "2026-12-07",
    "2026-12-14",
    "2026-12-21",
    "2026-12-28",
  ]);
  expect(new Set(sent().map((event) => event.id)).size).toBe(4);
});

test("con conexión guarda las cuatro semanas y vuelve, como antes", async () => {
  (createCalendarEvent as jest.Mock).mockImplementation(async (event) => event);
  await saveFourWeeks();
  await waitFor(() => expect(mockGoBack).toHaveBeenCalledTimes(1));
  expect(sent()).toHaveLength(4);
});

test("un error que no es de conexión sigue deteniendo y no cierra el formulario", async () => {
  (createCalendarEvent as jest.Mock).mockRejectedValue(new Error("rechazada"));
  await saveFourWeeks();
  await waitFor(() => expect(screen.getByRole("alert")).toBeOnTheScreen());
  expect(sent()).toHaveLength(1);
  expect(mockGoBack).not.toHaveBeenCalled();
});
