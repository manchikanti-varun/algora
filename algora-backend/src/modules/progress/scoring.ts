import { z } from 'zod';
import { createMemo } from '../../lib/memo';
import { Setting } from '../../models';

export const scoringSchema = z.object({ EASY: z.number().int().min(0).max(1000), MEDIUM: z.number().int().min(0).max(1000), HARD: z.number().int().min(0).max(1000) }).strict();
export type Scoring = z.infer<typeof scoringSchema>;
export const DEFAULT_SCORING: Scoring = { EASY: 10, MEDIUM: 20, HARD: 30 };

/** Scoring changes rarely; a change on another replica is picked up within SCORING_TTL_MS. */
const SCORING_TTL_MS = 30_000;
const memo = createMemo<Scoring>(SCORING_TTL_MS, 1);
export const clearScoringCache = () => memo.clear();
export function getScoring(): Promise<Scoring> {
  return memo.get('scoring', async () => {
    const s = await Setting.findById('scoring').lean();
    const p = scoringSchema.safeParse(s?.value);
    return p.success ? p.data : DEFAULT_SCORING;
  });
}
