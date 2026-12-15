/**
 * Local testnet keys for scripts. Stored in .lifeboat/testnet-keys.json
 * (gitignored, chmod 600). These are throwaway TESTNET keys; nothing here
 * ever touches mainnet.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const DIR = fileURLToPath(new URL("../../.lifeboat/", import.meta.url));
const FILE = DIR + "testnet-keys.json";

export interface Keys {
  deployer: string; // Stellar secret (S...)
  ownerPasskey: string; // hex, P-256 secret
  ownerDevice2: string; // hex, Ed25519 seed
  freezeKey: string; // hex, Ed25519 seed
  guardians: string[]; // hex, ML-DSA-65 seeds
  vaultRecovery: string; // hex, ML-DSA-65 seed (offline recovery key)
  decoyPasskey: string; // hex, P-256 secret
}

const hex = () => randomBytes(32).toString("hex");

export function loadKeys(): Keys {
  if (!existsSync(FILE)) {
    mkdirSync(DIR, { recursive: true });
    const keys: Keys = {
      deployer: Keypair.random().secret(),
      ownerPasskey: hex(),
      ownerDevice2: hex(),
      freezeKey: hex(),
      guardians: [hex(), hex()],
      vaultRecovery: hex(),
      decoyPasskey: hex(),
    };
    writeFileSync(FILE, JSON.stringify(keys, null, 2));
    chmodSync(FILE, 0o600);
  }
  return JSON.parse(readFileSync(FILE, "utf8")) as Keys;
}

export const fromHex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
