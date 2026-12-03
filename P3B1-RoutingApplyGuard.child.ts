// =============================================================================
// AICF V3 — P3-B1 — ROUTE-LEVEL GUARD SCENARIOS (ISOLATED CHILD PROCESS)
// =============================================================================
// This is NOT a test file (bun test never collects it — no *.test.ts name).
// The parent test (P3B1-RoutingApplyGuard.test.ts) spawns it with `bun`.
//
// WHY a child process: same reason as R28-WriteGuard — bun's mock.module is
// process-global; the counter mocks of LiteLLMConfigBuilder and
// LiteLLMAdminClient must never leak into the shared suite.
//
// P3-B1 coverage (mandate §7-B1, explicit mapping):
//   B1-T1  Read operation allowed: write=false dry-run → 200, real catalog.
//   B1-T2  Write without authorization blocked: write=true → 409 R-28
//          (byte-identical contract), zero side effects.
//   B1-T3  write=false does NOT authorize a writing op: syncViaAdminApi=true
//          with write=false → 409 ROUTING_SYNC_BLOCKED_R28, zero admin calls.
//   B1-T4  recreate does not bypass the guard: no token → 403
//          POOL_MUTATION_AUTH_NOT_CONFIGURED; wrong token → 403
//          POOL_MUTATION_UNAUTHORIZED; docker never invoked.
//   B1-T5  syncViaAdminApi does not bypass the guard even with a VALID
//          token (R-28 builder-divergence layer applies to the proxy DB).
//   B1-T6  Unauthorized access rejected BEFORE side effects: with zero
//          providers configured the guard (not the 400 provider gate)
//          answers; counters stay at zero.
//   B1-T7  Errors identify the cause WITHOUT revealing secrets: none of the
//          error bodies contain the test token or the app key value.
//   B1-T8  R-28 keeps its protections: write=true with a VALID mutation
//          token AND auth headers is STILL 409 ROUTING_CONFIG_WRITE_BLOCKED_R28.
//   B1-T9  Authorized recreate works: valid token → 200 + healthy (mocked).
//   GLOBAL zero fetch / yaml byte-identical / no backups.
//
// Hermetic (US$0): fetch stubbed and counted; admin client and write/recreate
// functions mocked; the REAL repo litellm-config.yaml is snapshotted.
// =============================================================================

import { mock } from 'bun:test'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { NextRequest } from 'next/server'

const RESULTS_PATH = process.env.P3B1_CHILD_RESULTS ?? '/tmp/p3b1-child-results.json'

let writeYamlCalls = 0
let recreateCalls = 0
let adminClientConstructions = 0
let adminSyncCalls = 0

const realBuilder = await import('@/lib/ai/LiteLLMConfigBuilder')

mock.module('@/lib/ai/LiteLLMConfigBuilder', () => ({
  ...realBuilder,
  writeRoutingYamlToDisk: async (yamlContent: string, yamlPath?: string) => {
    writeYamlCalls += 1
    return { written: yamlPath ?? 'litellm-config.yaml', backup: null }
  },
  recreateLiteLLMContainer: async () => {
    recreateCalls += 1
    return { stdout: '', healthy: true }
  },
}))

mock.module('@/lib/ai/LiteLLMAdminClient', () => {
  class LiteLLMAdminClientMock {
    constructor() { adminClientConstructions += 1 }
    async listDeployments() { return [] }
    async addDeployment() { return { success: true } }
    async deleteDeployment() { return { success: true } }
    async syncDeployments() {
      adminSyncCalls += 1
      return { added: [], removed: [], unchanged: 0 }
    }
  }
  return {
    LiteLLMAdminClient: LiteLLMAdminClientMock,
    getLiteLLMAdminClient: () => {
      adminClientConstructions += 1
      return new LiteLLMAdminClientMock()
    },
  }
})

const route = await import('@/app/api/providers/routing/apply/route')

interface Verdict { scenario: string; ok: boolean; error?: string; details?: unknown }
function check(v: Verdict[], scenario: string, name: string, cond: boolean, detail?: unknown) {
  if (!cond) v.push({ scenario, ok: false, error: `assertion failed: ${name}`, details: detail })
}

const { PROVIDER_DEFINITIONS } = await import('@/lib/ai/ProviderDefinitions')
const ALL_PROVIDER_ENV_KEYS = Array.from(new Set(PROVIDER_DEFINITIONS.flatMap(d => d.credentialEnvVars)))

