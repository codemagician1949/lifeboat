/**
 * App strings in English, Nigerian Pidgin, Yorùbá, Hausa and Igbo.
 * Non-English strings are machine-assisted translations pending review by
 * native speakers (see README → Languages). English is the fallback.
 */
import { useSyncExternalStore } from "react";

export type Lang = "en" | "pcm" | "yo" | "ha" | "ig";
export const LANGS: { k: Lang; l: string }[] = [
  { k: "en", l: "English" },
  { k: "pcm", l: "Pidgin" },
  { k: "yo", l: "Yorùbá" },
  { k: "ha", l: "Hausa" },
  { k: "ig", l: "Igbo" },
];

const en = {
  "nav.home": "Home",
  "nav.activity": "Activity",
  "nav.guardian": "Guardian",
  "nav.rules": "Rules",
  "home.protected": "Protected by Lifeboat",
  "home.balance": "Balance",
  "home.instantLeft": "{x} instant left today",
  "home.overWaits": "Over {cap} waits 24h and your guardian is told.",
  "home.send": "Send",
  "home.receive": "Receive",
  "home.robbed": "I've been robbed",
  "home.waiting": "Waiting",
  "home.recent": "Recent",
  "home.cancel": "Cancel",
  "home.frozen": "Frozen",
  "home.frozenDesc": "Nothing can leave except a rescue to your own vault. Unfreezing needs you plus a guardian.",
  "home.robbedDone": "Account frozen. Your guardian has been alerted.",
  "lock.welcome": "Welcome back",
  "lock.enterPin": "Enter your PIN",
  "send.title": "Send",
  "send.desc": "Lifeboat tells you before you send whether it goes now or waits.",
  "send.to": "To (Stellar address)",
  "send.amount": "Amount (USD, paid in XLM)",
  "send.now": "Send now",
  "send.queue": "Queue it · waits {h}h",
  "send.instant": "Goes instantly",
  "send.waits": "Waits {h}h",
  "send.sent": "Sent",
  "send.done": "Done",
  "parent.hello": "Hello",
  "parent.youHave": "You have",
  "parent.help": "Help",
  "parent.helpDesc": "Lock my money and tell my guardian",
  "parent.helpDone": "Your money is locked. Your guardian has been told. Nobody can take it out.",
  "parent.exit": "Show everything",
  "parent.safeLine": "Big payments wait a day. Your guardian can stop them.",
  "settings.language": "Language",
  "settings.parent": "Parent mode",
  "settings.parentDesc": "Big text and just three buttons: Send, Receive, Help.",
  "settings.mt": "Translations are machine-assisted and waiting for review by native speakers.",
};
type Key = keyof typeof en;

const pcm: Partial<Record<Key, string>> = {
  "nav.home": "Home",
  "nav.activity": "Wetin happen",
  "nav.guardian": "Guardian",
  "nav.rules": "Rules",
  "home.protected": "Lifeboat dey protect am",
  "home.balance": "Money wey dey",
  "home.instantLeft": "{x} wey you fit send sharp-sharp today",
  "home.overWaits": "Anything pass {cap} go wait 24 hours, and dem go tell your guardian.",
  "home.send": "Send",
  "home.receive": "Collect",
  "home.robbed": "Dem don rob me",
  "home.waiting": "E dey wait",
  "home.recent": "Di last ones",
  "home.cancel": "Cancel am",
  "home.frozen": "E don lock",
  "home.frozenDesc": "Nothing fit comot except rescue go your own vault. To open am, you and your guardian go agree.",
  "home.robbedDone": "We don lock di account. We don tell your guardian.",
  "lock.welcome": "Welcome back",
  "lock.enterPin": "Put your PIN",
  "send.title": "Send",
  "send.desc": "Lifeboat go tell you before you send if e go now or e go wait.",
  "send.to": "To (Stellar address)",
  "send.amount": "How much (USD, we go pay am for XLM)",
  "send.now": "Send am now",
  "send.queue": "Make e wait · {h} hours",
  "send.instant": "E go go sharp-sharp",
  "send.waits": "E go wait {h} hours",
  "send.sent": "E don go",
  "send.done": "Finish",
  "parent.hello": "How far",
  "parent.youHave": "You get",
  "parent.help": "Help me",
  "parent.helpDesc": "Lock my money and tell my guardian",
  "parent.helpDone": "Your money don lock. We don tell your guardian. Nobody fit comot am.",
  "parent.exit": "Show everything",
  "parent.safeLine": "Big payment go wait one day. Your guardian fit stop am.",
  "settings.language": "Language",
  "settings.parent": "Parent mode",
  "settings.parentDesc": "Big letters and only three buttons: Send, Collect, Help.",
  "settings.mt": "Na machine help do dis translation; we still dey wait make person wey sabi di language check am.",
};

