import { useMutation, useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { OfflineChangesScreen } from "@/features/offline/OfflineChangesScreen";

jest.mock("@tanstack/react-query", () => ({
  useMutation: jest.fn(),
  useQuery: jest.fn(),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => ({ isConnected: true }) }));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock("@/navigation/FloatingNavBar", () => ({ FloatingNavBar: () => null }));
jest.mock("@/core/offline/outbox", () => ({}));

const queued = {
  base_version: null,
  status: "failed",
  created_at: "2026-09-20T15:00:00.000Z",
  error_code: "HTTP_404",
  error_title: "No se pudo sincronizar el cambio.",
};

// El control de tiempo se retiró: un registro guardado por una versión anterior de la app se
// sigue viendo, para poder descartarlo, sin nombres técnicos.
test("un cambio pendiente de una función retirada se muestra como cambio y se puede descartar", async () => {
  (useMutation as jest.Mock).mockReturnValue({ mutate: jest.fn(), isPending: false });
  (useQuery as jest.Mock).mockReturnValue({
    data: [
      { ...queued, id: "1", entity: "time_entry", operation: "create" },
      { ...queued, id: "2", entity: "subtask", operation: "update" },
    ],
    isPending: false,
    isError: false,
  });

  await render(
    <PaperProvider>
      <OfflineChangesScreen />
    </PaperProvider>,
  );

  expect(screen.getByText("Cambio · crear")).toBeOnTheScreen();
  expect(screen.getByText("Subtarea · actualizar")).toBeOnTheScreen();
  expect(screen.getAllByText("Descartar cambio local")).toHaveLength(2);
});
