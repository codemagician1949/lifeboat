# Demo video script (under 3:00)

You record this in your own voice. Everything shown is real testnet: the live app at https://lifeboat-theta.vercel.app plus a second browser profile, or a second phone, for the guardian.

**Before recording**
- Two windows side by side. Left: "Mum" (Chrome profile A, phone-sized, 390×844). Right: "Tunde, guardian" (profile B).
- Have https://lifeboat-theta.vercel.app/proof and `docs/THREAT-MODEL.md` open in browser tabs.
- If something fails on camera, cut it. Don't fake a success screen.

| Time | On screen | Voice (say it your way) |
|---|---|---|
| **0:00–0:30** | **Cold open: the core loop.** Left: Mum's phone, the robber's $400 send shows **Waits 24h**. Right: Tunde's phone buzzes; the Copilot card (risk score and its real reasons, as shown) → **Veto** → then **Rescue**. Cut to stellar.expert: the rescue tx, the single transfer **to the vault**. | "Crypto has no undo button. Lifeboat adds one. Big money waits. Her son, her guardian, sees why it's risky, stops it, and rescues the money. It can only go to her own vault: a guardian can never choose where it goes." |
| **0:30–0:55** | Left: *Try the 2-minute practice* → **Yorùbá** → passkey prompt → **Parent mode** (three big buttons). Right: Tunde opens the invite and makes his guardian key. | "Mum signs in with her fingerprint, in Yorùbá. Tunde in London becomes her guardian on his own phone." |
| **0:55–1:05** | Left: Send $3 to a shop → **Instant**. | "Small payments are instant, like any wallet." |
| **1:05–1:45** | **One chance: the part nobody else has.** Lock screen → type the **duress PIN** → an identical wallet opens → pay the "robber" → it really sends. Right: Tunde's phone: *"Account frozen."* Flash the stellar.expert freeze tx. | "Under a knife, she types her other PIN. It opens a real decoy wallet that really pays, so the robber leaves. At the same moment the real wallet freezes in silence and Tunde is told." |
| **1:45–2:10** | **Phone thief.** Try to add himself as a contact → "Active in 24h, guardians notified". Try to swap the guardian → "takes 48h" → Tunde vetoes. | "A thief can't loosen anything quickly. Every change that weakens protection waits, and any guardian can veto it." |
| **2:10–2:30** | https://lifeboat-theta.vercel.app/proof filling in green, "24 of 24 claims check out" in the Dec 26 recording (the live page now checks 25); click the rescue row's link. | "Don't take our word for it. This page checks every claim straight from the Stellar testnet and GitHub, from your own browser." |
| **2:30–2:50** | README "Who pays" table: Nigeria about $22bn in remittances; 8.5% fees; the whole robbery story cost about $0.21 in network fees (Dec 29 demo, `bun run fees`). | "Families already pay to send money home. For about two dollars a month, the sender protects the person receiving it. Serving them costs us cents." |
| **2:50–3:00** | Landing page tagline | "A guardian can never choose where your money goes. Lifeboat." |

**Only show what's live.** CCTP is proven from **Ethereum Sepolia** (not Base). If you show "deposit from any chain", use Ethereum Sepolia and say "from Ethereum".

**Things not to say**
- Don't say "quantum-safe wallet". ML-DSA protects guardian and rule-change keys; Stellar transaction signatures are still Ed25519.
- Don't say real users have used it unless they have.
- Duress mode protects money, not people. If you mention it, say: "hand over the decoy; don't resist."