const yo: Partial<Record<Key, string>> = {
  "nav.home": "Ilé",
  "nav.activity": "Ìṣẹ̀lẹ̀",
  "nav.guardian": "Olùṣọ́",
  "nav.rules": "Òfin",
  "home.protected": "Lifeboat ń dáàbò bò ó",
  "home.balance": "Owó tó wà",
  "home.instantLeft": "{x} tí o lè fi ránṣẹ́ lẹ́sẹ̀kẹsẹ̀ lónìí",
  "home.overWaits": "Ohun tó bá ju {cap} lọ yóò dúró fún wákàtí 24, a ó sì sọ fún olùṣọ́ rẹ.",
  "home.send": "Fi ránṣẹ́",
  "home.receive": "Gbà",
  "home.robbed": "Wọ́n ti jà mí lólè",
  "home.waiting": "Ó ń dúró",
  "home.recent": "Àwọn tó ṣẹ̀ṣẹ̀ ṣẹlẹ̀",
  "home.cancel": "Fagilé",
  "home.frozen": "A ti tì í pa",
  "home.frozenDesc": "Kò sí owó tó lè jáde àyàfi ìgbàlà sí àpò ààbò rẹ. Láti ṣí i, ìwọ àti olùṣọ́ kan gbọ́dọ̀ fọwọ́ sí i.",
  "home.robbedDone": "A ti ti àpò náà pa. A ti sọ fún olùṣọ́ rẹ.",
  "lock.welcome": "Ẹ kú àbọ̀",
  "lock.enterPin": "Tẹ PIN rẹ",
  "send.title": "Fi ránṣẹ́",
  "send.desc": "Lifeboat yóò sọ fún ọ ṣáájú bóyá yóò lọ báyìí tàbí yóò dúró.",
  "send.to": "Sí (àdírẹ́sì Stellar)",
  "send.amount": "Iye (USD, a ó san án ní XLM)",
  "send.now": "Fi ránṣẹ́ báyìí",
  "send.queue": "Jẹ́ kó dúró · wákàtí {h}",
  "send.instant": "Yóò lọ lẹ́sẹ̀kẹsẹ̀",
  "send.waits": "Yóò dúró fún wákàtí {h}",
  "send.sent": "Ó ti lọ",
  "send.done": "Ó parí",
  "parent.hello": "Ẹ n lẹ́ o",
  "parent.youHave": "O ní",
  "parent.help": "Ràn mí lọ́wọ́",
  "parent.helpDesc": "Ti owó mi pa kí o sì sọ fún olùṣọ́ mi",
  "parent.helpDone": "A ti ti owó rẹ pa. A ti sọ fún olùṣọ́ rẹ. Kò sí ẹni tó lè mú un jáde.",
  "parent.exit": "Fi gbogbo rẹ̀ hàn",
  "parent.safeLine": "Ìsanwó ńlá yóò dúró fún ọjọ́ kan. Olùṣọ́ rẹ lè dá a dúró.",
  "settings.language": "Èdè",
  "settings.parent": "Ipò òbí",
  "settings.parentDesc": "Ọ̀rọ̀ ńlá àti bọ́tìnì mẹ́ta péré: Fi ránṣẹ́, Gbà, Ìrànlọ́wọ́.",
  "settings.mt": "Ẹ̀rọ ló ṣèrànwọ́ fún ìtumọ̀ yìí; a ń dúró de àyẹ̀wò láti ọ̀dọ̀ àwọn tó gbọ́ èdè náà.",
};

const ha: Partial<Record<Key, string>> = {
  "nav.home": "Gida",
  "nav.activity": "Abubuwan da suka faru",
  "nav.guardian": "Mai kula",
  "nav.rules": "Dokoki",
  "home.protected": "Lifeboat yana kare shi",
  "home.balance": "Kuɗin da ke ciki",
  "home.instantLeft": "{x} da za ka iya aika nan take yau",
  "home.overWaits": "Duk abin da ya wuce {cap} zai jira awa 24, kuma za a sanar da mai kula da kai.",
  "home.send": "Aika",
  "home.receive": "Karɓa",
  "home.robbed": "An yi min fashi",
  "home.waiting": "Yana jira",
  "home.recent": "Na baya-bayan nan",
  "home.cancel": "Soke",
  "home.frozen": "An daskare",
  "home.frozenDesc": "Babu abin da zai iya fita sai ceto zuwa asusun ajiyarka. Don buɗewa, kai da mai kula ɗaya dole ku amince.",
  "home.robbedDone": "An daskare asusun. An sanar da mai kula da kai.",
  "lock.welcome": "Barka da dawowa",
  "lock.enterPin": "Shigar da PIN ɗinka",
  "send.title": "Aika",
  "send.desc": "Lifeboat zai gaya maka kafin ka aika ko zai tafi yanzu ko zai jira.",
  "send.to": "Zuwa (adireshin Stellar)",
  "send.amount": "Adadi (USD, za a biya da XLM)",
  "send.now": "Aika yanzu",
  "send.queue": "Bari ya jira · awa {h}",
  "send.instant": "Zai tafi nan take",
  "send.waits": "Zai jira awa {h}",
  "send.sent": "An aika",
  "send.done": "An gama",
  "parent.hello": "Sannu",
  "parent.youHave": "Kana da",
  "parent.help": "Taimako",
  "parent.helpDesc": "Kulle kuɗina kuma ka sanar da mai kula da ni",
  "parent.helpDone": "An kulle kuɗinka. An sanar da mai kula da kai. Babu wanda zai iya fitar da su.",
  "parent.exit": "Nuna komai",
  "parent.safeLine": "Manyan biyan kuɗi suna jira kwana ɗaya. Mai kula da kai zai iya hana su.",
  "settings.language": "Harshe",
  "settings.parent": "Yanayin iyaye",
  "settings.parentDesc": "Manyan rubutu da maɓallai uku kawai: Aika, Karɓa, Taimako.",
  "settings.mt": "Na'ura ta taimaka wajen fassarar nan; ana jiran masu jin harshen su duba.",
};

