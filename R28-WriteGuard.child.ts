// =============================================================================
// AICF V3 — AICF-R28-CLOSURE-001 — R28 SCENARIOS (ISOLATED CHILD PROCESS)
// =============================================================================
// This is NOT a test file (bun test never collects it — no *.test.ts name).
// The parent test (R28-WriteGuard.test.ts) spawns it with `bun`.
//
// WHY a child process: bun's mock.module REGISTRIES ARE PROCESS-GLOBAL and
// leak across test files (verified in 5ER3/C9/C10). The R28 counter mocks of
// '@/lib/ai/LiteLLMConfigBuilder' (write/recreate functions) and
// '@/lib/ai/LiteLLMAdminClient' must never leak into the shared suite.
//
// R-28 coverage (mandate AICF-R28-CLOSURE-001 §7):
//   R28-T1  write=true → HTTP 409 + code ROUTING_CONFIG_WRITE_BLOCKED_R28 +
//           explanatory message; NO file written; NO mutating LiteLLM admin
//           API call; NO state modified. Truthy variants that the legacy
//           `if (write)` branch would have written ("true", 1, "false") are
//           blocked too — the guard uses the SAME truthiness trigger.
//   R28-T2  Early block: the guard runs BEFORE the 'No configured providers'
//           gate (409, not 400, with zero providers configured) and before
//           any filesystem write / docker recreate / admin sync. Explicit
//           detection: counters on writeRoutingYamlToDisk,
//           recreateLiteLLMContainer and the admin client, plus a byte-level
//           snapshot of litellm-config.yaml and backup-file listing.
//   R28-T3  write=false preserves the current behavior: 200 dry-run
//           (ok/deploymentCount/discoverySource, NO written/backup keys),
//           400 'No configured providers' preserved. P3-B1 UPDATE
//           (AICF-P3B1 §3.2/§7): the non-write MUTATION flags (recreate,
//           syncViaAdminApi) are NO LONGER unguarded — without a valid
//           mutation token both are blocked fail-closed BEFORE any side
//           effect (P3A-GAP-006 vías 2/3); with a VALID token recreate
//           executes (authorized mutation, mocked) while syncViaAdminApi
//           remains blocked by the R-28 builder-divergence layer (it
//           applies builder output to the proxy DB). Reads stay ungated.
//   R28-T4  Absent / falsy `write` ({}, {write:null}, {write:0},
//           {write:false}) keeps the previous semantics (200 dry-run).
//   R28-T5  No auth bypass and no extra capabilities: headers cannot bypass
//           the guard; write=false without credentials behaves as before;
//           the 409 body only carries {ok, code, error}.
//   R28-T6  Regression of the surrounding suites is run by the PARENT test
//           file (there is no pre-existing routing/apply suite — verified by
//           inspection; see TEST-REPORT).
//
// Hermetic (US$0): the admin client and the write/recreate functions are
// fully mocked (no docker, no LiteLLM contact, no provider inference);
// global fetch is stubbed and counted; the REAL repo litellm-config.yaml is
// snapshotted and defensively restored in `finally`.
// =============================================================================

import { mock } from 'bun:test'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { NextRequest } from 'next/server'

const RESULTS_PATH = process.env.R28_CHILD_RESULTS ?? '/tmp/r28-child-results.json'

// -----------------------------------------------------------------------------
// Defense counters — the write path must NEVER run in this suite.
// -----------------------------------------------------------------------------
let writeYamlCalls = 0
let recreateCalls = 0
let adminClientConstructions = 0
let adminSyncCalls = 0
const writeYamlArgs: Array<{ yaml: string; yamlPath?: string }> = []

// Real builder functions are PRESERVED (spread) so the dry-run behavior
// exercised by T3/T4 is the REAL catalog logic; ONLY the two side-effect
// functions are wrapped with counters.
const realBuilder = await import('@/lib/ai/LiteLLMConfigBuilder')

mock.module('@/lib/ai/LiteLLMConfigBuilder', () => ({
  ...realBuilder,
  writeRoutingYamlToDisk: async (yamlContent: string, yamlPath?: string) => {
    writeYamlCalls += 1
    writeYamlArgs.push({ yaml: yamlContent, yamlPath })
    return { written: yamlPath ?? 'litellm-config.yaml', backup: null }
  },
  recreateLiteLLMContainer: async () => {
    recreateCalls += 1
    return { stdout: '', healthy: false }
  },
}))

