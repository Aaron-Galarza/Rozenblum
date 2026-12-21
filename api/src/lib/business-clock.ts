import { env } from "../config/env.js";

/** Business time only; never changes Node's clock, tokens or database driver timeouts. */
let testClock: (() => number) | undefined;

export function businessNow(): number {
  return testClock ? testClock() : Date.now();
}

export function setBusinessClockForTests(clock?: () => number): void {
  if (!env.isTest) throw new Error("The business clock can only be overridden in tests.");
  testClock = clock;
}
