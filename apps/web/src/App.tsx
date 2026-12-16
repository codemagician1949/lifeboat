import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster } from "sonner";
import { Logo } from "@/components/brand";
import Landing from "@/pages/Landing";

const AppRoot = lazy(() => import("@/pages/AppRoot"));
const Stats = lazy(() => import("@/pages/Stats"));
const Proof = lazy(() => import("@/pages/Proof"));
const GuardianJoin = lazy(() => import("@/pages/GuardianApp").then((m) => ({ default: m.GuardianJoin })));
const GuardianHome = lazy(() => import("@/pages/GuardianApp").then((m) => ({ default: m.GuardianHome })));

/** /guardian: the guardian's own device if it holds a guardian key, else the practice wallet's guardian view. */
function GuardianRoute() {
  const hasKey = typeof localStorage !== "undefined" && !!localStorage.getItem("lifeboat.guardian.v1");
  const hasWallet = typeof localStorage !== "undefined" && !!localStorage.getItem("lifeboat.wallet.v1");
  return hasKey || !hasWallet ? <GuardianHome /> : <AppRoot />;
}

function Loading() {
  return (
    <div className="ocean-bg grid min-h-screen place-items-center">
      <Logo className="size-12" animate />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/app/*" element={<AppRoot />} />
          <Route path="/guardian" element={<GuardianRoute />} />
          <Route path="/join" element={<GuardianJoin />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/proof" element={<Proof />} />
          <Route path="*" element={<Landing />} />
        </Routes>
      </Suspense>
      <Toaster position="top-center" theme="dark" richColors toastOptions={{ className: "!rounded-2xl" }} />
    </BrowserRouter>
  );
}
