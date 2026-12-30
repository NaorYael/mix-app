import { camelotDistance } from './analysis/key-detection';
import { normalizeBpm, suggestSetBpm } from './dj-plan';
import { TrackAnalysis } from './set-mix.model';

interface Candidate {
  index: number;
  bpm: number;
  camelot: string | null;
}

/**
 * Cost of playing `b` right after `a`: tempo jumps (in percent), key clashes
 * beyond one Camelot step, and a small penalty for slowing down, since sets
 * usually build energy.
 */
export function transitionCost(a: Candidate, b: Candidate): number {
  const tempoChange = (b.bpm / a.bpm - 1) * 100;
  const tempoCost =
    Math.abs(tempoChange) + (tempoChange < 0 ? 0.5 * -tempoChange : 0);
  const keyCost =
    a.camelot && b.camelot
      ? 3 * Math.max(0, camelotDistance(a.camelot, b.camelot) - 1)
      : 2;
  return tempoCost + keyCost;
}

function pathCost(path: Candidate[]): number {
  let cost = 0;
  for (let i = 1; i < path.length; i++) {
    cost += transitionCost(path[i - 1], path[i]);
  }
  return cost;
}

/**
 * Suggests a play order: starts with the slowest track, then picks the
 * closest tempo and most compatible key each step, and finally untangles the
 * order by reversing stretches that make it cheaper (2-opt).
 * Tracks without a tempo keep their relative order at the end.
 * Returns indices into `analyses`.
 */
export function autoOrder(
  analyses: (TrackAnalysis | null | undefined)[],
): number[] {
  const reference = suggestSetBpm(analyses);
  const known: Candidate[] = [];
  const unknown: number[] = [];

  analyses.forEach((a, index) => {
    if (a?.bpm != null && reference) {
      known.push({
        index,
        bpm: normalizeBpm(a.bpm, reference),
        camelot: a.camelot,
      });
    } else {
      unknown.push(index);
    }
  });

  if (known.length <= 2) {
    return [
      ...known.sort((a, b) => a.bpm - b.bpm).map((c) => c.index),
      ...unknown,
    ];
  }

  const remaining = [...known].sort(
    (a, b) => a.bpm - b.bpm || a.index - b.index,
  );
  const path = [remaining.shift() as Candidate];
  while (remaining.length > 0) {
    const last = path[path.length - 1];
    let bestAt = 0;
    for (let i = 1; i < remaining.length; i++) {
      if (
        transitionCost(last, remaining[i]) <
        transitionCost(last, remaining[bestAt])
      ) {
        bestAt = i;
      }
    }
    path.push(remaining.splice(bestAt, 1)[0]);
  }

  // 2-opt, keeping the opening track in place.
  let improved = true;
  for (let round = 0; improved && round < 50; round++) {
    improved = false;
    for (let i = 1; i < path.length - 1; i++) {
      for (let k = i + 1; k < path.length; k++) {
        const candidate = [
          ...path.slice(0, i),
          ...path.slice(i, k + 1).reverse(),
          ...path.slice(k + 1),
        ];
        if (pathCost(candidate) + 1e-9 < pathCost(path)) {
          path.splice(0, path.length, ...candidate);
          improved = true;
        }
      }
    }
  }

  return [...path.map((c) => c.index), ...unknown];
}
