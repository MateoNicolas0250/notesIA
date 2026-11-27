import type { Activity } from "@notesia/contracts";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { TaskMenu } from "@/features/activities/ActivityActions";

jest.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: jest.fn() }) }));
jest.mock("@react-native-community/netinfo", () => ({ useNetInfo: () => ({ isConnected: true }) }));
jest.mock("@/core/api/activities", () => ({}));
jest.mock("uuid", () => ({ v4: () => "11111111-1111-4111-8111-111111111111" }));

test("el menú de la tarea ofrece editar y eliminar, sin historial", async () => {
  await render(
    <PaperProvider>
      <TaskMenu
        activity={{ id: "a", title: "Proyecto", archivedAt: null } as Activity}
        visible
        onDismiss={() => {}}
        onEdit={() => {}}
      />
    </PaperProvider>,
  );

  expect(screen.getByText("Editar")).toBeOnTheScreen();
  expect(screen.getByText("Eliminar")).toBeOnTheScreen();
  expect(screen.queryByText(/historial/i, { includeHiddenElements: true })).toBeNull();
});

test("al eliminar una tarea se avisa que lo completado sigue en el progreso", async () => {
  await render(
    <PaperProvider>
      <TaskMenu
        activity={{ id: "a", title: "Proyecto", archivedAt: null } as Activity}
        visible
        onDismiss={() => {}}
        onEdit={() => {}}
      />
    </PaperProvider>,
  );

  await fireEvent.press(screen.getByText("Eliminar"));

  // El menú sigue montado en la prueba, así que el diálogo cuenta como "oculto" para las consultas.
  expect(
    screen.getByText(
      "La tarea y sus subtareas se eliminan y deja de aparecer en tu plan. Si ya la habías completado, sigue contando en tu progreso. Esto no se puede deshacer.",
      { includeHiddenElements: true },
    ),
  ).toBeOnTheScreen();
});
