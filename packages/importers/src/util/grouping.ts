// Suggest which sources of an import are the same person's successive devices (docs/adr/0015).
// Sources that follow each other without (much) overlap chain into one group; sources that record
// at the same time as a group start their own.

export interface GroupInput {
  key: string;
  label: string;
  points: number;
  /** Days with points (UTC day numbers). */
  days: Set<number>;
}

export interface SuggestedGroup {
  id: string;
  members: GroupInput[];
}

/** Overlap allowed when chaining: a hand-off day or two, or 2% of the source's days. */
export const overlapTolerance = (days: number): number => Math.max(2, Math.round(days * 0.02));

export function suggestGroups(sources: GroupInput[]): SuggestedGroup[] {
  const withDays = sources.filter((s) => s.days.size > 0);
  const sorted = withDays
    .map((s) => ({ s, first: Math.min(...s.days), last: Math.max(...s.days) }))
    .sort((a, b) => a.first - b.first || b.s.points - a.s.points);
  const groups: { members: GroupInput[]; days: Set<number>; last: number }[] = [];
  for (const { s, first, last } of sorted) {
    const tol = overlapTolerance(s.days.size);
    let best: (typeof groups)[number] | null = null;
    for (const g of groups) {
      if (g.last > first + tol) continue; // still recording well after this source starts
      let overlap = 0;
      for (const d of s.days) if (g.days.has(d) && ++overlap > tol) break;
      if (overlap <= tol && (!best || g.last > best.last)) best = g;
    }
    if (!best) {
      best = { members: [], days: new Set(), last: 0 };
      groups.push(best);
    }
    best.members.push(s);
    for (const d of s.days) best.days.add(d);
    best.last = Math.max(best.last, last);
  }
  return groups.map((g, i) => ({ id: `g${i + 1}`, members: g.members }));
}

/** Compress a set of day numbers into [first, last] runs. */
export function dayRuns(days: Set<number>): [number, number][] {
  const sorted = [...days].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && d === last[1] + 1) last[1] = d;
    else runs.push([d, d]);
  }
  return runs;
}
