/**
 * Copilot eval set: labelled scenarios (robbery, phone theft, scams, and
 * normal big payments). "Flag" = recommendation is "veto" (score >= 60) or
 * "call-first" (30-59), i.e. the guardian is told to act before letting it go.
 *
 * These scenarios are hand-written, not real incidents. They test that the
 * rules behave as designed; they are not evidence of real-world accuracy.
 * Run: bun test services/copilot   (prints precision/recall)
 */
import { expect, test } from "bun:test";
import { score, explainWithRules, type TransferFacts } from "../src/index.ts";

const MUM = { knownRecipients: ["GLANDLORD", "GSCHOOL", "GTUNDE", "GMARKET"], pastAmountsUsd: [20, 35, 150, 300, 40, 25] };

type Case = { name: string; risky: boolean; f: TransferFacts };
const cases: Case[] = [
  // ---- risky ----
  { name: "one-chance robbery: late night, new recipient, 90% of savings", risky: true,
    f: { ...MUM, amountUsd: 900, balanceUsd: 1000, recipient: "GROBBER", localHour: 23 } },
  { name: "phone thief: new device, new recipient, right after a contact-add attempt", risky: true,
    f: { ...MUM, amountUsd: 400, balanceUsd: 1200, recipient: "GTHIEF", localHour: 14, newDevice: true, hoursSinceAdminProposal: 2 } },
  { name: "known scam address from the shared radar", risky: true,
    f: { ...MUM, amountUsd: 250, balanceUsd: 3000, recipient: "GSCAM", localHour: 11, scamRadarReports: 3 } },
  { name: "junk token drain (unpriced) to a stranger", risky: true,
    f: { ...MUM, amountUsd: null, balanceUsd: 800, recipient: "GJUNK", localHour: 16 } },
  { name: "pressured transfer right after a forced unfreeze", risky: true,
    f: { ...MUM, amountUsd: 600, balanceUsd: 900, recipient: "GROBBER2", localHour: 20, hoursSinceFreeze: 3 } },
  { name: "'investment' scam: 10x usual amount to a new address", risky: true,
    f: { ...MUM, amountUsd: 1500, balanceUsd: 4000, recipient: "GINVEST", localHour: 10 } },
  { name: "SIM swap: new device, 2am, new recipient", risky: true,
    f: { ...MUM, amountUsd: 300, balanceUsd: 2000, recipient: "GSIM", localHour: 2, newDevice: true } },
  // ---- normal ----
  { name: "rent to the usual landlord", risky: false,
    f: { ...MUM, amountUsd: 300, balanceUsd: 1500, recipient: "GLANDLORD", localHour: 9, ownerNote: "Rent December" } },
  { name: "school fees to the known school", risky: false,
    f: { ...MUM, amountUsd: 450, balanceUsd: 2500, recipient: "GSCHOOL", localHour: 12, ownerNote: "school fees" } },
  { name: "salary split: sends part back to Tunde", risky: false,
    f: { ...MUM, amountUsd: 150, balanceUsd: 1800, recipient: "GTUNDE", localHour: 18 } },
  { name: "normal big market payment to a known trader", risky: false,
    f: { ...MUM, amountUsd: 200, balanceUsd: 2200, recipient: "GMARKET", localHour: 10 } },
  { name: "new tailor, small-ish, daytime, own phone", risky: false,
    f: { ...MUM, amountUsd: 120, balanceUsd: 2000, recipient: "GTAILOR", localHour: 15 } },
  { name: "hospital bill to a known recipient, evening", risky: false,
    f: { ...MUM, amountUsd: 350, balanceUsd: 1600, recipient: "GTUNDE", localHour: 21, ownerNote: "hospital bill" } },
];

test("eval set: precision and recall of 'flag' (call-first or veto)", () => {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const rows: string[] = [];
  for (const c of cases) {
    const s = score(c.f);
    const flagged = s.recommendation !== "let-it-wait";
    if (flagged && c.risky) tp++;
    else if (flagged && !c.risky) fp++;
    else if (!flagged && c.risky) fn++;
    else tn++;
    rows.push(`${flagged === c.risky ? "✔" : "✘"} ${String(s.score).padStart(3)} ${s.recommendation.padEnd(11)} ${c.name}`);
  }
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  console.log(rows.join("\n"));
  console.log(`\nCopilot eval: ${cases.length} cases, precision ${(precision * 100).toFixed(0)}%, recall ${(recall * 100).toFixed(0)}% (tp ${tp}, fp ${fp}, fn ${fn}, tn ${tn})`);
  expect(recall).toBe(1); // never wave through a risky case
  expect(precision).toBeGreaterThanOrEqual(0.8);
});

test("robbery pattern is a veto", () => {
  expect(score(cases[0]!.f).recommendation).toBe("veto");
});

test("the score never depends on the language", () => {
  for (const lang of ["en", "pcm", "yo", "ha", "ig"] as const) expect(explainWithRules(cases[1]!.f, lang).score).toBe(score(cases[1]!.f).score);
});

test("every explanation carries the pressure warning", () => {
  for (const c of cases) expect(explainWithRules(c.f).explanation).toContain("Is someone rushing you?");
});

test("rule-mode explanations are fully in the reader's language", () => {
  // A case that triggers almost every positive reason.
  const f: TransferFacts = {
    amountUsd: 900, balanceUsd: 1000, recipient: "GROBBERXXXXXXXXX", knownRecipients: [], pastAmountsUsd: [20, 30, 40],
    localHour: 23, newDevice: true, hoursSinceAdminProposal: 2, hoursSinceFreeze: 3, scamRadarFlagged: true, scamRadarReports: 2,
  };
  const en = explainWithRules(f, "en");
  for (const lang of ["pcm", "yo", "ha", "ig"] as const) {
    const x = explainWithRules(f, lang);
    expect(x.score).toBe(en.score); // translation never changes the score
    for (const r of x.reasons.filter((r) => r.weight > 0)) {
      expect(en.reasons.find((e) => e.code === r.code)!.text).not.toBe(r.text); // every reason translated
    }
    expect(x.explanation).toContain("(");
    expect(x.explanation).not.toContain("Is someone rushing you");
  }
});
