# Railway deployment and LeetCode configuration

## Railway service

| Setting | Value |
| --- | --- |
| Root directory | `/algora-backend` |
| Config file path | `/algora-backend/railway.json` |
| Builder | Railpack, Node 22 from `.nvmrc` |
| Build command | `npm run build` |
| Start command | `npm start` |
| Watch path | `/algora-backend/**` |
| Healthcheck | `/ready`, timeout 60 s |
| Restart | On failure, maximum 5 retries |

Railway's legacy config-file support is scheduled to end on December 1, 2026. Keep the same build, deploy and healthcheck settings on the service itself so they survive the cutoff. [Railway config reference](https://docs.railway.com/config-as-code/reference)

After a deploy, `GET /ready` must return `{"ready":true,"db":"up","startup":"done"}`.

## Isolated capacity testing

The Super Admin → LeetCode integration → Capacity test page supports an external, load-balanced target only when all
staging checks pass. Never enable this on production. Before enabling it, verify the Railway staging service uses a
separate Atlas test database and set:

```dotenv
LEETCODE_SYNC_ENABLED=false
LOAD_TEST_DATABASE_ISOLATED=true
LOAD_TEST_EXTERNAL_API_URL=https://<this-staging-api-service-domain>/api/v1
```

Railway must provide `RAILWAY_ENVIRONMENT_NAME` containing `staging`, `RAILWAY_PUBLIC_DOMAIN` matching the target
hostname, and `RAILWAY_REPLICA_ID`. The external mode rejects other environments, unapproved hosts, redirects, enabled
LeetCode sync, or a missing isolated-database flag. The API runner creates synthetic students and one temporary
course/chapter/problem set for each run, sends signed student reads through the public URL, and removes only that
run's records. The test data shape is intentionally small; it does not represent a production course catalog.

Run matched stages at 160, 200, 250, and 300 students. External runs use the same fixed warm-up: 10 synthetic students
browse for 30 seconds, then the remaining students ramp at up to 5 arrivals/second. For 300, select a 15-minute
steady-state hold after all 300 are active; the full run lasts up to 16 minutes 30 seconds. Compare one and two
Singapore replicas on the same commit, staging database, and settings. The existing browsing journey, 5–20 second
page pauses, 20–40 second session pauses, and 20-requests/second cap are unchanged. Two consecutive 5-second samples
over 2-second p95 or 5% errors stop the run; requests time out after 8 seconds. These are safety guardrails, not a
latency SLA. Timeouts and network errors count as failures. The summary also reports rate-cap wait
(`rateCapWaitP95Ms`, `rateCapWaitMaxMs`, `rateCapDelayedRequests`); cap wait is not part of route latency.

Each test request carries its run ID. Search Railway logs by `loadTestRunId` and group the matching `request` events
by `railwayReplicaId`; the run summary also reports counts from `x-railway-replica-id` response headers. A missing
replica ID is counted as `unknown` and means distribution could not be verified. The run metrics separately report
whether full concurrency was reached and how long it was held.

## Environment variables

Core (keep existing secret values):

```dotenv
NODE_ENV=production
MONGODB_URI=<Atlas URI>
GOOGLE_CLIENT_ID=<Google Web OAuth client ID>
SUPER_ADMIN_EMAIL=<Super Admin email>
SESSION_SECRET=<random, at least 32 characters>
# SESSION_SECRET_PREVIOUS=<old secret, only while rotating>
FRONTEND_URL=https://algora-one-wine.vercel.app
TRUST_PROXY_HOPS=1
LOG_LEVEL=info
```

LeetCode (sync requested, but inactive until access is authorised):

```dotenv
LEETCODE_SYNC_ENABLED=true
LEETCODE_SCHEDULER_ENABLED=true
LEETCODE_PROVIDER_PRIORITY=direct
LEETCODE_ACCESS_BASIS=NONE
LEETCODE_HEALTHCHECK_USERNAME=<your own consenting LeetCode username>
LEETCODE_QUERY_MODE=accepted
LEETCODE_GLOBAL_RATE_PER_MIN=10
LEETCODE_DIRECT_RATE_PER_MIN=10
LEETCODE_QUERY_RATE_PER_MIN=10
LEETCODE_STUDENT_COOLDOWN_SEC=600
LEETCODE_CONCURRENCY=2
LEETCODE_SYNC_INTERVAL_MINUTES=30
LEETCODE_PROVIDER_TIMEOUT_MS=10000
LEETCODE_PROVIDER_FAILURE_THRESHOLD=5
LEETCODE_PROVIDER_RECOVERY_INTERVAL_SEC=120
LEETCODE_MAX_FAILOVER=1
LEETCODE_BOOTCAMP_HOURS=09:30-16:30
LEETCODE_BOOTCAMP_DAYS=1,2,3,4,5
LEETCODE_TZ_OFFSET_MIN=330
LEETCODE_BOOTCAMP_START=2026-12-07
LEETCODE_BOOTCAMP_END=2026-12-11
```

