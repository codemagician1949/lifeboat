/**
 * Guardian Copilot: explains a queued transfer to the guardian in plain
 * words, with a 0-100 risk score, the reasons, and a recommended action.
 *
 * - The SCORE comes from deterministic rules (auditable, tested, works offline).
 * - Claude, when ANTHROPIC_API_KEY (or an `ant auth login` profile) is set, only
 *   rewrites the explanation in the reader's language. It never sets the score.
 * - The Copilot never signs a veto, rescue or approval. At most (opt-in) it
 *   may hold the freeze-only key, which cannot move funds.
 */
import Anthropic from "@anthropic-ai/sdk";

export type Lang = "en" | "pcm" | "yo" | "ha" | "ig";

export interface TransferFacts {
  amountUsd: number | null; // null: unpriced token
  balanceUsd: number | null;
  recipient: string;
  /** Destinations this account has paid before (executed transfers). */
  knownRecipients: string[];
  /** USD values of this account's past queued/executed transfers. */
  pastAmountsUsd: number[];
  /** Local hour (0-23) when the transfer was queued, in the owner's timezone. */
  localHour: number;
  /** Hours since the last freeze/unfreeze, if any. */
  hoursSinceFreeze?: number | null;
  /** Hours since a loosening admin proposal (new contact, guardian, vault...). */
  hoursSinceAdminProposal?: number | null;
  /** Established reporters on the shared scam radar (legacy: any count > 0 = flagged). */
  scamRadarReports?: number;
  /** The radar's weighted score reached its flag threshold. */
  scamRadarFlagged?: boolean;
  /** Reports from new or small Lifeboats only (little weight). */
  scamRadarWeakReports?: number;
  /** The flagged address's own appeal, shown next to the warning. */
  scamRadarAppeal?: string;
  /** App context: queued from a device the owner hasn't used before. */
  newDevice?: boolean;
  /** The owner tagged it as a regular payment (rent, school fees...). */
  ownerNote?: string;
}

