import { useCallback, useEffect, useRef, useState } from "react";

export function usePoll<T>(fn: () => Promise<T>, deps: unknown[], ms = 8000) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const live = useRef(true);
  const run = useCallback(async () => {
    try {
      const v = await fn();
      if (live.current) {
        setData(v);
        setError(undefined);
      }
    } catch (e) {
      if (live.current) setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    live.current = true;
    void run();
    const t = setInterval(run, ms);
    return () => {
      live.current = false;
      clearInterval(t);
    };
  }, [run, ms]);
  return { data, error, refresh: run };
}

