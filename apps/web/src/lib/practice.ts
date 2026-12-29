/**
 * The rules for leaving practice mode, kept pure so they're tested
 * (apps/web/test/practice.test.ts). `leavePractice` in lib/lifeboat.ts
 * applies them, then deletes the practice keys from the device.
 */

/** Why this device can't leave practice mode yet, or null if it can. */
export function practiceExitBlocker(onChainGuardians: string[], localGuardian: string, recoveryKit: string, typedKitStart: string): string | null {
  if (!onChainGuardians.some((g) => g !== localGuardian))
    return "Add a guardian on their own phone first (Invite a guardian). Leaving practice mode removes the guardian key on this device.";
  const typed = typedKitStart.replace(/\s+/g, "").toLowerCase();
  if (!recoveryKit || typed.length < 8 || !recoveryKit.toLowerCase().startsWith(typed))
    return "Type the first 8 characters of your Recovery Kit to show it's written down. The copy on this phone will be deleted.";
  return null;
}

/** What may be written to storage: outside practice mode, never a recovery key. */
export function storable<W extends { practice?: boolean; recoverySeed: string }>(w: W): W {
  return w.practice === false ? { ...w, recoverySeed: "" } : w;
}
