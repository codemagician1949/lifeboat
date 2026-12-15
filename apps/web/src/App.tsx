import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster } from "sonner";
import { Logo } from "@/components/brand";
import Landing from "@/pages/Landing";

const AppRoot = lazy(() => import("@/pages/AppRoot"));
const Stats = lazy(() => import("@/pages/Stats"));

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
          <Route path="/guardian" element={<AppRoot />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="*" element={<Landing />} />
        </Routes>
      </Suspense>
      <Toaster position="top-center" theme="dark" richColors toastOptions={{ className: "!rounded-2xl" }} />
    </BrowserRouter>
  );
}
