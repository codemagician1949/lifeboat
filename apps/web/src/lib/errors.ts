import { contractErrorName } from "@lifeboat/sdk";

const FRIENDLY: Record<string, string> = {
  OverInstantCap: "That's over your instant limit, so it has to wait. Queue it instead.",
  Frozen: "Your Lifeboat is frozen. Only a rescue to your vault can move money now.",
  Unpriced: "This token has no trusted price, so it has to wait.",
  TooEarly: "Its wait isn't over yet.",
  EarlyApprovalBlocked: "Early release is blocked for 24 hours after any freeze or unfreeze. That's on purpose: it stops forced approvals.",
  NotEnoughGuardians: "This amount needs two guardians to release early.",
  NotTightening: "That would loosen your protection, so it has to go through the 48-hour path.",
  StaleNonce: "That signature was already used. Try again.",
  SignatureExpired: "The signature expired. Try again.",
  UnknownGuardian: "That key isn't a guardian of this account.",
  NotFrozen: "The account isn't frozen.",
  AlreadyFrozen: "Already frozen.",
  NotPending: "That transfer is no longer waiting.",
  TooManyOpen: "Too many transfers are waiting. Cancel one first.",
  InvalidAmount: "Enter an amount above zero.",
  NotThisVault: "That account doesn't use this vault, so it can't be linked to it.",
  OwnerStillActive: "The owner was active too recently: the 180-day switch isn't armed.",
  ClaimExists: "An inheritance claim is already running.",
  ProposalStale: "This change was proposed before a freeze, unfreeze or recovery, so it no longer applies. Propose it again if you still want it.",
  ProposerNotGuardian: "The guardian who proposed this has since been removed, so it can't apply.",
  TooManyAllowances: "Too many spending approvals are open. Revoke one first.",
};

export function friendlyError(e: unknown): string {
  const name = contractErrorName(e);
  if (name && FRIENDLY[name]) return FRIENDLY[name];
  const msg = (e as Error)?.message ?? String(e);
  if (/NotAllowedError|cancel/i.test(msg)) return "Signing was cancelled.";
  if (/rate limit/i.test(msg)) return "Slow down a little: the sponsor's rate limit was hit.";
  return name ? `Refused by your Lifeboat: ${name}` : msg.slice(0, 160);
}
