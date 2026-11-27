import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { HomeScreen } from "@/features/home/HomeScreen";

jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
  useInfiniteQuery: jest.fn(),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => ({ isConnected: true }) }));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock("@/navigation/FloatingNavBar", () => ({ FloatingNavBar: () => null }));
jest.mock("@/navigation/useExitOnDoubleBack", () => ({ useExitOnDoubleBack: () => {} }));
jest.mock("@/features/home/HomeHeader", () => ({ HomeHeader: () => null }));
jest.mock("@/features/offline/OfflineBanner", () => ({ OfflineBanner: () => null }));
jest.mock("@/core/api/activities", () => ({}));
jest.mock("@/core/api/profile", () => ({}));
jest.mock("uuid", () => ({ v4: () => "11111111-1111-4111-8111-111111111111" }));

test("el inicio muestra progreso, entregas y tareas, y nada de rachas", async () => {
  (useQuery as jest.Mock).mockImplementation(({ queryKey }: { queryKey: string[] }) => ({
    data:
      queryKey[0] === "profile" ? { displayName: "Ana Sintética", timeZone: "Etc/UTC" } : undefined,
    isPending: queryKey[0] !== "profile",
    isError: false,
  }));
  (useInfiniteQuery as jest.Mock).mockReturnValue({
    data: { pages: [{ items: [], nextCursor: null }] },
    isPending: false,
    isError: false,
    isSuccess: true,
  });

  await render(
    <PaperProvider>
      <HomeScreen />
    </PaperProvider>,
  );

  expect(screen.getByText("Tu progreso")).toBeOnTheScreen();
  expect(screen.getByText("Próximas entregas")).toBeOnTheScreen();
  expect(screen.getByText("Tareas de hoy")).toBeOnTheScreen();
  expect(screen.queryByText(/racha/i)).toBeNull();
  expect(screen.queryByLabelText(/racha/i)).toBeNull();
  // Tampoco pide datos de racha al servidor.
  const keys = (useQuery as jest.Mock).mock.calls.map(([options]) => options.queryKey[0]);
  expect([...new Set(keys)].sort()).toEqual(["activity-summary", "profile"]);
});
