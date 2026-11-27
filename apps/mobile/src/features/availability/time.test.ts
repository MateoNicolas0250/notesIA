import { describe, expect, test } from "bun:test";
import { clockToMinute, minuteToClock } from "./time";

describe("availability time input", () => {
  test("converts local clock values in both directions", () => {
    expect(clockToMinute("08:30")).toBe(510);
    expect(minuteToClock(1530)).toBe("01:30");
  });

  test("rejects invalid clock values", () => {
    expect(() => clockToMinute("25:00")).toThrow("no es válida");
  });
});
