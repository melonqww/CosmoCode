import { useEffect, useRef, useState } from "react";
import { TransferSpeedTracker, type TransferProgress, type TransferRate } from "./transferSpeed";

export function useTransferRates(transfers: TransferProgress[]) {
  const latest = useRef(transfers);
  latest.current = transfers;
  const [rates, setRates] = useState<Record<string, TransferRate>>({});
  const active=transfers.length>0;
  useEffect(() => {
    if(!active){setRates(current=>Object.keys(current).length?{}:current);return;}
    const tracker = new TransferSpeedTracker();
    const sample = () => setRates(tracker.update(latest.current, performance.now()));
    sample();
    const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return rates;
}
