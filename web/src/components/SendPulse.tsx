import type { DeliveryLook } from "../lib/delivery.ts";

/**
 * The pulse behind the messages (D3, D5, D6), from the chat's bottom-right corner. Sending: a small ring, repeating.
 * Sent: one large ring, about twice the reach. Waiting, queued, held: a slow, faint ring. Otherwise nothing. Takes no
 * pointer events; hidden under reduced motion (CSS). `id` restarts the ring for each new message.
 */
export function SendPulse({ pulse, id }: { pulse: DeliveryLook["pulse"]; id: string | null }) {
  if (!pulse) return null;
  return <div key={`${id}-${pulse}`} className={`wave ${pulse}`} aria-hidden="true" data-testid="wave"><i /></div>;
}
