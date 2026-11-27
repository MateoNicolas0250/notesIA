import { type LegalDocument, legalDocuments } from "@notesia/contracts";
import { useState } from "react";
import { DataTable } from "@/components/data-table";
import { Page, PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TableCell, TableRow } from "@/components/ui/table";

/** Los tres documentos, en el orden en que se listan. La app pide aceptar los tres. */
const documentTypes: { type: LegalDocument["type"]; name: string }[] = [
  { type: "terms", name: "Términos de uso" },
  { type: "privacy", name: "Política de privacidad" },
  { type: "ai", name: "Consentimiento de IA" },
];
const LANGUAGE = "es";

const formatDate = (value: string) => new Date(value).toLocaleString();

function DocumentDialog({
  name,
  document,
  open,
  setOpen,
}: {
  name: string;
  document: LegalDocument;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {name} · versión {document.version}
          </DialogTitle>
          <DialogDescription>Publicada el {formatDate(document.publishedAt)}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="max-h-[60vh] rounded-md border bg-muted/40">
          <pre className="whitespace-pre-wrap p-4 font-sans text-sm">{document.content}</pre>
        </ScrollArea>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cerrar</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocumentRow({ name, document }: { name: string; document: LegalDocument }) {
  const [open, setOpen] = useState(false);
  return (
    <TableRow>
      <TableCell className="font-medium">{name}</TableCell>
      <TableCell className="tabular-nums">v{document.version}</TableCell>
      <TableCell>
        <StatusBadge tone="success">vigente</StatusBadge>
      </TableCell>
      <TableCell className="text-muted-foreground">{formatDate(document.publishedAt)}</TableCell>
      <TableCell className="w-12 text-right">
        <RowActions actions={[{ label: "Ver texto", select: () => setOpen(true) }]}>
          <DocumentDialog name={name} document={document} open={open} setOpen={setOpen} />
        </RowActions>
      </TableCell>
    </TableRow>
  );
}

/** Solo lectura: los textos van en el código que comparten la app, la API y el panel. */
export function PrivacyPage() {
  return (
    <Page>
      <PageHeader
        title="Privacidad y términos"
        description="Los textos vienen incluidos en la app y no se editan desde el panel"
      />
      <DataTable columns={["Documento", "Versión", "Estado", "Publicada", "Acciones"]}>
        {documentTypes.map(({ type, name }) => {
          const document = legalDocuments.find(
            (item) => item.type === type && item.language === LANGUAGE,
          );
          return document ? <DocumentRow key={type} name={name} document={document} /> : null;
        })}
      </DataTable>
    </Page>
  );
}