const ig: Partial<Record<Key, string>> = {
  "nav.home": "Ụlọ",
  "nav.activity": "Ihe mere",
  "nav.guardian": "Onye nche",
  "nav.rules": "Iwu",
  "home.protected": "Lifeboat na-echebe ya",
  "home.balance": "Ego dị n'ime",
  "home.instantLeft": "{x} ị nwere ike iziga ozugbo taa",
  "home.overWaits": "Ihe karịrị {cap} ga-echere awa 24, a ga-agwakwa onye nche gị.",
  "home.send": "Ziga",
  "home.receive": "Nata",
  "home.robbed": "Ezuru m ohi",
  "home.waiting": "Ọ na-eche",
  "home.recent": "Ndị na-adịbeghị anya",
  "home.cancel": "Kagbuo",
  "home.frozen": "Akpọchiri ya",
  "home.frozenDesc": "Ọ dịghị ihe nwere ike ịpụ ma e wezụga nnapụta gaa n'akpa nchekwa gị. Imeghe ya chọrọ gị na otu onye nche.",
  "home.robbedDone": "Akpọchiela akaụntụ ahụ. A gwala onye nche gị.",
  "lock.welcome": "Nnọọ ọzọ",
  "lock.enterPin": "Tinye PIN gị",
  "send.title": "Ziga",
  "send.desc": "Lifeboat ga-agwa gị tupu i ziga ma ọ ga-aga ugbu a ma ọ bụ ọ ga-echere.",
  "send.to": "Gaa (adreesị Stellar)",
  "send.amount": "Ego ole (USD, a ga-akwụ ya na XLM)",
  "send.now": "Ziga ugbu a",
  "send.queue": "Hapụ ya ka o chere · awa {h}",
  "send.instant": "Ọ ga-aga ozugbo",
  "send.waits": "Ọ ga-echere awa {h}",
  "send.sent": "Ezigala ya",
  "send.done": "Emechaala",
  "parent.hello": "Ndewo",
  "parent.youHave": "I nwere",
  "parent.help": "Enyemaka",
  "parent.helpDesc": "Kpọchie ego m ma gwa onye nche m",
  "parent.helpDone": "Akpọchiela ego gị. A gwala onye nche gị. Ọ dịghị onye nwere ike iwepụta ya.",
  "parent.exit": "Gosi ihe niile",
  "parent.safeLine": "Nnukwu ịkwụ ụgwọ na-echere otu ụbọchị. Onye nche gị nwere ike ịkwụsị ya.",
  "settings.language": "Asụsụ",
  "settings.parent": "Ọnọdụ nne na nna",
  "settings.parentDesc": "Nnukwu mkpụrụedemede na bọtịnụ atọ naanị: Ziga, Nata, Enyemaka.",
  "settings.mt": "Igwe nyere aka n'ntụgharị a; a na-eche ndị na-asụ asụsụ ahụ ka ha nyochaa ya.",
};

const DICT: Record<Lang, Partial<Record<Key, string>>> = { en, pcm, yo, ha, ig };

// ---- tiny store ------------------------------------------------------------------------
const LS = "lifeboat.lang";
const PM = "lifeboat.parentMode";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
const sub = (f: () => void) => (listeners.add(f), () => listeners.delete(f));
const getLang = () => ((typeof localStorage !== "undefined" && (localStorage.getItem(LS) as Lang)) || "en") as Lang;
const getParent = () => typeof localStorage !== "undefined" && localStorage.getItem(PM) === "1";

export function setLang(l: Lang) {
  localStorage.setItem(LS, l);
  document.documentElement.lang = l === "pcm" ? "pcm" : l;
  emit();
}
export function setParentMode(on: boolean) {
  localStorage.setItem(PM, on ? "1" : "0");
  emit();
}

export function translate(lang: Lang, key: Key, vars?: Record<string, string | number>) {
  let s = DICT[lang][key] ?? en[key];
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, String(v));
  return s;
}

export function useI18n() {
  const lang = useSyncExternalStore(sub, getLang, () => "en" as Lang);
  const parent = useSyncExternalStore(sub, getParent, () => false);
  const t = (key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars);
  return { lang, t, parent };
}

/** Every key exists in English; other languages may fall back. Exposed for the coverage check. */
export const _coverage = () => Object.fromEntries((Object.keys(DICT) as Lang[]).map((l) => [l, Object.keys(en).filter((k) => !(k in DICT[l])).length]));
