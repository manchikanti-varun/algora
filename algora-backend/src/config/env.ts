import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  MONGODB_URI: z.string().trim().regex(/^mongodb(?:\+srv)?:\/\/\S+$/, 'must be a MongoDB connection URI'),
  GOOGLE_CLIENT_ID: z.string().trim().min(1),
  // Missing or malformed => the process refuses to start (fail secure).
  SUPER_ADMIN_EMAIL: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.string().email()),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  /** Previous secret, accepted for verification only, so the secret can be rotated without signing everyone out. */
  SESSION_SECRET_PREVIOUS: z.string().min(32).optional().or(z.literal('').transform(() => undefined)),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  FRONTEND_URL: z.string().url(),
  /**
   * Optional further sites of the same frontend, comma separated (role sites: trainer.codeedge.tech, admin.codeedge.tech).
   * Each one is accepted exactly like FRONTEND_URL by CORS and the origin and CSRF checks.
   */
  FRONTEND_EXTRA_URLS: z.string().trim().optional().transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []))
    .pipe(z.array(z.string().url())),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  LOAD_TEST_EXTERNAL_API_URL: z.string().trim().url().optional().or(z.literal('').transform(() => undefined)),
});

/**
 * Access bases that activate real providers. The first five are upstream authorizations. STUDENT_CONSENT records that each
 * synchronized student consented, inside CodeEdge, to CodeEdge reading their own public LeetCode profile; it makes no claim that
 * LeetCode authorized the access. NONE keeps every real provider inactive.
 */
export const EXTERNAL_BASES = ['TERMS', 'WRITTEN_PERMISSION', 'LICENSED_THIRD_PARTY', 'INSTITUTIONAL', 'COMMERCIAL'] as const;
export const ACCESS_BASES = ['NONE', ...EXTERNAL_BASES, 'STUDENT_CONSENT'] as const;
const integrationSchema = z.object({
  LEETCODE_SYNC_ENABLED: bool,
  /** Run the background scheduler in this process. Set false on API replicas when a separate worker service runs it. */
  LEETCODE_SCHEDULER_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  /** Automatic synchronization interval in bootcamp hours, measured from each student's last SUCCESSFUL sync. */
  LEETCODE_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(5).default(30),
  /**
   * THE production activation safeguard (the only one). It is not a LeetCode credential: the GraphQL endpoint needs none.
   * It records the basis on which CodeEdge may read a student's public submissions: an upstream authorization, or the
   * student's own recorded consent (STUDENT_CONSENT), which claims no LeetCode permission. NONE keeps every real provider
   * inactive. Internal risk acceptance is not upstream authorization and is not a value.
   */
  LEETCODE_ACCESS_BASIS: z.string().trim().toUpperCase().pipe(z.enum([...ACCESS_BASES], {
    error: (i) => i.input === 'OWN_RISK' ? 'OWN_RISK is not accepted: internal risk acceptance is not upstream authorization' : `must be one of ${ACCESS_BASES.join(', ')}`,
  })).optional(),
  /**
   * The providers that may serve requests, in preferred order. This is the ONLY per-provider switch: a provider not listed here
   * is disabled. Admins may reorder or disable at runtime; they can never enable one that is not listed.
   */
  LEETCODE_PROVIDER_PRIORITY: z.string().trim().default('direct')
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(['direct', 'alfa', 'leetcode-query', 'mock'])).min(1)),
  LEETCODE_ALFA_BASE_URL: z.string().trim().url().refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
  }, 'Must be an HTTPS URL without credentials, query, or fragment').optional().or(z.literal('').transform(() => undefined)),
  LEETCODE_ALFA_CACHE_SEC: z.coerce.number().int().min(0).max(3600).default(300),
  LEETCODE_QUERY_MODE: z.enum(['accepted', 'all-status']).default('accepted'),
  /** Ceilings. Shared LeetCode upstream budget (all providers together) and per-provider budgets. Admin settings can only lower them. */
  LEETCODE_GLOBAL_RATE_PER_MIN: z.coerce.number().int().min(1).max(600).default(10),
  LEETCODE_DIRECT_RATE_PER_MIN: z.coerce.number().int().min(1).max(600).optional(),
  LEETCODE_ALFA_RATE_PER_MIN: z.coerce.number().int().min(1).max(600).default(2),
  LEETCODE_QUERY_RATE_PER_MIN: z.coerce.number().int().min(1).max(600).optional(),
  /** Manual update cooldown per student, measured from their last manual request. Not shared with automatic attempts. */
  LEETCODE_STUDENT_COOLDOWN_SEC: z.coerce.number().int().min(10).default(600),
  LEETCODE_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
  LEETCODE_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
  LEETCODE_PROVIDER_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(50).default(5),
  LEETCODE_PROVIDER_RECOVERY_INTERVAL_SEC: z.coerce.number().int().min(10).max(3600).default(120),
  /** Extra providers tried after the first one fails for a provider-specific reason. */
  LEETCODE_MAX_FAILOVER: z.coerce.number().int().min(0).max(5).default(1),
  /** A consenting account used only for admin-triggered health checks. */
  LEETCODE_HEALTHCHECK_USERNAME: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  LEETCODE_CONTACT: z.string().trim().max(120).optional(),
  /** Bootcamp hours, e.g. "09:30-16:30". Outside this window only the reduced-frequency sweep runs. */
  LEETCODE_BOOTCAMP_HOURS: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/).refine((hours) => hours.slice(0, 5) < hours.slice(6), 'Start must precede end').default('09:30-16:30'),
  LEETCODE_BOOTCAMP_DAYS: z.string().regex(/^[0-6](,[0-6])*$/).default('1,2,3,4,5'),
  LEETCODE_TZ_OFFSET_MIN: z.coerce.number().int().min(-720).max(840).default(330),
  /** Optional term dates for the default calendar. Outside them only the reduced off-hours sweep runs. Per-batch overrides exist. */
  LEETCODE_BOOTCAMP_START: z.coerce.date().optional(),
  LEETCODE_BOOTCAMP_END: z.coerce.date().optional(),
});