const TEST_TOKEN = 'p3b1-route-test-token-a51f'
const TEST_APP_KEY = 'p3b1-route-app-key'

function setConfiguredProviders(configured: boolean) {
  for (const key of ALL_PROVIDER_ENV_KEYS) delete process.env[key]
  if (configured) process.env.GROQ_API_KEY = 'p3b1-groq-test-key'
  process.env.LITELLM_BASE_URL = 'http://litellm-p3b1-route.test'
  // FASE D (§6.1): la ruta exige autorización HTTP fail-closed para TODA solicitud.
  process.env.AICF_GENERATION_AUTH = 'p3b1-route-auth-token'
  process.env.LITELLM_API_KEY = TEST_APP_KEY
  delete process.env.AICF_POOL_MUTATION_AUTH
}

async function post(body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const req = new NextRequest('http://localhost:3000/api/providers/routing/apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-aicf-generation-auth': process.env.AICF_GENERATION_AUTH, ...(headers ?? {}) },
    body: JSON.stringify(body),
  })
  const res = await route.POST(req)
  const json = (await res.json()) as Record<string, unknown>
  return { status: res.status, body: json }
}

const fetchCalls: { count: number; urls: string[] } = { count: 0, urls: [] }

interface Counters { write: number; recreate: number; adminCtor: number; adminSync: number; fetch: number }
function counters(): Counters {
  return { write: writeYamlCalls, recreate: recreateCalls, adminCtor: adminClientConstructions, adminSync: adminSyncCalls, fetch: fetchCalls.count }
}
function assertZeroSideEffects(v: Verdict[], scenario: string, before: Counters) {
  const now = counters()
  check(v, scenario, 'writeRoutingYamlToDisk NO invocada', now.write - before.write === 0, { before: before.write, after: now.write })
  check(v, scenario, 'recreateLiteLLMContainer NO invocada', now.recreate - before.recreate === 0, { before: before.recreate, after: now.recreate })
  check(v, scenario, 'LiteLLMAdminClient NO construido', now.adminCtor - before.adminCtor === 0, { before: before.adminCtor, after: now.adminCtor })
  check(v, scenario, 'syncDeployments NO invocado', now.adminSync - before.adminSync === 0, { before: before.adminSync, after: now.adminSync })
  check(v, scenario, 'fetch global en CERO', now.fetch - before.fetch === 0, { before: before.fetch, after: now.fetch })
}

const SECRET_MARKERS = [TEST_TOKEN, TEST_APP_KEY, 'p3b1-groq-test-key']

function assertNoSecrets(v: Verdict[], scenario: string, body: Record<string, unknown>) {
  const text = JSON.stringify(body)
  for (const marker of SECRET_MARKERS) {
    check(v, scenario, `el cuerpo de error NO contiene el secreto "${marker.slice(0, 12)}…"`, !text.includes(marker), text.slice(0, 400))
  }
}