export interface Explanation {
  score: number; // 0-100
  level: "low" | "medium" | "high";
  reasons: { code: string; text: string; weight: number }[];
  recommendation: "let-it-wait" | "call-first" | "veto";
  headline: string;
  explanation: string;
  lang: Lang;
  source: "rules" | "claude";
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/** The rule engine: every reason has a fixed weight; the score is their sum, capped at 100. */
export function score(f: TransferFacts): Pick<Explanation, "score" | "level" | "reasons" | "recommendation"> {
  const reasons: Explanation["reasons"] = [];
  const add = (code: string, weight: number, text: string) => reasons.push({ code, weight, text });
  const usd = f.amountUsd;
  const typical = median(f.pastAmountsUsd);

  if (usd == null) add("unpriced", 25, "The token has no trusted price, so its value is unknown.");
  if (!f.knownRecipients.includes(f.recipient)) add("new_recipient", 20, "This account has never paid this recipient before.");
  if (f.scamRadarFlagged || (f.scamRadarReports ?? 0) > 0)
    add("scam_radar", 35, `Other Lifeboat guardians reported this recipient as a scam (${Math.max(f.scamRadarReports ?? 0, 1)} established report(s)).`);
  else if ((f.scamRadarWeakReports ?? 0) > 0)
    add("scam_radar_weak", 10, `${f.scamRadarWeakReports} new or small Lifeboat(s) reported this recipient. Those reports carry little weight.`);
  if (usd != null && f.balanceUsd != null && f.balanceUsd > 0 && usd / f.balanceUsd >= 0.7)
    add("drains_balance", 25, `It would move ${Math.round((usd / f.balanceUsd) * 100)}% of the balance.`);
  if (usd != null && typical != null && usd >= typical * 5 && usd > 100) add("unusual_amount", 15, `It is ${Math.round(usd / typical)}x the usual payment.`);
  if (usd != null && typical == null && usd >= 500) add("first_big_payment", 10, "It is the first large payment from this account.");
  if (f.localHour >= 22 || f.localHour < 5) add("late_night", 15, "It was queued late at night.");
  if (f.newDevice) add("new_device", 20, "It was queued from a device the owner hasn't used before.");
  if (f.hoursSinceAdminProposal != null && f.hoursSinceAdminProposal < 48)
    add("recent_rule_change", 20, "Someone also tried to change the account's rules in the last 48 hours.");
  if (f.hoursSinceFreeze != null && f.hoursSinceFreeze < 24) add("recent_freeze", 15, "The account was frozen or unfrozen in the last 24 hours.");
  const regular = f.ownerNote && /rent|school|fees|salary|bill|hospital|tuition/i.test(f.ownerNote);
  if (regular && f.knownRecipients.includes(f.recipient)) add("regular_payment", -25, `The owner marked it as a regular payment ("${f.ownerNote}") to a known recipient.`);

  const s = Math.max(0, Math.min(100, reasons.reduce((n, r) => n + r.weight, 0)));
  const level = s >= 60 ? "high" : s >= 30 ? "medium" : "low";
  const recommendation = s >= 60 ? "veto" : s >= 30 ? "call-first" : "let-it-wait";
  return { score: s, level, reasons: reasons.sort((a, b) => b.weight - a.weight), recommendation };
}

// ---- deterministic wording (no key needed) -----------------------------------------

const HEADLINE: Record<Lang, Record<Explanation["recommendation"], string>> = {
  en: { veto: "This looks dangerous. Veto it unless the owner confirms by phone.", "call-first": "Call the owner before doing anything.", "let-it-wait": "This looks normal. Let it wait." },
  pcm: { veto: "Dis one no good. Veto am unless di owner confam for phone.", "call-first": "Call di owner first before you do anything.", "let-it-wait": "E be like normal payment. Make e wait." },
  yo: { veto: "Èyí léwu. Dá a dúró àyàfi tí ẹni tó ni àpò bá fìdí rẹ̀ múlẹ̀ lórí fóònù.", "call-first": "Pe ẹni tó ni àpò kí o tó ṣe ohunkóhun.", "let-it-wait": "Ó dàbí ìsanwó déédéé. Jẹ́ kó dúró." },
  ha: { veto: "Wannan yana da haɗari. Ka hana shi sai dai mai asusun ya tabbatar ta waya.", "call-first": "Ka kira mai asusun kafin ka yi komai.", "let-it-wait": "Yana kama da biyan kuɗi na yau da kullum. Bari ya jira." },
  ig: { veto: "Nke a dị ize ndụ. Gbochie ya ma ọ bụrụ na onye nwe akaụntụ ekwenyeghị na ekwentị.", "call-first": "Kpọọ onye nwe akaụntụ tupu ị mee ihe ọ bụla.", "let-it-wait": "Ọ dị ka ịkwụ ụgwọ nkịtị. Hapụ ya ka o chere." },
};

export function explainWithRules(f: TransferFacts, lang: Lang = "en"): Explanation {
  const s = score(f);
  const lines = s.reasons.filter((r) => r.weight > 0).map((r) => `• ${r.text}`);
  const amount = f.amountUsd == null ? "an unpriced amount" : `$${f.amountUsd.toFixed(2)}`;
  const explanation =
    (lines.length ? `Why: ${amount} to ${short(f.recipient)}.\n${lines.join("\n")}` : `${amount} to ${short(f.recipient)}. Nothing unusual found.`) +
    (f.scamRadarAppeal ? `\n\nThe recipient's appeal: "${f.scamRadarAppeal}"` : "") +
    "\n\nIs someone rushing you? Urgent requests to approve are the most common scam." +
    (lang === "en" ? "" : "\n(Reasons are in English; the headline is translated. Machine-assisted translation, pending review.)");
  return { ...s, headline: HEADLINE[lang][s.recommendation], explanation, lang, source: "rules" };
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

// ---- Claude wording (optional) -------------------------------------------------------

const LANG_NAME: Record<Lang, string> = { en: "English", pcm: "Nigerian Pidgin", yo: "Yoruba", ha: "Hausa", ig: "Igbo" };

const SYSTEM = `You write short alerts for "guardians" of a Lifeboat crypto wallet. A guardian is usually a family member (for example a son abroad protecting his mother's savings). A transfer from the wallet has been queued and is waiting; the guardian can veto it, call the owner, or let it wait.

You receive a risk assessment that has already been computed by fixed rules: a score, a recommended action and the reasons. Do not change the score, the recommendation, or invent facts that are not in the reasons. Your job is to explain it so a non-technical person understands in a few seconds what is happening and what to do.

Write warmly and plainly, without jargon (no "on-chain", "contract", "XLM"). Mention that urgent pressure to approve is the most common scam when the risk is medium or high. Keep the explanation under 90 words.`;

const SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string", description: "One sentence: what the guardian should do." },
    explanation: { type: "string", description: "Two to four short sentences explaining why." },
  },
  required: ["headline", "explanation"],
  additionalProperties: false,
} as const;

let client: Anthropic | null | undefined;
function claude(): Anthropic | null {
  if (client !== undefined) return client;
  try {
    client = process.env.COPILOT_DISABLE_LLM ? null : new Anthropic();
  } catch {
    client = null; // no credentials: rules only
  }
  return client;
}

export async function explain(f: TransferFacts, lang: Lang = "en"): Promise<Explanation> {
  const base = explainWithRules(f, lang);
  const c = claude();
  if (!c) return base;
  try {
    const res = await c.beta.messages.create({
      model: process.env.COPILOT_MODEL ?? "claude-sonnet-5-5",
      max_tokens: 1024,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: `Write the alert in ${LANG_NAME[lang]}.\n\n${JSON.stringify({
            amount_usd: f.amountUsd,
            recipient: short(f.recipient),
            score: base.score,
            level: base.level,
            recommendation: base.recommendation,
            reasons: base.reasons.map((r) => r.text),
          })}`,
        },
      ],
    });
    if (res.stop_reason === "refusal") return base;
    const text = res.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return base;
    const out = JSON.parse(text.text) as { headline: string; explanation: string };
    return { ...base, headline: out.headline, explanation: out.explanation, source: "claude" };
  } catch (e) {
    console.error("copilot: Claude unavailable, using rules:", (e as Error).message);
    return base;
  }
}
