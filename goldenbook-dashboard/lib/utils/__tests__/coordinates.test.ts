import { describe, it, expect } from "vitest";
import { farFromCity, formatCoordinates, parseCoordinates } from "../coordinates";

describe("coordinates", () => {
  it("reads what Google Maps copies", () => {
    expect(parseCoordinates("41.181067, -8.654710")).toEqual({ latitude: 41.181067, longitude: -8.65471 });
    expect(parseCoordinates(" (32.6494 -16.9756) ")).toEqual({ latitude: 32.6494, longitude: -16.9756 });
    expect(parseCoordinates("")).toBeNull();
  });
  it("rejects text, a missing minus and places outside Portugal", () => {
    for (const s of ["abc", "41.18", "38.705978, 9.399260", "59.180954, -8.654094", "-36.38, 145.40"]) {
      expect(parseCoordinates(s)).toBeUndefined();
    }
  });
  it("notices a pin far from its city", () => {
    expect(farFromCity("37.239071, -7.572847", "porto")).toBeGreaterThan(400);
    expect(farFromCity("38.5430, -7.8880", "lisboa")).toBeNull();
  });
  it("round-trips", () => {
    expect(formatCoordinates(41.18, -8.65)).toBe("41.18, -8.65");
    expect(formatCoordinates(null, null)).toBe("");
  });
});