async function main() {
  const verdicts: Verdict[] = []
  const expectedScenarioIds = [
    'B1-T1-read-allowed-dry-run',
    'B1-T2-write-blocked-409-R28',
    'B1-T3-write-false-does-not-authorize-sync',
    'B1-T4-recreate-guarded-no-token-and-wrong-token',
    'B1-T5-sync-blocked-even-with-valid-token',
    'B1-T6-guard-precedes-provider-gate',
    'B1-T7-errors-identify-cause-without-secrets',
    'B1-T8-R28-write-still-blocked-with-valid-token',
    'B1-T9-authorized-recreate-executes',
    'GLOBAL-zero-side-effects-and-yaml-intact',
  ]

  const YAML_PATH = path.join(process.cwd(), 'litellm-config.yaml')
  const yamlBefore = fs.readFileSync(YAML_PATH, 'utf-8')
  const backupsBefore = fs.readdirSync(process.cwd()).filter(f => f.startsWith('litellm-config.yaml.backup-'))

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchCalls.count += 1
    fetchCalls.urls.push(String(url))
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  try {
    setConfiguredProviders(true)

    // B1-T1 — read allowed.
    {
      const scenario = 'B1-T1-read-allowed-dry-run'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: false })
      check(verdicts, scenario, 'HTTP 200 (lectura permitida)', status === 200, status)
      check(verdicts, scenario, 'ok === true', body.ok === true, body)
      check(verdicts, scenario, 'deploymentCount === 1 (groq real del catálogo)', body.deploymentCount === 1, body)
      check(verdicts, scenario, 'sin token de mutación requerido para leer', true)
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T2 — write blocked (R-28 contract).
    {
      const scenario = 'B1-T2-write-blocked-409-R28'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: true })
      check(verdicts, scenario, 'HTTP 409', status === 409, status)
      check(verdicts, scenario, 'code ROUTING_CONFIG_WRITE_BLOCKED_R28', body.code === 'ROUTING_CONFIG_WRITE_BLOCKED_R28', body)
      check(verdicts, scenario, 'ok === false', body.ok === false, body)
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T3 — write=false does NOT authorize sync (a real write).
    {
      const scenario = 'B1-T3-write-false-does-not-authorize-sync'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: false, syncViaAdminApi: true })
      check(verdicts, scenario, 'HTTP 409 (sync bloqueado)', status === 409, status)
      check(verdicts, scenario, 'code ROUTING_SYNC_BLOCKED_R28', body.code === 'ROUTING_SYNC_BLOCKED_R28', body)
      check(verdicts, scenario, 'ok === false', body.ok === false, body)
      check(verdicts, scenario, 'cliente admin NO construido', adminClientConstructions - c.adminCtor === 0)
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T4 — recreate guarded (no token / wrong token).
    {
      const scenario = 'B1-T4-recreate-guarded-no-token-and-wrong-token'
      const before = verdicts.length
      const c = counters()
      const { status: s1, body: b1 } = await post({ write: false, recreate: true })
      check(verdicts, scenario, 'sin token: HTTP 403', s1 === 403, s1)
      check(verdicts, scenario, 'sin token: code POOL_MUTATION_AUTH_NOT_CONFIGURED', b1.code === 'POOL_MUTATION_AUTH_NOT_CONFIGURED', b1)
      assertZeroSideEffects(verdicts, scenario, c)

      process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
      try {
        const c2 = counters()
        const { status: s2, body: b2 } = await post({ write: false, recreate: true }, { 'x-aicf-pool-mutation-auth': 'definitely-wrong-token' })
        check(verdicts, scenario, 'token inválido: HTTP 403', s2 === 403, s2)
        check(verdicts, scenario, 'token inválido: code POOL_MUTATION_UNAUTHORIZED', b2.code === 'POOL_MUTATION_UNAUTHORIZED', b2)
        assertZeroSideEffects(verdicts, scenario, c2)
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T5 — sync blocked even with a VALID token.
    {
      const scenario = 'B1-T5-sync-blocked-even-with-valid-token'
      const before = verdicts.length
      process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
      try {
        const c = counters()
        const { status, body } = await post({ write: false, syncViaAdminApi: true }, { 'x-aicf-pool-mutation-auth': TEST_TOKEN })
        check(verdicts, scenario, 'HTTP 409 (R-28 prevalece sobre el token)', status === 409, status)
        check(verdicts, scenario, 'code ROUTING_SYNC_BLOCKED_R28', body.code === 'ROUTING_SYNC_BLOCKED_R28', body)
        check(verdicts, scenario, 'syncDeployments NO invocado', adminSyncCalls - c.adminSync === 0)
        assertZeroSideEffects(verdicts, scenario, c)
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T6 — guard precedes the provider gate (zero providers → 403, not 400).
    {
      const scenario = 'B1-T6-guard-precedes-provider-gate'
      const before = verdicts.length
      setConfiguredProviders(false)
      const c = counters()
      const { status, body } = await post({ write: false, recreate: true })
      check(verdicts, scenario, 'HTTP 403 (guard ANTES del gate de proveedores, no 400)', status === 403, status)
      check(verdicts, scenario, 'code POOL_MUTATION_AUTH_NOT_CONFIGURED', body.code === 'POOL_MUTATION_AUTH_NOT_CONFIGURED', body)
      assertZeroSideEffects(verdicts, scenario, c)
      setConfiguredProviders(true)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T7 — errors identify the cause without secrets.
    {
      const scenario = 'B1-T7-errors-identify-cause-without-secrets'
      const before = verdicts.length
      const c = counters()
      const r1 = await post({ write: true })
      const r2 = await post({ write: false, recreate: true })
      process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
      let r3: { status: number; body: Record<string, unknown> }
      try {
        r3 = await post({ write: false, syncViaAdminApi: true }, { 'x-aicf-pool-mutation-auth': TEST_TOKEN })
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      check(verdicts, scenario, 'r1 identifica la causa (code presente)', typeof r1.body.code === 'string' && r1.body.code.length > 0, r1.body)
      check(verdicts, scenario, 'r2 identifica la causa (code presente)', typeof r2.body.code === 'string' && r2.body.code.length > 0, r2.body)
      check(verdicts, scenario, 'r3 identifica la causa (code presente)', typeof r3.body.code === 'string' && r3.body.code.length > 0, r3.body)
      assertNoSecrets(verdicts, scenario, r1.body)
      assertNoSecrets(verdicts, scenario, r2.body)
      assertNoSecrets(verdicts, scenario, r3.body)
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T8 — R-28 keeps its protections: valid token + headers do NOT unlock write.
    {
      const scenario = 'B1-T8-R28-write-still-blocked-with-valid-token'
      const before = verdicts.length
      process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
      try {
        const c = counters()
        const { status, body } = await post(
          { write: true, recreate: true, syncViaAdminApi: true },
          { 'x-aicf-pool-mutation-auth': TEST_TOKEN, Authorization: `Bearer ${TEST_APP_KEY}`, 'X-Admin-Override': 'true' },
        )
        check(verdicts, scenario, 'HTTP 409 (R-28 intacto)', status === 409, status)
        check(verdicts, scenario, 'code ROUTING_CONFIG_WRITE_BLOCKED_R28', body.code === 'ROUTING_CONFIG_WRITE_BLOCKED_R28', body)
        assertZeroSideEffects(verdicts, scenario, c)
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // B1-T9 — authorized recreate executes (mocked).
    {
      const scenario = 'B1-T9-authorized-recreate-executes'
      const before = verdicts.length
      process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
      try {
        const c = counters()
        const { status, body } = await post({ write: false, recreate: true }, { 'x-aicf-pool-mutation-auth': TEST_TOKEN })
        check(verdicts, scenario, 'HTTP 200 (mutación autorizada permitida)', status === 200, status)
        check(verdicts, scenario, 'ok === true', body.ok === true, body)
        check(verdicts, scenario, 'recreateLiteLLMContainer invocada exactamente 1 vez', recreateCalls - c.recreate === 1, { before: c.recreate, after: recreateCalls })
        check(verdicts, scenario, 'healthy presente', 'healthy' in body, body)
        check(verdicts, scenario, 'writeRoutingYamlToDisk en CERO (solo recreate)', writeYamlCalls - c.write === 0)
        check(verdicts, scenario, 'fetch en CERO (recreate mockeado)', fetchCalls.count - c.fetch === 0)
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // GLOBAL — zero network, yaml intact, no backups.
    {
      const scenario = 'GLOBAL-zero-side-effects-and-yaml-intact'
      const before = verdicts.length
      check(verdicts, scenario, 'writeRoutingYamlToDisk invocada 0 veces en TODA la suite', writeYamlCalls === 0, writeYamlCalls)
      check(verdicts, scenario, 'NINGÚN fetch en todo el proceso hijo', fetchCalls.count === 0, fetchCalls.urls)
      const yamlAfter = fs.readFileSync(YAML_PATH, 'utf-8')
      check(verdicts, scenario, 'litellm-config.yaml byte-idéntico', yamlAfter === yamlBefore)
      const backupsAfter = fs.readdirSync(process.cwd()).filter(f => f.startsWith('litellm-config.yaml.backup-'))
      check(verdicts, scenario, 'sin archivos backup nuevos', backupsAfter.length === backupsBefore.length, { before: backupsBefore, after: backupsAfter })
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }
  } finally {
    globalThis.fetch = originalFetch
    try {
      const yamlNow = fs.readFileSync(YAML_PATH, 'utf-8')
      if (yamlNow !== yamlBefore) fs.writeFileSync(YAML_PATH, yamlBefore, 'utf-8')
    } catch {}
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ verdicts, expectedScenarioIds }, null, 2))
  const failed = verdicts.filter(v => !v.ok)
  console.log(`P3B1-CHILD: ${verdicts.length - failed.length}/${verdicts.length} checks OK`)
  process.exit(failed.length > 0 ? 1 : 0)
}

await main()
