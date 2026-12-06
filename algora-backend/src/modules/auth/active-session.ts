import { forbidden } from '../../lib/errors';
import { User } from '../../models';
import { newSessionId, signSession } from './session';
/**
 * One active session per account. Signing in stores a new session ID as the account's only active session in a single atomic
 * update and returns a token that carries it. Every protected request compares the token's ID with the stored one (requireAuth
 * reads the user from MongoDB on every request), so on every API replica the earlier browser or device is refused from the
 * moment this update has been written. Two sign-ins at the same moment both succeed, and the later write wins: still exactly one
 * active session. The account must still be ACTIVE at that moment (a suspension in between wins).
 */
export async function claimSession(userId: unknown): Promise<string> {
  const sid = newSessionId();
  const user = await User.findOneAndUpdate(
    { _id: userId, status: 'ACTIVE' },
    { $set: { activeSessionId: sid } },
    { returnDocument: 'after', projection: { sessionVersion: 1 } },
  ).lean<{ _id: unknown; sessionVersion?: number }>();
  if (!user) throw forbidden('Account not permitted', 'ACCOUNT_REVOKED');
  return signSession(String(user._id), user.sessionVersion ?? 0, sid);
}
/**
 * Sign out only the session that asks. If another browser has signed in since, this one is already replaced and nothing in the
 * database changes, so an old browser's sign-out can never end the newer session.
 */
export async function releaseSession(userId: string, sid: string | undefined): Promise<boolean> {
  if (!sid) return false;
  const r = await User.updateOne({ _id: userId, activeSessionId: sid }, { $set: { activeSessionId: null } });
  return r.modifiedCount > 0;
}
