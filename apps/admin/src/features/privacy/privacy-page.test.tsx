import { legalDocuments } from "@notesia/contracts";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { PrivacyPage } from "./privacy-page";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("privacidad es de solo lectura y muestra los textos incluidos sin pedirlos a la API", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<PrivacyPage />);

  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual([
    "Términos de uso",
    "Política de privacidad",
    "Consentimiento de IA",
  ]);
  for (const [index, version] of ["v1", "v2", "v2"].entries())
    expect(within(rows[index] as HTMLElement).getByText(version)).toBeInTheDocument();

  const first = rows[0] as HTMLElement;
  await user.click(within(first).getByRole("button", { name: "Abrir acciones" }));
  expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
    "Ver texto",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Ver texto" }));
  const dialog = await screen.findByRole("dialog");
  const terms = legalDocuments.find((document) => document.type === "terms");
  expect(dialog.querySelector("pre")?.textContent).toBe(terms?.content);
  expect(screen.queryByRole("button", { name: /publicar|editar|redactar/i })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
