import type { availabilityRuleSchema, preferencesSchema } from "@notesia/contracts";
import { useNetInfo } from "@react-native-community/netinfo";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Divider, Text, useTheme } from "react-native-paper";
import type { z } from "zod";
import {
  createAvailabilityRule,
  listAvailabilityRules,
  setAvailabilityRuleArchived,
  updateAvailabilityRule,
} from "@/core/api/availability";
import { getPreferences, updatePreferences } from "@/core/api/preferences";
import { layout } from "@/core/theme/layout";
import { BusyTimeList } from "@/features/calendar/BusyTimeList";
import type { RootStackParamList } from "@/navigation/types";
import { studyHoursInfo } from "@/shared/concepts";
import { userMessage } from "@/shared/errors";
import { FormSection } from "@/shared/fields";
import { Button } from "@/shared/paper";
import { ScreenLayout } from "@/shared/ScreenLayout";
import { Tabs } from "@/shared/Tabs";
import { minuteToClock } from "./time";
import {
  closestDaily,
  dailyChoices,
  type HourSlot,
  toMinutes,
  WeeklyHoursEditor,
  weekdays,
} from "./WeeklyHours";

type Rule = z.infer<typeof availabilityRuleSchema>;
type Preferences = z.infer<typeof preferencesSchema>;
/** Un tramo del borrador; `rule` es el horario guardado del que viene, si existe. */
type Slot = HourSlot & { rule?: Rule };

export function AvailabilityScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const theme = useTheme();
  const rules = useQuery({
    queryKey: ["availability-rules"],
    queryFn: listAvailabilityRules,
    retry: false,
  });
  const preferences = useQuery({
    queryKey: ["preferences"],
    queryFn: getPreferences,
    retry: false,
  });
  const failed = rules.isError ? rules : preferences.isError ? preferences : null;
  // Tras guardar se recarga el formulario con lo guardado; el resultado se muestra aquí.
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<{ error?: unknown } | null>(null);
  return (
    <ScreenLayout
      keyboardShouldPersistTaps="handled"
      header={{ title: "Horario", info: studyHoursInfo }}
    >
      {(rules.isPending || preferences.isPending) && !failed && (
        <ActivityIndicator accessibilityLabel="Cargando horario" />
      )}
      {failed && (
        <View style={styles.group}>
          <Text accessibilityRole="alert">{userMessage(failed.error)}</Text>
          <Button onPress={() => void failed.refetch()}>Reintentar</Button>
        </View>
      )}
      {rules.data && preferences.data && (
        <ScheduleForm
          key={generation}
          rules={rules.data.items.filter((rule) => !rule.archivedAt)}
          preferences={preferences.data}
          onSaving={() => setResult(null)}
          onSaved={(error, reloaded) => {
            setResult({ error });
            if (reloaded) setGeneration((value) => value + 1);
          }}
        />
      )}
      {result &&
        (result.error ? (
          <Text accessibilityRole="alert" style={{ color: theme.colors.error }}>
            {userMessage(result.error)}
          </Text>
        ) : (
          <Text accessibilityRole="alert">Horario guardado.</Text>
        ))}
      <Divider />
      <View style={styles.group}>
        <Text variant="titleMedium">Horas ocupadas</Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Clases, trabajo u otros momentos que no quieres usar para estudiar. También puedes
          repetirlos cada semana. Aquí verás los próximos 30 días; en Agenda puedes abrir otras
          fechas.
        </Text>
        <Button mode="outlined" icon="plus" onPress={() => navigation.navigate("EventForm", {})}>
          Agregar hora ocupada
        </Button>
        <BusyTimeList />
      </View>
    </ScreenLayout>
  );
}

/** Todo el horario se edita como borrador y se guarda con un solo botón al final. */
function ScheduleForm({
  rules,
  preferences,
  onSaving,
  onSaved,
}: {
  rules: Rule[];
  preferences: Preferences;
  onSaving(): void;
  onSaved(error: unknown, reloaded: boolean): void;
}) {
  const theme = useTheme();
  const queryClient = useQueryClient();
  const offline = useNetInfo().isConnected === false;
  const [days, setDays] = useState<Slot[][]>(() =>
    weekdays.map((_, index) =>
      rules
        .filter((rule) => rule.weekday === index + 1)
        .sort((a, b) => a.startMinute - b.startMinute)
        .map((rule) => ({
          key: rule.id,
          rule,
          start: minuteToClock(rule.startMinute),
          end: minuteToClock(rule.endMinute),
        })),
    ),
  );
  const [daily, setDaily] = useState<string>(closestDaily(preferences.maxDailyMinutes));
  const updateDay = (weekday: number, change: (slots: Slot[]) => Slot[]) =>
    setDays((current) =>
      current.map((slots, index) => (index === weekday ? change(slots) : slots)),
    );

  const save = useMutation({
    mutationFn: async () => {
      onSaving();
      const kept = new Set<string>();
      for (const [index, slots] of days.entries()) {
        for (const slot of slots) {
          const { startMinute, endMinute } = toMinutes(slot.start, slot.end);
          if (!slot.rule) {
            // El id es el de la franja del formulario: reintentar no la crea otra vez. Se marca
            // como conservada para no archivarla si ya aparece entre las guardadas.
            kept.add(slot.key);
            await createAvailabilityRule({
              id: slot.key,
              weekday: index + 1,
              startMinute,
              endMinute,
            });
            continue;
          }
          kept.add(slot.rule.id);
          if (slot.rule.startMinute !== startMinute || slot.rule.endMinute !== endMinute)
            await updateAvailabilityRule(slot.rule.id, {
              weekday: index + 1,
              startMinute,
              endMinute,
              version: slot.rule.version,
            });
        }
      }
      for (const rule of rules)
        if (!kept.has(rule.id)) await setAvailabilityRuleArchived(rule.id, rule.version, true);

      const minutes = Number(daily);
      if (minutes !== preferences.maxDailyMinutes) {
        const updated = await updatePreferences({
          minSessionMinutes: Math.min(preferences.minSessionMinutes, minutes),
          maxSessionMinutes: preferences.maxSessionMinutes,
          maxDailyMinutes: minutes,
          notificationsEnabled: preferences.notificationsEnabled,
          quietStartMinute: preferences.quietStartMinute,
          quietEndMinute: preferences.quietEndMinute,
          version: preferences.version,
        });
        queryClient.setQueryData(["preferences"], updated);
      }
    },
    // Aunque falle a mitad, se recarga lo guardado. Si no se puede, el formulario se conserva
    // con los mismos ids para reintentar.
    onSettled: async (_data, error) => {
      let reloaded = true;
      await queryClient
        .invalidateQueries({ queryKey: ["availability-rules"] }, { throwOnError: true })
        .catch(() => {
          reloaded = false;
        });
      onSaved(error ?? undefined, reloaded);
    },
  });

  return (
    <View style={styles.form}>
      <FormSection
        title="Franjas posibles para estudiar"
        hint="La app restará las horas ocupadas de estas franjas."
      >
        <WeeklyHoursEditor days={days} onChangeDay={updateDay} />
      </FormSection>

      <FormSection title="Máximo de estudio al día">
        <Tabs value={daily} onValueChange={setDaily} buttons={[...dailyChoices]} />
      </FormSection>

      {offline && (
        <Text style={{ color: theme.colors.error }}>Sin conexión. Conéctate para guardar.</Text>
      )}
      <Button
        mode="contained"
        loading={save.isPending}
        disabled={offline || save.isPending}
        onPress={() => save.mutate()}
      >
        Guardar
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: layout.sectionGap },
  group: { gap: layout.itemGap },
});
