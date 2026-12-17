# Draft X thread (you post it, not the agent)

Check every number against `docs/STATUS.md` on the day you post. Add the video link and a GIF to post 1.

---

**1/**
Crypto has no undo button.

We built one on Stellar: Lifeboat 🛟

Big transfers wait. Someone you trust can stop them. A duress PIN opens a real decoy wallet. And a rescue can only ever go to your own vault.

Live on testnet → lifeboat-theta.vercel.app
#StellarHacks

**2/**
In Lagos, "one chance" is a bus that isn't a bus. They take your phone, make you unlock it, and make you send everything.

A crypto transfer is final in 5 seconds. Lifeboat gives it a pause, a person who can say "stop", and a safe place to rescue it to.

**3/**
Under threat, type your other PIN.

It opens a *real*, funded wallet that really pays, so the robber sees a normal phone. In the same second your real account freezes silently, and your guardian's phone buzzes.

The contract never knows about "duress". It only sees which account you opened.

**4/**
Guardians can veto, freeze, rescue and release early.

They can never choose where your money goes. A rescue pays only the vault you committed at setup, and that vault needs 2 keys to spend.

"Your son in London can stop a transfer. He can't redirect it."

**5/**
Your guardian can't be rushed into releasing money early.

For 24h after any freeze or unfreeze, early release is blocked by the contract. Above $1,000 it needs two guardians. "Approve it now, it's urgent" is exactly what a robber forces.

A helper explains each held transfer in 5 languages. It advises; it holds no key.

**6/**
Tighten instantly, loosen slowly.

A thief with your unlocked phone can lower your limits but not raise them. Adding himself as a contact takes 24h, and swapping your guardian takes 48h. Your guardian sees each attempt and can veto it.

**7/**
Built on Protocol 30:
• guardian keys are ML-DSA-65 (CAP-87): the key that can rescue is the hardest to forge
• muxed W… deposit addresses (CAP-84) for exchanges
• passkey owners via OpenZeppelin's WebAuthn verifier
• USDC in from Ethereum via Circle CCTP (live on testnet); naira cash-out via a SEP-24 anchor, and big cash-outs wait

**8/**
Any Stellar wallet can add "Protected mode" in about 10 lines with @lifeboat/sdk.

And every scam veto can warn every other Lifeboat through a shared, advisory scam radar.

**9/**
48 attacks, each with the test that stops it. Every claim checks itself live: lifeboat-theta.vercel.app/proof Kani proofs of the policy math. Contracts built reproducibly from the repo with attested releases.

Code, threat model and testnet transactions:
github.com/codemagician1949/lifeboat

"A guardian can never choose where your money goes."
