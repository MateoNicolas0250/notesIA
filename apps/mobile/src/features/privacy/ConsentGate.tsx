import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { AppState, StyleSheet, useWindowDimensions, View } from "react-native";
import { Portal, Text, useTheme } from "react-native-paper";
import { acceptConsent, listConsents } from "@/core/api/privacy";
import { signOut } from "@/core/auth/auth-client";
import { clearPrivateCache } from "@/core/auth/query-cache";
import { HeroBackdrop, HeroStatusBar, heroColors } from "@/features/auth/AuthHero";
import { userMessage } from "@/shared/errors";
import { Button, Dialog } from "@/shared/paper";
import { useHideSplash } from "@/shared/splash";
import { LegalConsentCheckbox, requiredDocuments } from "./LegalConsent";

/**
 * RF-37: los términos y la política de privacidad se aceptan al registrarse.
 * Si una versión nueva de la app trae otro texto, se bloquea con este diálogo
 * hasta aceptarlo; la API responde CONSENT_REQUIRED mientras tanto.
 */
export function ConsentGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { height } = useWindowDimensions();
  const consents = useQuery({ queryKey: ["consents"], queryFn: listConsents, retry: false });
  const accept = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await acceptConsent(id);
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["consents"] }),
  });

  const accepted = new Set(
    consents.data?.filter((item) => item.decision === "accepted").map((item) => item.documentId) ??
      [],
  );
  const pending = requiredDocuments.filter((document) => !accepted.has(document.id));

  // Al volver a la app se comprueba de nuevo qué está aceptado.
  const { refetch: refetchConsents } = consents;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void refetchConsents();
    });
    return () => subscription.remove();
  }, [refetchConsents]);

  // La app abre sin esperar esta comprobación: la API ya bloquea por su cuenta
  // (CONSENT_REQUIRED) y, si falla o no hay conexión, se reintenta al volver.
  if (!consents.isSuccess) return <>{children}</>;
  if (pending.length === 0) return <>{children}</>;

  // La app queda detrás, sin montar, hasta aceptar: la API también la bloquea.
  return (
    <View style={styles.blocked}>
      <HeroStatusBar />
      <HeroBackdrop height={height} />
      <ConsentDialog
        documents={pending}
        accepting={accept.isPending}
        error={accept.isError ? userMessage(accept.error) : undefined}
        onAccept={() => accept.mutate(pending.map((document) => document.id))}
      />
    </View>
  );
}

/** Diálogo obligatorio: no se cierra tocando fuera ni con atrás. */
function ConsentDialog({
  documents,
  accepting,
  error,
  onAccept,
}: {
  documents: typeof requiredDocuments;
  accepting: boolean;
  error?: string;
  onAccept(): void;
}) {
  useHideSplash();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const logout = useMutation({
    mutationFn: signOut,
    onSuccess: async () => {
      await clearPrivateCache(queryClient);
      queryClient.setQueryData(["session"], null);
    },
  });
  return (
    <Portal>
      <Dialog visible dismissable={false} dismissableBackButton={false}>
        <Dialog.Title>Actualizamos nuestros documentos</Dialog.Title>
        <Dialog.Content style={styles.content}>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
            Para seguir usando NotesIA, acepta la versión vigente.
          </Text>
          <LegalConsentCheckbox
            documents={documents}
            checked={agreed}
            onToggle={() => setAgreed((value) => !value)}
            error={error}
          />
        </Dialog.Content>
        <Dialog.Actions>
          <Button icon="logout" onPress={() => logout.mutate()} disabled={logout.isPending}>
            Cerrar sesión
          </Button>
          <Button
            mode="contained"
            icon="check"
            disabled={!agreed || accepting}
            loading={accepting}
            onPress={onAccept}
          >
            Aceptar
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

const styles = StyleSheet.create({
  blocked: { flex: 1, backgroundColor: heroColors.background },
  content: { gap: 12 },
});
