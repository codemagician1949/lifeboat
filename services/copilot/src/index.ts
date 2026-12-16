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

type L = Exclude<Lang, "en">;
interface Ctx {
  f: TransferFacts;
  pct: number;
  ratio: number;
}
/** Reason texts in the four other languages. Machine-assisted translation, pending native review (see README). */
const REASON_T: Record<string, Record<L, (c: Ctx) => string>> = {
  unpriced: {
    pcm: () => "Dis token no get correct price, so nobody sabi how much e worth.",
    yo: () => "Owó-ẹyọ yìí kò ní iye tí a fọkàn tán, nítorí náà a kò mọ iye rẹ̀.",
    ha: () => "Wannan kuɗin dijital ba shi da farashi amintacce, don haka ba a san darajarsa ba.",
    ig: () => "Ego dijitalụ a enweghị ọnụahịa a pụrụ ịtụkwasị obi, ya mere amaghị ole ọ bara.",
  },
  new_recipient: {
    pcm: () => "Dis account never pay dis person before.",
    yo: () => "Àpò yìí kò tíì san owó fún ẹni yìí rí.",
    ha: () => "Wannan asusun bai taɓa biyan wannan mutumin ba a da.",
    ig: () => "Akaụntụ a akwụbeghị onye a ụgwọ mbụ.",
  },
  scam_radar: {
    pcm: (c) => `Oda Lifeboat guardians don report dis person as scammer (${Math.max(c.f.scamRadarReports ?? 0, 1)} report).`,
    yo: (c) => `Àwọn olùṣọ́ Lifeboat mìíràn ti fi ẹni yìí hàn gẹ́gẹ́ bí oníjìbìtì (ìfisùn ${Math.max(c.f.scamRadarReports ?? 0, 1)}).`,
    ha: (c) => `Wasu masu kula da Lifeboat sun ba da rahoton wannan mutumin a matsayin ɗan damfara (rahoto ${Math.max(c.f.scamRadarReports ?? 0, 1)}).`,
    ig: (c) => `Ndị nche Lifeboat ndị ọzọ akọọla onye a dị ka onye aghụghọ (akụkọ ${Math.max(c.f.scamRadarReports ?? 0, 1)}).`,
  },
  scam_radar_weak: {
    pcm: (c) => `${c.f.scamRadarWeakReports} new or small Lifeboat don report dis person. Dat kain report no too carry weight.`,
    yo: (c) => `Lifeboat tuntun tàbí kékeré ${c.f.scamRadarWeakReports} ti fi ẹni yìí sùn. Irú ìfisùn bẹ́ẹ̀ kò ní agbára púpọ̀.`,
    ha: (c) => `Sabbin ko ƙananan Lifeboat ${c.f.scamRadarWeakReports} sun ba da rahoton wannan mutumin. Irin waɗannan rahotanni ba su da nauyi sosai.`,
    ig: (c) => `Lifeboat ọhụrụ ma ọ bụ ndị nta ${c.f.scamRadarWeakReports} akọọla onye a. Ụdị akụkọ ahụ adịghị arọ nke ukwuu.`,
  },
  drains_balance: {
    pcm: (c) => `E go carry ${c.pct}% of di money wey dey inside.`,
    yo: (c) => `Yóò gbé ${c.pct}% owó tí ó wà nínú àpò lọ.`,
    ha: (c) => `Zai fitar da kashi ${c.pct}% na kuɗin da ke cikin asusun.`,
    ig: (c) => `Ọ ga-ebupụ pasentị ${c.pct} nke ego dị n'akaụntụ.`,
  },
  unusual_amount: {
    pcm: (c) => `E big pass di normal payment ${c.ratio} times.`,
    yo: (c) => `Ó tóbi ju ìsanwó tó máa ń wáyé lọ ní ìlọ́po ${c.ratio}.`,
    ha: (c) => `Ya fi biyan kuɗin da aka saba da ninki ${c.ratio}.`,
    ig: (c) => `O karịrị ịkwụ ụgwọ a na-emebu ugboro ${c.ratio}.`,
  },
  first_big_payment: {
    pcm: () => "Na di first big payment from dis account.",
    yo: () => "Èyí ni ìsanwó ńlá àkọ́kọ́ láti inú àpò yìí.",
    ha: () => "Wannan shi ne babban biyan kuɗi na farko daga wannan asusun.",
    ig: () => "Nke a bụ nnukwu ịkwụ ụgwọ mbụ site n'akaụntụ a.",
  },
  late_night: {
    pcm: () => "Dem queue am for late night.",
    yo: () => "A ṣe é ní òru.",
    ha: () => "An sa shi a cikin dare.",
    ig: () => "E mere ya n'abalị.",
  },
  new_device: {
    pcm: () => "Dem queue am from phone wey di owner never use before.",
    yo: () => "A ṣe é láti orí ẹ̀rọ tí ẹni tó ni àpò kò lò rí.",
    ha: () => "An sa shi daga na'urar da mai asusun bai taɓa amfani da ita ba.",
    ig: () => "E mere ya site na ngwaọrụ onye nwe akaụntụ na-ejibeghị mbụ.",
  },
  recent_rule_change: {
    pcm: () => "Person also try change di account rules for di last 48 hours.",
    yo: () => "Ẹnìkan tún gbìyànjú láti yí òfin àpò náà padà láàrín wákàtí 48 sẹ́yìn.",
    ha: () => "Wani kuma ya yi ƙoƙarin canza dokokin asusun a cikin awanni 48 da suka wuce.",
    ig: () => "Mmadụ nwakwara ịgbanwe iwu akaụntụ ahụ n'ime awa 48 gara aga.",
  },
  recent_freeze: {
    pcm: () => "Dem freeze or unfreeze di account for di last 24 hours.",
    yo: () => "A dí àpò náà tàbí ṣí i láàrín wákàtí 24 sẹ́yìn.",
    ha: () => "An daskare ko buɗe asusun a cikin awanni 24 da suka wuce.",
    ig: () => "E kpochiri ma ọ bụ meghee akaụntụ ahụ n'ime awa 24 gara aga.",
  },
};

