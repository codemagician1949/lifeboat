import { describe as group, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { generateVAPIDKeys } from "web-push";
import { Alerts, describe, type AlertEvent, type Fetch } from "../src/index.ts";

const VAPID = generateVAPIDKeys();

const ACCT = "C" + "A".repeat(55);
const OTHER = "C" + "B".repeat(55);
const queued: AlertEvent = { id: "1", contract: ACCT, name: "queued", topics: ["queued", 7], data: { usd: 150_000_000n, to: "GROBBER" }, at: "", tx: "abc" };

function setup(over: Partial<ConstructorParameters<typeof Alerts>[1]> = {}) {
  const calls: { url: string; body: any }[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) };
  };
  const pushes: { sub: any; payload: any }[] = [];
  const froze: string[] = [];
  const a = new Alerts(new Database(":memory:"), {
    appUrl: "https://app.test",
    telegramToken: "TG",
    whatsapp: { token: "WA", phoneId: "123", appSecret: "shh", verifyToken: "vt", apiBase: "https://graph.test" },
    vapid: { ...VAPID, subject: "mailto:alerts@lifeboat.test" },
    fetch,
    sendPush: async (sub, payload) => (pushes.push({ sub, payload: JSON.parse(payload) }), { statusCode: 201 }),
    freezer: async (acc) => (froze.push(acc), "f".repeat(64)),
    canFreeze: (acc) => acc === ACCT,
    // One valid code per account, as the API issues after proving the freeze-only key.
    redeemLink: (code) => (code === "code-for-acct-1" ? ACCT : code === "code-for-other1" ? OTHER : null),
    extra: async () => "Copilot: risk 70/100.",
    ...over,
  });
  return { a, calls, pushes, froze };
}

group("alert wording", () => {
  test("queued transfer names amount, recipient and links to the guardian screen", () => {
    const x = describe(queued, "https://app.test");
    expect(x.title).toBe("Transfer #7 is waiting");
    expect(x.body).toContain("$15.00");
    expect(x.link).toBe(`https://app.test/guardian?account=${ACCT}&transfer=7`);
  });
  test("a freeze by the freeze-only key reads as possible duress", () => {
    expect(describe({ ...queued, name: "frozen", data: { by: 2 } }, "").body).toContain("possible duress");
  });
});

group("commands", () => {
  test("a stranger who only watches an account can't freeze it", async () => {
    const { a, froze } = setup();
    expect(await a.command("telegram", "666", `/watch ${ACCT}`)).toContain("Watching");
    expect(await a.command("telegram", "666", `/freeze ${ACCT}`)).toContain("can't freeze");
    expect(await a.command("telegram", "666", "/freeze")).not.toContain("Frozen");
    expect(await a.command("whatsapp", "2340000000666", `WATCH ${ACCT}`)).toContain("Watching");
    expect(await a.command("whatsapp", "2340000000666", `FREEZE ${ACCT}`)).toContain("can't freeze");
    expect(froze).toEqual([]);
  });
  test("a made-up, reused or wrong link code links nothing", async () => {
    const { a, froze } = setup();
    expect(await a.command("telegram", "666", "/start link_guess-guess-guess")).toContain("unknown");
    expect(await a.command("telegram", "666", "/link nope")).toContain("unknown");
    expect(await a.command("telegram", "666", `/freeze ${ACCT}`)).toContain("can't freeze");
    expect(froze).toEqual([]);
  });
  test("a chat the owner linked (Telegram deep link /start link_…) can freeze; /stop unlinks it", async () => {
    const { a, froze } = setup();
    expect(await a.command("telegram", "42", "/start link_code-for-acct-1")).toContain("Linked");
    expect(await a.command("telegram", "42", "/freeze")).toContain("Frozen");
    expect(froze).toEqual([ACCT]);
    expect(await a.command("telegram", "42", "/stop")).toContain("Stopped");
    expect(await a.command("telegram", "42", `/freeze ${ACCT}`)).toContain("can't freeze");
    expect(froze).toEqual([ACCT]);
  });
  test("linked for one account only: it can't freeze another", async () => {
    const { a, froze } = setup();
    await a.command("whatsapp", "2348000000000", "LINK code-for-acct-1");
    await a.command("whatsapp", "2348000000000", `WATCH ${OTHER}`);
    expect(await a.command("whatsapp", "2348000000000", `FREEZE ${OTHER}`)).not.toContain("Frozen");
    expect(await a.command("whatsapp", "2348000000000", "FREEZE")).toContain("Frozen");
    expect(froze).toEqual([ACCT]);
  });
  test("owner opt-out unlinks every chat", async () => {
    const { a, froze } = setup();
    await a.command("telegram", "42", "/start link_code-for-acct-1");
    a.unlinkAll(ACCT);
    expect(await a.command("telegram", "42", `/freeze ${ACCT}`)).toContain("can't freeze");
    expect(froze).toEqual([]);
  });
  test("freeze refuses accounts that didn't opt in", async () => {
    const { a, froze } = setup();
    await a.command("whatsapp", "2348000000000", "LINK code-for-other1");
    expect(await a.command("whatsapp", "2348000000000", `FREEZE ${OTHER}`)).toContain("hasn't turned on");
    expect(froze).toEqual([]);
  });
  test("bad input gets help, never an error", async () => {
    const { a } = setup();
    expect(await a.command("whatsapp", "1", "hello")).toContain("WATCH <Lifeboat account");
    expect(await a.command("telegram", "1", "/watch not-an-account")).toContain("/watch <Lifeboat account");
  });
});

