import type { ClientSession } from 'mongoose';
import { AppError } from '../../lib/errors';
import { AiCounter, AiCreditGrant } from '../../models/ai';
/**
 * Student credit rules.
 *  - One credit is charged for one saved provider reply. Free published hints, local policy replies, safety fallbacks, history reads
 *    and failed requests cost nothing.
 *  - Credits are counted per account per India calendar day, across every batch. Switching batch never resets or multiplies the count.
 *  - The daily cap is resolved from the batch of the problem being worked on: batch override, else the global default, plus active
 *    top-ups for that batch and for the student. A top-up adds extra credits every day until it expires.
 */
const minuteMs = 60_000;
const dayMs = 86_400_000;
const indiaOffset = 330 * minuteMs;
export const dayStart = (now = Date.now()) => new Date(Math.floor((now + indiaOffset) / dayMs) * dayMs - indiaOffset);
export const nextReset = (now = Date.now()) => new Date(+dayStart(now) + dayMs);
export const dayLabel = (now = Date.now()) => new Date(+dayStart(now) + indiaOffset).toISOString().slice(0, 10);
export const creditCounterId = (userId: string, now = Date.now()) => `success:${userId}:${dayMs}:${+dayStart(now)}`;
export const activeGrants = (now: Date) => ({ revokedAt: { $exists: false }, startsAt: { $lte: now }, expiresAt: { $gt: now } });
export interface CreditState {
  limit: number; used: number; remaining: number; baseDaily: number; baseSource: 'BATCH_OVERRIDE' | 'GLOBAL';
  batchTopUp: number; personalTopUp: number; resetsAt: string; topUpExpiresAt?: string; cost: 1;
}
export async function creditState(input: { userId: string; batchId: string; override?: number | null; globalDaily: number; now?: number }): Promise<CreditState> {
  const now = input.now ?? Date.now();
  const at = new Date(now);
  const [counter, grants] = await Promise.all([
    AiCounter.findById(creditCounterId(input.userId, now)).lean(),
    AiCreditGrant.find({ ...activeGrants(at), $or: [{ scope: 'USER', userId: input.userId }, { scope: 'BATCH', batchId: input.batchId }] }, 'scope credits expiresAt').lean(),
  ]);
  const sum = (scope: string) => grants.filter((grant) => grant.scope === scope).reduce((total, grant) => total + (grant.credits ?? 0), 0);
  const baseDaily = input.override ?? input.globalDaily;
  const batchTopUp = sum('BATCH');
  const personalTopUp = sum('USER');
  const limit = baseDaily + batchTopUp + personalTopUp;
  const used = counter?.requests ?? 0;
  const expiry = grants.map((grant) => +grant.expiresAt!).sort((a, b) => a - b)[0];
  return { limit, used, remaining: Math.max(0, limit - used), baseDaily, baseSource: input.override != null ? 'BATCH_OVERRIDE' : 'GLOBAL',
    batchTopUp, personalTopUp, resetsAt: nextReset(now).toISOString(), topUpExpiresAt: expiry ? new Date(expiry).toISOString() : undefined, cost: 1 };
}
export async function ensureCounter(userId: string, now: number) {
  try {
    await AiCounter.updateOne({ _id: creditCounterId(userId, now) }, { $setOnInsert: { requests: 0, tokens: 0, expiresAt: new Date(now + 2 * dayMs) } }, { upsert: true });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
  }
}
/** Takes one credit only while the counter is below the cap. A miss throws, which rolls back the surrounding transaction. */
export async function settleCredit(userId: string, limit: number, now: number, session?: ClientSession) {
  const result = await AiCounter.updateOne({ _id: creditCounterId(userId, now), requests: { $lt: limit } }, { $inc: { requests: 1 } }, { session });
  if (!result.matchedCount) throw new AppError(429, 'AI_LIMIT', 'You have used all of today’s credits.');
}
