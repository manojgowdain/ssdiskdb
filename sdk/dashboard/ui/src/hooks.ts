import { useEffect, useRef } from "react";

/** Calls `callback` every `ms` while `running`, always the latest callback. */
export function useInterval(callback: () => void, ms: number, running = true) {
  const latest = useRef(callback);
  useEffect(() => { latest.current = callback; });
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => latest.current(), ms);
    return () => window.clearInterval(timer);
  }, [ms, running]);
}
