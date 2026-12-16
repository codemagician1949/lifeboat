import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { isQrPart, joinQrParts, qrParts } from "../src/qrparts.ts";

// The size of a real air-gapped guardian response (ML-DSA-65 key + signature, base64 JSON).
const response = randomBytes(7_200).toString("base64url");

describe("multi-part QR for air-gapped responses", () => {
  test("a ~9.6 KB response splits into parts that each fit one QR, and joins back in any order", () => {
    const parts = qrParts(response);
    expect(parts.length).toBe(Math.ceil(response.length / 1_000));
    for (const p of parts) {
      expect(isQrPart(p)).toBe(true);
      expect(p.length).toBeLessThan(1_100); // QR version 25 at level L holds ~1,800 alphanumeric/byte chars
    }
    const shuffled = [...parts].reverse();
    expect(joinQrParts(shuffled)).toBe(response);
  });

  test("a missing part is named", () => {
    const parts = qrParts(response);
    expect(() => joinQrParts(parts.slice(1))).toThrow(/missing part\(s\) 1 of/);
  });

  test("parts of two different responses never mix", () => {
    const a = qrParts(response);
    const b = qrParts(randomBytes(7_200).toString("base64url"));
    expect(() => joinQrParts([a[0]!, ...b.slice(1)])).toThrow(/different responses/);
  });

  test("a damaged part fails the checksum", () => {
    const parts = qrParts(response);
    parts[1] = parts[1]!.slice(0, -1) + (parts[1]!.endsWith("A") ? "B" : "A");
    expect(() => joinQrParts(parts)).toThrow(/checksum/);
  });

  test("duplicates are fine (scanning a code twice)", () => {
    const parts = qrParts(response);
    expect(joinQrParts([...parts, parts[0]!])).toBe(response);
  });
});