Remove if present (no longer read): `LEETCODE_ACCESS_REF`, `LEETCODE_PERMISSION_REF`, `LEETCODE_ALFA_PERMISSION_REF`, `LEETCODE_DIRECT_ENABLED`, `LEETCODE_QUERY_ENABLED`, `LEETCODE_ALFA_ENABLED`, `LEETCODE_MOCK_ENABLED`. Provider enablement is now `LEETCODE_PROVIDER_PRIORITY` alone. Also unnecessary while Alfa is off: `LEETCODE_ALFA_BASE_URL`, `LEETCODE_ALFA_CACHE_SEC`, `LEETCODE_ALFA_RATE_PER_MIN`.

Vercel needs `BACKEND_URL=https://<railway-domain>` (read at build time) and `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.

## Access and activation

`LEETCODE_ACCESS_BASIS` is the single production activation safeguard. It is not a LeetCode credential (the GraphQL endpoint needs none); it records the basis on which Algora may read a student's public submissions. No reference document variable is required.

| `LEETCODE_ACCESS_BASIS` | Real providers |
| --- | --- |
| `NONE` (default) | Inactive: "Awaiting activation" |
| `TERMS`, `WRITTEN_PERMISSION`, `LICENSED_THIRD_PARTY`, `INSTITUTIONAL`, `COMMERCIAL` | Active (an upstream authorization is recorded) |
| `STUDENT_CONSENT` | Active: each synchronized student consented inside Algora to reading their own public profile. No LeetCode permission is claimed. |
| `OWN_RISK` or anything else | Rejected as invalid; providers stay inactive. Internal risk acceptance is not upstream authorization. |

A provider runs only when `LEETCODE_SYNC_ENABLED=true`, it is listed in `LEETCODE_PROVIDER_PRIORITY`, the basis is set, MongoDB supports transactions (Atlas does) and the Super Admin has not paused or disabled it. That list is the only per-provider switch; there are no per-provider enable booleans. The basis is read at startup. The backend always starts; when any condition fails, the Super Admin page shows the exact reason and students see "Synchronization unavailable".

Activation:

```dotenv
LEETCODE_ACCESS_BASIS=<the basis that actually applies>
LEETCODE_PROVIDER_PRIORITY=direct
```

Then in Super Admin → LeetCode integration: if the provider shows **Disabled by the Super Admin**, press **Enable**. **Run health check** once. `OK` or `EMPTY_WINDOW` means Railway can reach LeetCode. `SKIPPED_NO_ACCESS_BASIS` means the basis is still NONE; `SKIPPED_DISABLED_BY_ADMIN` means it is switched off in the dashboard; `UPSTREAM_ACCESS_DENIED` or `UPSTREAM_RATE_LIMITED` means LeetCode or Cloudflare is refusing Railway's requests; synchronization pauses itself and must not be forced.

## Problem catalog

The problem library searches a local, version-controlled dataset (`data/leetcode/`) in MongoDB. It never calls
LeetCode or GitHub, and it keeps working while LeetCode synchronization is paused or unavailable.

```bash
cd algora-backend
npm run catalog:validate                      # checksum, duplicates, URLs, counts
MONGODB_URI=<uri> npm run catalog:import:dry-run
MONGODB_URI=<uri> npm run catalog:import     # idempotent bulk upsert
```

Run the import once against a new deployment, and again after updating `data/leetcode/` in the repository. It only
inserts or refreshes catalog metadata: chapter assignments, custom problems and submission evidence are untouched,
and catalog rows missing from a newer dataset are never deleted. See `data/leetcode/SOURCE.md` for provenance and
the update workflow.

## Synchronization behaviour

- `LEETCODE_SCHEDULER_ENABLED=true` runs both the scheduler and the queue worker. Keep it on: manual updates also go through the queue. With several API replicas, set it to `false` on the replicas and run `npm run start:worker` as one extra service.
- Automatic sync: 30 minutes after each student's last successful sync, only inside the bootcamp hours, days and term.
- Manual sync: once per 600 s per student, at any time (not limited by bootcamp hours or dates). A manual success resets the automatic timer.
- Every request, from any provider, retry or health check, counts against one shared budget (`LEETCODE_GLOBAL_RATE_PER_MIN`). When demand exceeds it, jobs wait in the queue and students see "Update queued" or "Update delayed".
- HTTP 429, access-denied and Cloudflare challenges pause every provider that depends on LeetCode; Algora does not fail over around them.
- Super Admin runtime settings can pause, disable a provider, or lower limits. They never raise a value above the environment. The settings tab shows where each effective value comes from; **Reset to defaults** returns to the environment values.

## Rollback

- Immediate stop: Super Admin → **Pause synchronization**.
- Configuration stop: `LEETCODE_SYNC_ENABLED=false`.
- Code rollback: redeploy the previous Railway release. New collections and fields are ignored by older code; do not delete `solve_evidence`.
