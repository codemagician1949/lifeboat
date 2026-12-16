/** Web push for the owner's other devices and the guardian's phone. */
import { API } from "./api";

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const b64url = (s: string) => {
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
};

export async function pushState(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Subscribes this browser to alerts for `account`, as its owner or a guardian. */
export async function subscribePush(account: string, role: "owner" | "guardian") {
  if (!pushSupported()) throw new Error("This browser can't receive push alerts. Use Telegram or WhatsApp instead.");
  const { publicKey } = (await (await fetch(`${API}/push/key`)).json()) as { publicKey: string | null };
  if (!publicKey) throw new Error("The backend has push turned off.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site.");
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(publicKey) }));
  const r = await fetch(`${API}/push/subscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account, role, subscription: sub.toJSON() }) });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "subscribe failed");
  return sub;
}

export async function unsubscribePush() {
  const sub = await pushState();
  if (!sub) return;
  await fetch(`${API}/push/unsubscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  await sub.unsubscribe();
}
