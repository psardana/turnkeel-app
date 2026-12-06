import { useEffect, useState } from 'react';

/** The device's clock, which moves once a minute, so "Reported 4 min ago" stays true. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * How far the server's clock is ahead of the device's: the time an answer carries, less
 * the device's time when it arrived. A device whose clock is wrong still says "4 min
 * ago" and warns after 10 minutes by the server's clock.
 */
export function clockOffset(serverNow: string | undefined, receivedAt: number): number {
  if (serverNow === undefined || receivedAt === 0) return 0;
  const server = Date.parse(serverNow);
  return Number.isNaN(server) ? 0 : server - receivedAt;
}

/** The server's time now, as the device's clock moves on from the answer that carried it. */
export function useServerNow(serverNow: string | undefined, receivedAt: number): number {
  return useNow() + clockOffset(serverNow, receivedAt);
}
