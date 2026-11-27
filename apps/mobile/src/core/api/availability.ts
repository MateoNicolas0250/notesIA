import {
  type AvailabilityRuleCreate,
  type AvailabilityRuleUpdate,
  availabilityCapacitySchema,
  availabilityRuleCreateSchema,
  availabilityRuleListSchema,
  availabilityRuleSchema,
  availabilityRuleUpdateSchema,
  versionSchema,
} from "@notesia/contracts";
import { requestJson } from "./client";

export function listAvailabilityRules() {
  return requestJson("/availability-rules", availabilityRuleListSchema);
}

export function createAvailabilityRule(input: AvailabilityRuleCreate) {
  return requestJson("/availability-rules", availabilityRuleSchema, {
    method: "POST",
    body: availabilityRuleCreateSchema.parse(input),
  });
}

export function updateAvailabilityRule(id: string, input: AvailabilityRuleUpdate) {
  return requestJson(`/availability-rules/${encodeURIComponent(id)}`, availabilityRuleSchema, {
    method: "PATCH",
    body: availabilityRuleUpdateSchema.parse(input),
  });
}

export function setAvailabilityRuleArchived(id: string, version: number, archived: boolean) {
  return requestJson(
    `/availability-rules/${encodeURIComponent(id)}/${archived ? "archive" : "restore"}`,
    availabilityRuleSchema,
    { method: "POST", body: versionSchema.parse({ version }) },
  );
}

export function getAvailabilityCapacity(from: string, through: string) {
  return requestJson(
    `/availability/capacity?${new URLSearchParams({ from, through }).toString()}`,
    availabilityCapacitySchema,
  );
}
