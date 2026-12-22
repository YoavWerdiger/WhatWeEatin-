import type { Restaurant, SessionUser } from '../types';

// All participants see the same shuffled deck. Its order breaks exact ties.
export function quickWinner(deck: Restaurant[], players: SessionUser[], picks: Record<string,string>) {
  const counts = new Map(deck.map(r => [r.id, 0]));
  for (const player of players) {
    const id = picks[player.id];
    if (!counts.has(id)) return null;
    counts.set(id, counts.get(id)! + 1);
  }
  let winner: Restaurant | null = null;
  let best = 0;
  for (const restaurant of deck) {
    const votes = counts.get(restaurant.id)!;
    if (votes > best || (winner && votes === best && restaurant.rating > winner.rating)) {
      best = votes;
      winner = restaurant;
    }
  }
  return winner;
}
