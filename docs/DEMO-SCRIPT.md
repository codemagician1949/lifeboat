# Demo video script (under 3:00)

You record this in your own voice. Everything shown is real testnet: the live app at https://lifeboat-theta.vercel.app plus a second browser profile, or a second phone, for the guardian.

**Before recording**
- Two windows side by side. Left: "Mum" (Chrome profile A, phone-sized, 390×844). Right: "Tunde, guardian" (profile B).
- Have https://lifeboat-theta.vercel.app/proof and `docs/THREAT-MODEL.md` open in browser tabs.
- If something fails on camera, cut it. Don't fake a success screen.

| Time | On screen | Voice (say it your way) |
|---|---|---|
| **0:00–0:12** | Black, then the Lifeboat landing page | "Crypto has no undo button. Send money to the wrong person, or under a knife, and it's gone in five seconds. Lifeboat adds one." |
| **0:12–0:40** | Left: *Try the 2-minute practice* → language **Yorùbá** → passkey prompt (Face ID / fingerprint) → **Parent mode** (three big buttons). Right: Tunde opens the invite link, makes his guardian key, sees "Guarding Mum". Left: Recovery Kit screen, tick the 3 checks. | "This is Mum in Ibadan. She signs in with her fingerprint, not a seed phrase, in Yorùbá, with big buttons. Her son Tunde in London is her guardian. His key is made on his phone and never leaves it. And she prints a Recovery Kit for her vault." |
| **0:40–0:52** | Left: Receive → *Deposit from any chain* (Base → Stellar, CCTP) and *Exchange deposit* (W… address with a deposit tag). | "Tunde sends dollars from Base over Circle's CCTP, or from an exchange, straight into her Lifeboat." *(Only claim the CCTP arrival on screen if you've run it funded; otherwise say "can send".)* |
| **0:52–1:02** | Left: Send $3 to a shop → **Instant** → done. | "Small payments are instant, like any wallet." |
| **1:02–1:40** | **One chance.** Left: Lock screen → type the **duress PIN** → an identical-looking wallet opens → send the "robber" what's in it → sent, for real. Right: Tunde's phone buzzes: *"Duress signal. Account frozen."* Copilot card: risk score, reasons in plain words. Tunde taps **Rescue** → money moves to Mum's vault. | "A robber forces her to unlock and send. She types her other PIN. It opens a real wallet that really pays, so he gets something and leaves. He never sees her real savings, and in the same second her real account silently froze. Tunde gets the alert, sees why, and rescues everything to her vault. Not to his wallet: Lifeboat can't send it anywhere else." |
| **1:40–2:15** | **Phone thief.** Left: try sending $400 to a new address → **Waits 24h** with the reason. Try adding himself as a contact → "Active in 24h, guardians notified". Try a junk token → waits. Try to swap the guardian → "takes 48h". Right: Tunde's inbox → **Veto**, with the Copilot saying "new recipient, 10× her normal, 2 a.m.". | "A thief with an unlocked phone hits the same walls. Big transfers wait. He can't add himself as a trusted contact quickly. Junk tokens wait. Changing the guardian takes 48 hours, and Tunde vetoes it. Every rule that loosens protection is slow; every rule that tightens it is instant." |
| **2:15–2:35** | Browser: https://lifeboat-theta.vercel.app/proof filling in green, "20 of 20 claims check out"; click the rescue row's link to stellar.expert. Then a flash of the `docs/THREAT-MODEL.md` table. | "Don't take our word for it. This page checks every claim straight from the Stellar testnet and GitHub: the code is the release, the rescue paid only the vault. Every attack in our threat model has a test that proves the defence. The guardian keys use ML-DSA, the new post-quantum signatures in Protocol 30, because rescue is the most powerful action and its key should be the hardest to forge. Everything you saw is on testnet, with the transactions linked." |
| **2:35–2:50** | *(Optional, cut first if over time)* `examples/protected-wallet` diff; or the scam-radar badge on a flagged address; or a naira cash-out that waits. | "Any Stellar wallet can add this in about ten lines. And every veto can warn everyone: that's the scam radar." |
| **2:50–3:00** | Landing page tagline | "A guardian can never choose where your money goes. Lifeboat." |

**Things not to say**
- Don't say "quantum-safe wallet". ML-DSA protects guardian and rule-change keys; Stellar transaction signatures are still Ed25519.
- Don't say real users have used it unless they have.
- Duress mode protects money, not people. If you mention it, say: "hand over the decoy; don't resist."