const parsed = schema
  .superRefine((v, ctx) => {
    // Unfilled template values (any environment): name every one so the fix is obvious.
    for (const [k, val] of Object.keys(v).map((key) => [key, process.env[key]] as const)) if (typeof val === 'string' && val.includes('REPLACE_WITH_')) ctx.addIssue({ code: 'custom', path: [k], message: 'still contains a REPLACE_WITH_ placeholder' });
    const prod = v.NODE_ENV === 'production';
    if (prod) {
      if (!v.FRONTEND_URL.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['FRONTEND_URL'], message: 'must be an https:// URL in production' });
      if (v.FRONTEND_EXTRA_URLS.some((u) => !u.startsWith('https://'))) ctx.addIssue({ code: 'custom', path: ['FRONTEND_EXTRA_URLS'], message: 'every URL must be https:// in production' });
      if (/^(.)\1+$/.test(v.SESSION_SECRET) || /change|secret|example|password/i.test(v.SESSION_SECRET)) ctx.addIssue({ code: 'custom', path: ['SESSION_SECRET'], message: 'looks like a placeholder; generate one with: openssl rand -base64 48' });
      if (/localhost|127\.0\.0\.1/.test(v.MONGODB_URI) && process.env.ALLOW_LOCAL_MONGODB !== 'true') ctx.addIssue({ code: 'custom', path: ['MONGODB_URI'], message: 'points at localhost in production' });
      if (v.SESSION_SECRET_PREVIOUS && v.SESSION_SECRET_PREVIOUS === v.SESSION_SECRET) ctx.addIssue({ code: 'custom', path: ['SESSION_SECRET_PREVIOUS'], message: 'must differ from SESSION_SECRET' });
    }
  })
  .safeParse(process.env);
if (!parsed.success) {
  // Never print values, only which keys are wrong.
  const keys = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'invalid environment configuration', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }) + '\n');
  console.error(`Invalid environment configuration:\n  ${keys}`);
  throw new Error('Invalid environment configuration');
}

export type AccessBasis = (typeof ACCESS_BASES)[number];

type IntegrationKey = keyof typeof integrationSchema.shape;
const integrationInput = Object.fromEntries(Object.keys(integrationSchema.shape).flatMap((key) => {
  const value = process.env[key]?.trim();
  return value ? [[key, value]] : [];
}));
const issues: Partial<Record<IntegrationKey, string>> = {};
for (const key of Object.keys(integrationSchema.shape) as IntegrationKey[]) {
  const value = integrationInput[key];
  if (value?.includes('REPLACE_WITH_')) {
    issues[key] = 'contains an unfilled template placeholder';
  } else {
    const result = integrationSchema.shape[key].safeParse(value);
    if (!result.success) issues[key] = result.error.issues.map((issue) => issue.message).join('; ');
  }
  if (issues[key]) delete integrationInput[key];
}
const integration = integrationSchema.parse(integrationInput);
if (integration.LEETCODE_BOOTCAMP_START && integration.LEETCODE_BOOTCAMP_END &&
  integration.LEETCODE_BOOTCAMP_START > integration.LEETCODE_BOOTCAMP_END) {
  issues.LEETCODE_BOOTCAMP_END = 'must be on or after LEETCODE_BOOTCAMP_START';
}
export const leetcodeConfigIssues = issues;

const leetcode = integration;
export const env = {
  ...parsed.data,
  ...leetcode,
  FRONTEND_ORIGIN: new URL(parsed.data.FRONTEND_URL).origin,
  /** Every site of the frontend that may call the API with credentials: FRONTEND_URL first, then FRONTEND_EXTRA_URLS. */
  FRONTEND_ORIGINS: [...new Set([parsed.data.FRONTEND_URL, ...parsed.data.FRONTEND_EXTRA_URLS].map((u) => new URL(u).origin))],
  isProd: parsed.data.NODE_ENV === 'production',
  LEETCODE_ACCESS_BASIS: (leetcode.LEETCODE_ACCESS_BASIS ?? 'NONE') as AccessBasis,
};
