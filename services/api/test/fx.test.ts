import { describe, expect, test } from "bun:test";
import { Fx, FX_SOURCES, median, saneRate } from "../src/fx.ts";

const ER = FX_SOURCES[0]!.url;
const FA = FX_SOURCES[1]!.url;
const body = (er: unknown, fa: unknown) => async (u: string) => {
  const v = u === ER ? er : u === FA ? fa : null;
  if (v instanceof Error) throw v;
  return { ok: v != null, json: async () => v };
};
const er = (r: unknown) => ({ result: "success", rates: { NGN: r }, time_last_update_utc: "Wed, 16 Dec 2026 00:02:31 +0000" });
const fa = (r: unknown) => ({ date: "2026-12-16", usd: { ngn: r } });

describe("fx", () => {
  test("median and sanity band", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1380, 1390])).toBe(1385);
    expect(saneRate(1385)).toBe(true);
    for (const bad of [0, -1, 99, 100_001, NaN, Infinity]) expect(saneRate(bad)).toBe(false);
  });

  test("live: median of both sources, not divergent", async () => {
    const q = await new Fx(body(er(1386.72), fa(1381.76))).quote();
    expect(q.source).toBe("live");
    expect(q.ngnPerUsd).toBe(1384.24);
    expect(q.sources.map((s) => s.name)).toEqual(FX_SOURCES.map((s) => s.name));
    expect(q.divergent).toBe(false);
  });

  test("one source down or insane: the other is used alone", async () => {
    expect((await new Fx(body(new Error("dns"), fa(1381.76))).quote()).ngnPerUsd).toBe(1381.76);
    expect((await new Fx(body(er(0), fa(1381.76))).quote()).ngnPerUsd).toBe(1381.76);
    expect((await new Fx(body(er("abc"), fa(1381.76))).quote()).sources).toHaveLength(1);
  });

  test("sources more than 5% apart are flagged", async () => {
    const q = await new Fx(body(er(1400), fa(1600))).quote();
    expect(q.divergent).toBe(true);
    expect(q.ngnPerUsd).toBe(1500);
  });

  test("all down before any success: labelled fallback", async () => {
    const q = await new Fx(body(null, new Error("x")), 1000, 1385).quote();
    expect(q).toMatchObject({ source: "fallback", ngnPerUsd: 1385, fetchedAt: null });
  });

  test("cache for the TTL, keep the last good rate when sources fail later", async () => {
    let t = 0;
    let up = true;
    let calls = 0;
    const f = async (u: string) => {
      calls++;
      if (!up) throw new Error("down");
      return { ok: true, json: async () => (u === ER ? er(1386) : fa(1382)) };
    };
    const fx = new Fx(f, 1000, 1, () => t);
    expect((await fx.quote()).source).toBe("live");
    expect((await fx.quote()).source).toBe("cached");
    expect(calls).toBe(2);
    t = 5000;
    up = false;
    const q = await fx.quote();
    expect(q).toMatchObject({ source: "cached", ngnPerUsd: 1384 });
  });
});