// LiteLLMAdminClient is dynamically imported by the route when
// syncViaAdminApi=true; the mock counts every construction/sync and never
// touches the network (no /model/info, /model/new, /model/delete fetches).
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

// Route imported AFTER the mocks are registered.
const route = await import('@/app/api/providers/routing/apply/route')

// -----------------------------------------------------------------------------
// Runner
// -----------------------------------------------------------------------------

interface Verdict { scenario: string; ok: boolean; error?: string; details?: unknown }

function check(v: Verdict[], scenario: string, name: string, cond: boolean, detail?: unknown) {
  if (!cond) v.push({ scenario, ok: false, error: `assertion failed: ${name}`, details: detail })
}

const { PROVIDER_DEFINITIONS } = await import('@/lib/ai/ProviderDefinitions')
const ALL_PROVIDER_ENV_KEYS = Array.from(new Set(PROVIDER_DEFINITIONS.flatMap(d => d.credentialEnvVars)))

function setConfiguredProviders(configured: boolean) {
  for (const key of ALL_PROVIDER_ENV_KEYS) delete process.env[key]
  if (configured) process.env.GROQ_API_KEY = 'r28-guard-test-key'
  process.env.LITELLM_BASE_URL = 'http://litellm-r28-guard.test'
  // FASE D (§6.1): la ruta exige autorización HTTP fail-closed para TODA solicitud.
  process.env.AICF_GENERATION_AUTH = 'r28-route-auth-token'
  process.env.LITELLM_API_KEY = 'r28-guard-test-key'
  // P3-B1: the mutation-auth token must be unset unless a scenario sets it
  // explicitly (defensive against inherited environment state).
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
  check(v, scenario, 'writeRoutingYamlToDisk NO invocada (filesystem de escritura en cero)', now.write - before.write === 0, { before: before.write, after: now.write })
  check(v, scenario, 'recreateLiteLLMContainer NO invocada (docker en cero)', now.recreate - before.recreate === 0, { before: before.recreate, after: now.recreate })
  check(v, scenario, 'LiteLLMAdminClient NO construido (API administrativa en cero)', now.adminCtor - before.adminCtor === 0, { before: before.adminCtor, after: now.adminCtor })
  check(v, scenario, 'syncDeployments NO invocado (mutación admin en cero)', now.adminSync - before.adminSync === 0, { before: before.adminSync, after: now.adminSync })
  check(v, scenario, 'fetch global en CERO (cero red)', now.fetch - before.fetch === 0, { before: before.fetch, after: now.fetch })
}

const CODE = 'ROUTING_CONFIG_WRITE_BLOCKED_R28'

function assertBlocked(v: Verdict[], scenario: string, status: number, body: Record<string, unknown>, before: Counters) {
  check(v, scenario, 'HTTP 409 (conflicto)', status === 409, status)
  check(v, scenario, `code estable '${CODE}'`, body.code === CODE, body)
  check(v, scenario, 'ok === false', body.ok === false, body)
  check(v, scenario, 'mensaje explica la causa (builder / callbacks / litellm-config.yaml)', typeof body.error === 'string' && body.error.includes('LiteLLMConfigBuilder') && body.error.includes('callbacks') && body.error.includes('litellm-config.yaml'), body.error)
  check(v, scenario, 'sin clave written (ningún archivo escrito)', !('written' in body), body)
  check(v, scenario, 'sin clave backup (ningún backup tomado)', !('backup' in body), body)
  assertZeroSideEffects(v, scenario, before)
}

