// @stellar/stellar-sdk and the Lifeboat SDK use Node's Buffer.
import { Buffer } from "buffer";
(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer;
