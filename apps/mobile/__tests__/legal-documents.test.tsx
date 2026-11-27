import { legalDocuments } from "@notesia/contracts";
import { useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { PaperProvider } from "react-native-paper";
import { PrivacyScreen } from "@/features/privacy/PrivacyScreen";

jest.mock("@tanstack/react-query", () => ({
  useQuery: jest.fn(),
  useMutation: () => ({ mutate: jest.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("@react-native-vector-icons/material-design-icons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/core/api/account", () => ({}));
jest.mock("@/core/api/privacy", () => ({}));
jest.mock("@/features/account/AccountCards", () => ({
  DeletionCard: () => null,
  ExportCard: () => null,
}));
jest.mock("@/shared/ScreenLayout", () => ({
  ScreenLayout: ({ children }: { children: unknown }) => children,
}));

const queries = (consents: object) =>
  (useQuery as jest.Mock).mockImplementation(({ queryKey }: { queryKey: string[] }) =>
    queryKey[0] === "consents" ? consents : { isPending: true, isError: false },
  );
const screenWithPaper = () =>
  render(
    <PaperProvider>
      <PrivacyScreen />
    </PaperProvider>,
  );

test("sin conexión muestra los textos incluidos en la app, sin pedirlos a la API", async () => {
  queries({ isPending: false, isError: true, error: new Error("sin red"), refetch: jest.fn() });
  await screenWithPaper();

  for (const name of ["Términos de uso", "Política de privacidad", "Consentimiento de IA"])
    expect(screen.getByText(name)).toBeOnTheScreen();
  // Sin saber qué aceptó, no afirma que algo está pendiente.
  expect(screen.queryByText(/pendiente|aceptada/)).toBeNull();
  await fireEvent.press(screen.getByText("Política de privacidad"));
  const privacy = legalDocuments.find((document) => document.type === "privacy");
  expect(screen.getByText(privacy?.content as string)).toBeOnTheScreen();
  const keys = (useQuery as jest.Mock).mock.calls.map(([options]) => options.queryKey[0]);
  expect([...new Set(keys)].sort()).toEqual(["account-deletion", "consents"]);
});

test("marca como aceptado solo el documento incluido que la cuenta aceptó", async () => {
  const decision = (type: string, accepted: string) => ({
    documentId: legalDocuments.find((document) => document.type === type)?.id,
    decision: accepted,
  });
  queries({
    isPending: false,
    isError: false,
    data: [
      decision("terms", "accepted"),
      decision("ai", "revoked"),
      // Quien aceptó la privacidad anterior (versión 1) todavía no aceptó la vigente.
      { documentId: "79d07638-e342-49d2-8f6f-7e7ae22cb984", decision: "accepted" },
    ],
  });
  await screenWithPaper();

  expect(screen.getAllByText("Versión 1 · aceptada")).toHaveLength(1);
  expect(screen.getAllByText("Versión 2 · pendiente")).toHaveLength(2);
});