group("delivery", () => {
  test("every subscribed channel gets the alert with the Copilot line; only linked chats get the freeze hint", async () => {
    const { a, calls, pushes } = setup();
    await a.command("telegram", "42", "/start link_code-for-acct-1");
    await a.command("whatsapp", "2348000000000", "LINK code-for-acct-1");
    await a.command("telegram", "666", `/watch ${ACCT}`);
    a.subscribePush(ACCT, "guardian", { endpoint: "https://push.test/1", keys: { p256dh: "p", auth: "a" } });
    a.subscribePush(ACCT, "owner", { endpoint: "https://push.test/2", keys: { p256dh: "p", auth: "a" } });
    await a.onEvent(queued);
    const tg = calls.find((c) => c.url.includes("api.telegram.org"))!;
    expect(tg.body.text).toContain("Copilot: risk 70/100.");
    expect(tg.body.text).toContain(`/freeze ${ACCT}`);
    const stranger = calls.find((c) => c.url.includes("api.telegram.org") && c.body.chat_id === 666)!;
    expect(stranger.body.text).toContain("Copilot");
    expect(stranger.body.text).not.toContain("/freeze");
    const wa = calls.find((c) => c.url === "https://graph.test/123/messages")!;
    expect(wa.body).toMatchObject({ messaging_product: "whatsapp", to: "2348000000000", type: "text" });
    expect(wa.body.text.body).toContain(`FREEZE ${ACCT}`);
    expect(pushes.map((p) => p.payload.role).sort()).toEqual(["guardian", "owner"]);
    expect(pushes[0]!.payload.url).toContain("/guardian?account=");
    expect(a.sent.length).toBe(5);
  });
  test("events nobody watches and non-alert events send nothing", async () => {
    const { a, calls, pushes } = setup();
    await a.onEvent(queued);
    await a.command("telegram", "42", `/watch ${ACCT}`);
    calls.length = 0;
    await a.onEvent({ ...queued, name: "limits_tightened" });
    expect(calls.length + pushes.length).toBe(0);
  });
  test("a dead push subscription (410) is dropped", async () => {
    let n = 0;
    const { a } = setup({ sendPush: async () => { n++; throw Object.assign(new Error("gone"), { statusCode: 410 }); } });
    a.subscribePush(ACCT, "owner", { endpoint: "https://push.test/dead", keys: { p256dh: "p", auth: "a" } });
    await a.onEvent(queued);
    await a.onEvent(queued);
    expect(n).toBe(1);
  });
  test("push subscriptions must be https with keys", () => {
    const { a } = setup();
    expect(() => a.subscribePush(ACCT, "owner", { endpoint: "http://evil", keys: { p256dh: "p", auth: "a" } })).toThrow();
    expect(() => a.subscribePush("nope", "owner", { endpoint: "https://x", keys: { p256dh: "p", auth: "a" } })).toThrow();
  });
});

group("WhatsApp webhook", () => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "2348000000000", type: "text", text: { body: `WATCH ${ACCT}` } }] } }] }] });
  const sig = (raw: string, secret = "shh") => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  test("verifies the hub challenge", () => {
    const { a } = setup();
    expect(a.waVerify(new URLSearchParams("hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123"))).toBe("123");
    expect(a.waVerify(new URLSearchParams("hub.mode=subscribe&hub.verify_token=no&hub.challenge=123"))).toBeNull();
  });
  test("rejects unsigned or forged calls", async () => {
    const { a, calls } = setup();
    expect(await a.waWebhook(body, null)).toBe(401);
    expect(await a.waWebhook(body, sig(body, "wrong"))).toBe(401);
    expect(calls.length).toBe(0);
  });
  test("a signed WATCH subscribes the phone and replies", async () => {
    const { a, calls } = setup();
    expect(await a.waWebhook(body, sig(body))).toBe(200);
    expect(calls[0]!.body.text.body).toContain("Watching");
    await a.onEvent(queued);
    expect(calls.some((c) => c.body.text?.body?.includes("Transfer #7 is waiting"))).toBe(true);
  });
});
