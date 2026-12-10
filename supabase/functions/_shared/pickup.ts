// Where a customer collects an order. The kitchen's collection door is on Armadale Street; the Ravenscraig Road
// entrance is for deliveries to the kitchen, so customers are never sent there.
export const KITCHEN_PICKUP = "The kitchen, 3 Armadale Street, Woodstock, Cape Town";
export const KITCHEN_MAP = "https://maps.app.goo.gl/rrcpJo1tTcH55rXV7";

// An order collects from the kitchen unless it named somewhere else (the truck at an event). The kitchen's wording
// saved on older orders is replaced by today's, and only the kitchen has a map pin.
export function pickupOf(collectFrom: string | null | undefined): { place: string; map: string | null } {
  const named = (collectFrom ?? "").trim();
  if (named && !/^the (dark )?kitchen\b/i.test(named)) return { place: named, map: null };
  return { place: KITCHEN_PICKUP, map: KITCHEN_MAP };
}