async function main() {
  const verdicts: Verdict[] = []
  const expectedScenarioIds = [
    'T1-write-blocked-409',
    'T1b-write-blocked-all-side-effect-flags',
    'T1c-truthy-write-values-blocked',
    'T2-early-block-before-provider-check',
    'T3-write-false-preserved',
    'T3b-non-write-flags-preserved',
    'T3c-400-no-providers-preserved',
    'T4-param-absent-and-falsy-preserved',
    'T5-no-bypass-no-extra-capabilities',
    'GLOBAL-zero-write-path-and-yaml-intact',
  ]

  // litellm-config.yaml byte-level snapshot (defense-in-depth: even if the
  // mocks were bypassed, a real write would be detected and reverted).
  const YAML_PATH = path.join(process.cwd(), 'litellm-config.yaml')
  const yamlBefore = fs.readFileSync(YAML_PATH, 'utf-8')
  const backupsBefore = fs.readdirSync(process.cwd()).filter(f => f.startsWith('litellm-config.yaml.backup-'))

  // Fetch stub: counts contacts (must stay ZERO for every R28 scenario).
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchCalls.count += 1
    fetchCalls.urls.push(String(url))
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  try {
    setConfiguredProviders(true)

    // -------------------------------------------------------------------------
    // T1 — write=true (petición que hoy escribiría) → 409 explícito, cero efectos.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T1-write-blocked-409'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: true })
      assertBlocked(verdicts, scenario, status, body, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T1b — write=true CON TODOS los flags de efecto secundario → el guard
    // precede a recreate (docker) y a syncViaAdminApi (API administrativa).
    // -------------------------------------------------------------------------
    {
      const scenario = 'T1b-write-blocked-all-side-effect-flags'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: true, recreate: true, syncViaAdminApi: true, useDiscovery: false })
      assertBlocked(verdicts, scenario, status, body, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T1c — valores truthy que el `if (write)` legado TRATARÍA como escritura
    // ("true", 1, "false") → también bloqueados (sin ventana de escape).
    // -------------------------------------------------------------------------
    {
      const scenario = 'T1c-truthy-write-values-blocked'
      const before = verdicts.length
      for (const writeValue of ['true', 1, 'false'] as unknown[]) {
        const c = counters()
        const { status, body } = await post({ write: writeValue })
        assertBlocked(verdicts, scenario, status, body, c)
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T2 — bloqueo TEMPRANO: sin proveedores configurados el guard responde
    // 409 (no el 400 'No configured providers') → precede a cualquier otra
    // lógica, y con cero efectos secundarios detectados explícitamente.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T2-early-block-before-provider-check'
      const before = verdicts.length
      setConfiguredProviders(false)
      const c = counters()
      const { status, body } = await post({ write: true, recreate: true, syncViaAdminApi: true })
      check(verdicts, scenario, 'HTTP 409 (NO 400 del gate de proveedores)', status === 409, status)
      check(verdicts, scenario, `code estable '${CODE}'`, body.code === CODE, body)
      assertZeroSideEffects(verdicts, scenario, c)
      setConfiguredProviders(true)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T3 — write=false conserva el comportamiento: dry-run 200 con la forma
    // actual (ok/deploymentCount/discoverySource), SIN written/backup, sin
    // escrituras ni red. deploymentCount===1 (groq, catálogo REAL vía spread
    // del builder verdadero) demuestra que el cálculo conservado se ejecuta.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T3-write-false-preserved'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: false })
      check(verdicts, scenario, 'HTTP 200 (dry-run conservado)', status === 200, status)
      check(verdicts, scenario, 'ok === true', body.ok === true, body)
      check(verdicts, scenario, 'deploymentCount === 1 (groq, builder REAL)', body.deploymentCount === 1, body)
      check(verdicts, scenario, "discoverySource === 'bootstrap' (cache vacía)", body.discoverySource === 'bootstrap', body)
      check(verdicts, scenario, 'sin clave written', !('written' in body), body)
      check(verdicts, scenario, 'sin clave backup', !('backup' in body), body)
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T3b — P3-B1 (AICF-P3B1 §3.2/§7): los flags de mutación NO escritores
    // (recreate / syncViaAdminApi) ahora están protegidos por el guard común.
    // Parte 1: con write=false y SIN token ambos se bloquean fail-closed
    // (P3A-GAP-006 vías 2 y 3): cero docker, cero API administrativa, cero
    // red, respuesta de error con código estable.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T3b-non-write-flags-preserved'
      const before = verdicts.length
      const c = counters()
      const { status, body } = await post({ write: false, recreate: true, syncViaAdminApi: true })
      check(verdicts, scenario, 'HTTP 403/409 (mutación no autorizada bloqueada)', status === 403 || status === 409, status)
      check(verdicts, scenario, 'ok === false', body.ok === false, body)
      check(verdicts, scenario, 'code estable POOL_MUTATION_* (autorización fail-closed)', typeof body.code === 'string' && body.code.startsWith('POOL_MUTATION_'), body)
      check(verdicts, scenario, 'recreateLiteLLMContainer NO invocada (docker en cero)', recreateCalls - c.recreate === 0, { before: c.recreate, after: recreateCalls })
      check(verdicts, scenario, 'syncDeployments NO invocado (API administrativa en cero)', adminSyncCalls - c.adminSync === 0, { before: c.adminSync, after: adminSyncCalls })
      check(verdicts, scenario, 'sin clave written (nada se escribió)', !('written' in body), body)
      check(verdicts, scenario, 'writeRoutingYamlToDisk sigue en CERO', writeYamlCalls - c.write === 0, { before: c.write, after: writeYamlCalls })
      check(verdicts, scenario, 'fetch en CERO (sin red)', fetchCalls.count - c.fetch === 0, { before: c.fetch, after: fetchCalls.count })

      // Parte 2 — mutación AUTORIZADA: con AICF_POOL_MUTATION_AUTH configurado
      // y el token presente en la cabecera x-aicf-pool-mutation-auth, el
      // recreate se ejecuta (mockeado: cero docker real) y el dry-run sigue
      // funcionando → el guard no sobre-bloquea operaciones autorizadas.
      process.env.AICF_POOL_MUTATION_AUTH = 'r28-mutation-test-token'
      try {
        const c2 = counters()
        const { status: s2, body: b2 } = await post({ write: false, recreate: true }, { 'x-aicf-pool-mutation-auth': 'r28-mutation-test-token' })
        check(verdicts, scenario, 'autorizado: HTTP 200 (recreate permitido con token válido)', s2 === 200, s2)
        check(verdicts, scenario, 'autorizado: ok === true', b2.ok === true, b2)
        check(verdicts, scenario, 'autorizado: recreateLiteLLMContainer invocada exactamente 1 vez', recreateCalls - c2.recreate === 1, { before: c2.recreate, after: recreateCalls })
        check(verdicts, scenario, 'autorizado: healthy presente (resultado del recreate mockeado)', 'healthy' in b2, b2)
        check(verdicts, scenario, 'autorizado: sin clave written', !('written' in b2), b2)
        check(verdicts, scenario, 'autorizado: fetch en CERO (recreate mockeado)', fetchCalls.count - c2.fetch === 0, { before: c2.fetch, after: fetchCalls.count })

        // Parte 3 — syncViaAdminApi sigue bloqueado por la capa R-28 del
        // guard común AUN CON token válido: aplica salida del builder a la
        // DB del proxy (misma clase de divergencia que write=true).
        const c3 = counters()
        const { status: s3, body: b3 } = await post({ write: false, syncViaAdminApi: true }, { 'x-aicf-pool-mutation-auth': 'r28-mutation-test-token' })
        check(verdicts, scenario, 'sync con token válido: HTTP 409 (bloqueo R-28 del sync)', s3 === 409, s3)
        check(verdicts, scenario, 'sync con token válido: code ROUTING_SYNC_BLOCKED_R28', b3.code === 'ROUTING_SYNC_BLOCKED_R28', b3)
        check(verdicts, scenario, 'sync con token válido: syncDeployments NO invocado', adminSyncCalls - c3.adminSync === 0, { before: c3.adminSync, after: adminSyncCalls })
        check(verdicts, scenario, 'sync con token válido: cliente admin NO construido', adminClientConstructions - c3.adminCtor === 0, { before: c3.adminCtor, after: adminClientConstructions })
        check(verdicts, scenario, 'sync con token válido: fetch en CERO', fetchCalls.count - c3.fetch === 0, { before: c3.fetch, after: fetchCalls.count })
      } finally {
        delete process.env.AICF_POOL_MUTATION_AUTH
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T3c — el 400 'No configured providers' se conserva para write=false.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T3c-400-no-providers-preserved'
      const before = verdicts.length
      setConfiguredProviders(false)
      const c = counters()
      const { status, body } = await post({ write: false })
      check(verdicts, scenario, 'HTTP 400 (gate conservado)', status === 400, status)
      check(verdicts, scenario, "mensaje exacto 'No configured providers'", body.error === 'No configured providers', body)
      check(verdicts, scenario, 'ok === false', body.ok === false, body)
      assertZeroSideEffects(verdicts, scenario, c)
      setConfiguredProviders(true)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T4 — parámetro ausente o falsy conserva la semántica previa (200 dry-run,
    // nunca 409): {}, {useDiscovery:false}, {write:null}, {write:0}.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T4-param-absent-and-falsy-preserved'
      const before = verdicts.length
      for (const bodyValue of [{}, { useDiscovery: false }, { write: null }, { write: 0 }, { write: false, useDiscovery: true }] as unknown[]) {
        const c = counters()
        const { status, body } = await post(bodyValue)
        check(verdicts, scenario, `HTTP 200 (semántica previa) para ${JSON.stringify(bodyValue)}`, status === 200, status)
        check(verdicts, scenario, 'ok === true', body.ok === true, body)
        check(verdicts, scenario, 'sin clave written', !('written' in body), body)
        check(verdicts, scenario, 'writeRoutingYamlToDisk en CERO', writeYamlCalls - c.write === 0, { before: c.write, after: writeYamlCalls })
      }
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // T5 — sin bypass de autenticación y sin capacidades adicionales:
    //   - headers (Authorization / X-Confirm-Inference / X-Admin-Override) NO
    //     evaden el guard (el guard no es autenticación y no depende de ella);
    //   - write=false sin credenciales se comporta igual que antes (el guard
    //     no añade ningún gate de autenticación);
    //   - el cuerpo 409 solo porta {ok, code, error}: no otorga nada.
    // -------------------------------------------------------------------------
    {
      const scenario = 'T5-no-bypass-no-extra-capabilities'
      const before = verdicts.length
      const c = counters()
      const { status: s1, body: b1 } = await post({ write: true }, { Authorization: 'Bearer admin-token', 'X-Confirm-Inference': 'true', 'X-Admin-Override': 'true' })
      check(verdicts, scenario, 'headers NO evaden el guard → 409', s1 === 409, s1)
      check(verdicts, scenario, `code estable '${CODE}'`, b1.code === CODE, b1)
      const { status: s2, body: b2 } = await post({ write: true })
      check(verdicts, scenario, 'sin headers → mismo 409 (guard independiente de credenciales)', s2 === 409 && b2.code === CODE, { s2, code: b2.code })
      const allowed409Keys = new Set(['ok', 'code', 'error'])
      const extraKeys = Object.keys(b2).filter(k => !allowed409Keys.has(k))
      check(verdicts, scenario, 'el cuerpo 409 solo porta {ok, code, error} (no otorga capacidades)', extraKeys.length === 0, extraKeys)
      const { status: s3, body: b3 } = await post({ write: false })
      check(verdicts, scenario, 'write=false sin credenciales → 200 (sin gate nuevo)', s3 === 200 && b3.ok === true, { s3, ok: b3.ok })
      assertZeroSideEffects(verdicts, scenario, c)
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }

    // -------------------------------------------------------------------------
    // GLOBAL — en TODO el proceso hijo: la ruta de escritura JAMÁS se ejecutó,
    // litellm-config.yaml quedó byte-idéntico y no se creó ningún backup.
    // -------------------------------------------------------------------------
    {
      const scenario = 'GLOBAL-zero-write-path-and-yaml-intact'
      const before = verdicts.length
      check(verdicts, scenario, 'writeRoutingYamlToDisk invocada 0 veces en TODA la suite', writeYamlCalls === 0, { calls: writeYamlCalls, args: writeYamlArgs })
      check(verdicts, scenario, 'NINGÚN fetch en todo el proceso hijo (US$0, cero red)', fetchCalls.count === 0, fetchCalls.urls)
      const yamlAfter = fs.readFileSync(YAML_PATH, 'utf-8')
      check(verdicts, scenario, 'litellm-config.yaml byte-idéntico tras todas las peticiones', yamlAfter === yamlBefore)
      const backupsAfter = fs.readdirSync(process.cwd()).filter(f => f.startsWith('litellm-config.yaml.backup-'))
      check(verdicts, scenario, 'sin archivos backup nuevos', backupsAfter.length === backupsBefore.length, { before: backupsBefore, after: backupsAfter })
      if (verdicts.length === before) verdicts.push({ scenario, ok: true })
    }
  } finally {
    globalThis.fetch = originalFetch
    // Defensive restore: if a write slipped past the mocks, revert it so the
    // working tree stays pristine even on regression.
    try {
      const yamlNow = fs.readFileSync(YAML_PATH, 'utf-8')
      if (yamlNow !== yamlBefore) fs.writeFileSync(YAML_PATH, yamlBefore, 'utf-8')
    } catch {}
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ verdicts, expectedScenarioIds }, null, 2))
  const failed = verdicts.filter(v => !v.ok)
  console.log(`R28-CHILD: ${verdicts.length - failed.length}/${verdicts.length} checks OK`)
  process.exit(failed.length > 0 ? 1 : 0)
}

await main()
