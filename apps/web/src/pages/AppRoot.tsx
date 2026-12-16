import { useMemo, useState } from "react";
import { clearWallet, loadWallet, sessionFor, type Wallet } from "@/lib/lifeboat";
import Onboard from "./Onboard";
import Lock from "./Lock";
import WalletApp from "./Wallet";
import { DrillCoach } from "@/components/drill";

export default function AppRoot() {
  const [wallet, setWallet] = useState<Wallet | null>(() => loadWallet());
  const [mode, setMode] = useState<"owner" | "decoy" | null>(null);
  const session = useMemo(() => (wallet && mode ? sessionFor(wallet, mode) : null), [wallet, mode]);

  if (!wallet) return <Onboard onDone={(w) => { setWallet(w); setMode("owner"); }} />;
  const coach = <DrillCoach wallet={wallet} mode={session ? mode : null} />;
  if (!session)
    return (
      <>
        {coach}
        <Lock wallet={wallet} onUnlock={setMode} />
      </>
    );
  return (
    <>
    {coach}
    <WalletApp
      key={session.account}
      wallet={wallet}
      session={session}
      onLock={() => setMode(null)}
      onWallet={setWallet}
      onReset={() => {
        clearWallet();
        setMode(null);
        setWallet(null);
      }}
    />
    </>
  );
}