const FRAME: Record<Lang, { why: (amt: string, to: string) => string; nothing: (amt: string, to: string) => string; appeal: (a: string) => string; rush: string; unpriced: string; note: string }> = {
  en: {
    why: (a, t) => `Why: ${a} to ${t}.`,
    nothing: (a, t) => `${a} to ${t}. Nothing unusual found.`,
    appeal: (a) => `The recipient's appeal: "${a}"`,
    rush: "Is someone rushing you? Urgent requests to approve are the most common scam.",
    unpriced: "an unpriced amount",
    note: "",
  },
  pcm: {
    why: (a, t) => `Why: ${a} to ${t}.`,
    nothing: (a, t) => `${a} to ${t}. We no see anything strange.`,
    appeal: (a) => `Wetin di person wey go receive talk: "${a}"`,
    rush: "Person dey rush you? To dey press person make e approve quick-quick na di commonest scam.",
    unpriced: "amount wey no get price",
    note: "(Machine-assisted translation, pending review.)",
  },
  yo: {
    why: (a, t) => `Ìdí: ${a} sí ${t}.`,
    nothing: (a, t) => `${a} sí ${t}. A kò rí ohun àjèjì kankan.`,
    appeal: (a) => `Ẹ̀bẹ̀ ẹni tó máa gbà á: "${a}"`,
    rush: "Ṣé ẹnìkan ń kán ọ lójú? Kíkán ni lójú láti fọwọ́ sí nǹkan ni jìbìtì tó wọ́pọ̀ jù.",
    unpriced: "iye tí a kò mọ̀",
    note: "(Ìtumọ̀ pẹ̀lú ìrànlọ́wọ́ ẹ̀rọ, a ń dúró de àyẹ̀wò.)",
  },
  ha: {
    why: (a, t) => `Dalili: ${a} zuwa ${t}.`,
    nothing: (a, t) => `${a} zuwa ${t}. Ba a ga wani abu da ba a saba ba.`,
    appeal: (a) => `Ƙarar wanda za a biya: "${a}"`,
    rush: "Wani yana gaggauta maka? Matsa wa mutum ya amince da sauri ita ce damfara mafi yawa.",
    unpriced: "adadin da ba shi da farashi",
    note: "(Fassara ce da taimakon na'ura, ana jiran bita.)",
  },
  ig: {
    why: (a, t) => `Ihe kpatara ya: ${a} gaa ${t}.`,
    nothing: (a, t) => `${a} gaa ${t}. Ahụghị ihe ọ bụla dị iche.`,
    appeal: (a) => `Arịrịọ onye a ga-akwụ ụgwọ: "${a}"`,
    rush: "Ọ dị onye na-eme ka ị mee ngwa ngwa? Ịmanye mmadụ ikwenye ngwa ngwa bụ aghụghọ a na-ahụkarị.",
    unpriced: "ego a na-amaghị ọnụahịa ya",
    note: "(Ntụgharị asụsụ e ji igwe nyere aka, a na-eche nyocha.)",
  },
};

export function explainWithRules(f: TransferFacts, lang: Lang = "en"): Explanation {
  const s = score(f);
  const fr = FRAME[lang] ?? FRAME.en;
  const typical = median(f.pastAmountsUsd);
  const ctx: Ctx = {
    f,
    pct: f.amountUsd != null && f.balanceUsd ? Math.round((f.amountUsd / f.balanceUsd) * 100) : 0,
    ratio: f.amountUsd != null && typical ? Math.round(f.amountUsd / typical) : 0,
  };
  const say = (r: Explanation["reasons"][number]) => (lang === "en" ? r.text : (REASON_T[r.code]?.[lang]?.(ctx) ?? r.text));
  const reasons = s.reasons.map((r) => ({ ...r, text: say(r) }));
  const lines = reasons.filter((r) => r.weight > 0).map((r) => `• ${r.text}`);
  const amount = f.amountUsd == null ? fr.unpriced : `$${f.amountUsd.toFixed(2)}`;
  const explanation =
    (lines.length ? `${fr.why(amount, short(f.recipient))}\n${lines.join("\n")}` : fr.nothing(amount, short(f.recipient))) +
    (f.scamRadarAppeal ? `\n\n${fr.appeal(f.scamRadarAppeal)}` : "") +
    `\n\n${fr.rush}` +
    (fr.note ? `\n${fr.note}` : "");
  return { ...s, reasons, headline: HEADLINE[lang][s.recommendation], explanation, lang, source: "rules" };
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
