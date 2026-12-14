/** Reciprocal rank fusion. Ranks are 1-based. Relationship hits are weighted so a structured fact stays ahead of a single lexical hit. */
export const RRF_K = 60;
export const RRF_RELATIONSHIP_WEIGHT = 4;

export interface RankedList {
  ids: string[];
  weight?: number;
}

export function fuseRrf(lists: RankedList[], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const weight = list.weight ?? 1;
    list.ids.forEach((id, index) => {
      if (!id) return;
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + index + 1));
    });
  }
  return scores;
}
