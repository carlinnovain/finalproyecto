// =============================================================================
// AICF V3 — WP1 (GAP-05) — FREE_ONLY ROUTING GUARD (two-factor, fail-closed)
// =============================================================================
// Mandate AICF-WP1-P0-SAFETY §3/§4/§6.C + §9 (pruebas FREE_ONLY).
// Offline, hermetic, US$0: fictitious pools + the REAL versioned catalog +
// fixture YAML files. NO providers, NO inference, NO probing.
//
// F4 (2026-11-10): the guard gained the FORMAL approval document
// (src/lib/ai/free-only-approval.json) — the effective allowlist is the
// intersection AICF_FREE_ONLY_PROVIDERS ∩ approval ∩ catalog evidence.
// F4.1 (2026-11-10): groq joined the approved pool (verified HTTP 200;
// free tier 14,400 req/day) — F9/F13 pin the three-deployment pool.
// F4.2 (2026-11-10): F9 pins the F4.2 model strings (groq/openai/gpt-oss-20b
// order 1, gemini/gemini-3.6-flash order 2) — the guard SOURCE
// (FreeOnlyRoutingGuard.ts) is NOT touched by F4.2.
// F4.5 (2026-11-11): DeepSeek V4-Flash joins as the operator-authorized
// PAID primary (order 1). The catalog enabled deepseek by the restore path
// (ProviderDefinitions defaultEnabledForRouting=true) and the approval
// document attests tier "paid" — so F2 now pins the two-factor conjunction
// for the paid exception (eligible ONLY when attested), F9 pins the
// four-deployment pool (deepseek 1, gemini 2, groq 3, mistral 4), F13
// attests all four, and the GLOBAL invariant keeps catalog-disabled
// providers (cerebras) out of service. The guard SOURCE accepts tier
// "paid" ONLY as the F4.5 documented operator-authorized exception.
// F4.6.3 (2026-11-11): MODEL PER STAGE reorder - gemini order 1 (default/
// assessments), deepseek order 2 (lessons explicitas), groq 3, mistral 4
// unchanged; F9 pins the new order (F4.5 precedent: pins follow the YAML).
//
//   F1  Empty operator attestation (the default) → FREE_ONLY_NO_ELIGIBLE_
//       PROVIDER: generation PAUSED/BLOCKED — nothing is inferred from
//       open-source status, missing keys, catalog listings, promotions or
//       welcome credits.
//   F2  DeepSeek (paid tier, F4.5 operator-authorized) is eligible ONLY
//       when attested — the two-factor conjunction still fail-closes
//       without the runtime attestation.
//   F3  A provider with catalog routing evidence DISABLED
//       (defaultEnabledForRouting=false) is NEVER eligible — even if
//       attested (generalizes the pre-F4 prepaid-only pins; the catalog is
//       the versioned evidence record).
//   F4  Cerebras promotional credit can NEVER be classified as permanent
//       free eligibility — even if attested.
//   F5  A model with NO catalog evidence (unknown provider string) is never
//       eligible.
//   F6  A MIXED group (attested gemini + unattested deepseek) is BLOCKED
//       with FREE_ONLY_POOL_CONTAINS_INELIGIBLE_DEPLOYMENTS — the alias
//       must never mix attested and unattested candidates.
//   F7  A clean group (single attested gemini deployment) is ALLOWED (AUTO).
//   F8  AUTO and MANUAL apply the SAME guard: MANUAL with an eligible pin is
//       allowed; MANUAL with an ineligible pin is blocked VISIBLY (no silent
//       substitution); MANUAL with a mixed group is blocked like AUTO.
//   F9  The loader parses the REAL F4/F4.1/F4.5 litellm-config.yaml: FOUR
//       active deployments (deepseek, gemini, groq, mistral); cerebras
//       stays out of service.
//   F10 The loader parses a multi-deployment fixture (orders/weights/names).
//   F11 A malformed/unreadable pool → FREE_ONLY_POOL_UNREADABLE (fail-closed:
//       an unknown pool is never assumed clean).
//   F12 Allowlist parsing: comma-separated, trimmed, case-insensitive ids,
//       deduplicated; empty parts dropped.
//   F13 The REAL F4.1 pool + AICF_FREE_ONLY_PROVIDERS=gemini,mistral,groq
//       → ALLOWED — Groq is in the env ∩ approval intersection; without
//       attestation → blocked with the explicit no-eligible state.
//   F14 Decision payloads are secret-free (provider ids, model strings and
//       reason codes only).
//   F15 evaluateFreeOnlyRoutingForGeneration honors the injected pool and
//       env (route helper contract).
// =============================================================================

import { describe, it, expect, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  evaluateFreeOnlyRouting,
  evaluateFreeOnlyRoutingForGeneration,
  parseFreeOnlyAllowlist,
  parseActiveModelList,
  readActivePoolDeployments,
  freeOnlyDenialDetails,
  type PoolDeploymentDescriptor,
} from '../FreeOnlyRoutingGuard'
import { PROVIDER_DEFINITIONS } from '../ProviderDefinitions'

// -----------------------------------------------------------------------------
// Fixtures (fictitious pools — the catalog evidence is the REAL versioned one)
// -----------------------------------------------------------------------------

const DEEPSEEK: PoolDeploymentDescriptor = { model: 'deepseek/deepseek-chat', modelName: 'aicf-default', order: 1, weight: null }
const GEMINI: PoolDeploymentDescriptor = { model: 'gemini/gemini-3.8-flash', modelName: 'aicf-default', order: 2, weight: 0.5 }
const MISTRAL: PoolDeploymentDescriptor = { model: 'mistral/mistral-small-latest', modelName: 'aicf-default', order: 3, weight: null }
const CEREBRAS: PoolDeploymentDescriptor = { model: 'cerebras/llama3.3-70b', modelName: 'aicf-default', order: 4, weight: null }
const UNKNOWN: PoolDeploymentDescriptor = { model: 'totally-unknown-vendor/some-model', modelName: 'aicf-default', order: 5, weight: null }

const TARGET = 'aicf-default'

function autoEval(deployments: PoolDeploymentDescriptor[], allowlist: string[]) {
  return evaluateFreeOnlyRouting({ mode: 'AUTO', targetModel: TARGET, deployments, allowlist })
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe('WP1 GAP-05 — FREE_ONLY routing guard (two-factor eligibility, fail-closed)', () => {
  it('F1. empty attestation (default) → FREE_ONLY_NO_ELIGIBLE_PROVIDER / BLOCKED, for any pool shape', () => {
    for (const pool of [
      [DEEPSEEK, GEMINI, MISTRAL, CEREBRAS],
      [GEMINI],
      [],
    ]) {
      const d = autoEval(pool, [])
      expect(d.allowed).toBe(false)
      expect(d.state).toBe('BLOCKED')
      expect(d.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')
      expect(d.reason).toContain('AICF_FREE_ONLY_PROVIDERS')
    }
  })

  it('F2. DeepSeek (paid tier) is eligible ONLY when attested — the F4.5 operator-authorized exception', () => {
    // F4.5: the catalog enabled deepseek by the restore path (paid tier
    // explicitly authorized by the operator — governance record in
    // free-only-approval.json vF4.5, tier "paid"). With the attestation the
    // paid exception is eligible; WITHOUT it the two-factor conjunction
    // fail-closes (an unattested paid deployment can never be routed).
    const attested = autoEval([DEEPSEEK], ['deepseek'])
    expect(attested.allowed).toBe(true)
    expect(attested.state).toBe('ELIGIBLE')
    expect(attested.deployments[0].eligible).toBe(true)
    expect(attested.deployments[0].matchedProviders).toContain('deepseek')
    const unattested = autoEval([DEEPSEEK], [])
    expect(unattested.allowed).toBe(false)
    expect(unattested.state).toBe('BLOCKED')
    expect(unattested.deployments[0].eligible).toBe(false)
    expect(unattested.deployments[0].reasonCode).toBe('NOT_ATTESTED_BY_OPERATOR')
    expect(unattested.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')
  })

  it('F3. a catalog-disabled provider is NEVER eligible — even attested (the catalog is the versioned evidence record)', () => {
    // F4 note: the pre-F4 pin targeted mistral ("prepaid only"). F4 enabled
    // mistral in the catalog (free tier approved), so the invariant is now
    // expressed against ANY provider the versioned catalog marks disabled —
    // a catalog-disabled provider can never be eligible, even attested.
    const disabled = PROVIDER_DEFINITIONS.find(d => d.defaultEnabledForRouting === false && d.id !== 'deepseek' && d.id !== 'cerebras')
    expect(disabled).toBeDefined()
    if (!disabled) return
    const dep: PoolDeploymentDescriptor = { model: `${disabled.litellmPrefix}catalog-disabled-model`, modelName: 'aicf-default', order: 9, weight: null }
    const d = autoEval([dep], [disabled.id])
    expect(d.allowed).toBe(false)
    expect(d.deployments[0].eligible).toBe(false)
    expect(d.deployments[0].reasonCode).toBe('CATALOG_NOT_ENABLED')
  })

  it('F4. Cerebras promotional credit is NEVER permanent free eligibility — even attested', () => {
    const d = autoEval([CEREBRAS], ['cerebras'])
    expect(d.allowed).toBe(false)
    expect(d.deployments[0].eligible).toBe(false)
    expect(d.deployments[0].reasonCode).toBe('CATALOG_NOT_ENABLED')
  })

  it('F5. a model with NO catalog evidence (unknown provider) is never eligible', () => {
    const d = autoEval([UNKNOWN], ['totally-unknown-vendor'])
    expect(d.allowed).toBe(false)
    expect(d.deployments[0].eligible).toBe(false)
    expect(d.deployments[0].reasonCode).toBe('PROVIDER_UNKNOWN')
  })

  it('F6. a MIXED group (attested gemini + unattested deepseek) is BLOCKED — the alias must never mix attested and unattested candidates', () => {
    const d = autoEval([GEMINI, DEEPSEEK], ['gemini'])
    expect(d.allowed).toBe(false)
    expect(d.state).toBe('BLOCKED')
    expect(d.code).toBe('FREE_ONLY_POOL_CONTAINS_INELIGIBLE_DEPLOYMENTS')
    expect(d.reason).toContain('fallback')
    const gemini = d.deployments.find(x => x.model === GEMINI.model)
    const deepseek = d.deployments.find(x => x.model === DEEPSEEK.model)
    expect(gemini?.eligible).toBe(true)
    expect(deepseek?.eligible).toBe(false)
  })

  it('F7. a clean group (single attested gemini deployment) is ALLOWED (AUTO)', () => {
    const d = autoEval([GEMINI], ['gemini'])
    expect(d.allowed).toBe(true)
    expect(d.state).toBe('ELIGIBLE')
    expect(d.code).toBeNull()
    expect(d.deployments[0].eligible).toBe(true)
    // Catalog-enabled but NOT attested → still blocked (two factors).
    const d2 = autoEval([GEMINI], [])
    expect(d2.allowed).toBe(false)
    expect(d2.deployments[0].reasonCode).toBe('NOT_ATTESTED_BY_OPERATOR')
  })

  it('F8. AUTO and MANUAL apply the SAME guard (visible block, no silent substitution)', () => {
    // MANUAL with an eligible pin + clean group → allowed.
    const ok = evaluateFreeOnlyRouting({
      mode: 'MANUAL', targetModel: TARGET, deployments: [GEMINI],
      allowlist: ['gemini'], pinnedProvider: 'gemini', pinnedModel: GEMINI.model,
    })
    expect(ok.allowed).toBe(true)

    // MANUAL with an INELIGIBLE pin (cerebras — catalog-disabled, even
    // attested) → VISIBLE block, never a silent substitution. (F4.5 note:
    // deepseek was the pre-F4.5 example; the restore path catalog-enabled
    // it, so an attested deepseek pin is now a LEGITIMATE eligible pin —
    // the invariant is expressed against any catalog-disabled provider.)
    const badPin = evaluateFreeOnlyRouting({
      mode: 'MANUAL', targetModel: TARGET, deployments: [GEMINI],
      allowlist: ['cerebras', 'gemini'], pinnedProvider: 'cerebras', pinnedModel: CEREBRAS.model,
    })
    expect(badPin.allowed).toBe(false)
    expect(badPin.state).toBe('BLOCKED')
    expect(badPin.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')
    expect(badPin.pinnedProvider).toBe('cerebras')

    // MANUAL with an eligible pin but a MIXED group → blocked like AUTO
    // (the physical call still travels through the group alias).
    const mixed = evaluateFreeOnlyRouting({
      mode: 'MANUAL', targetModel: TARGET, deployments: [GEMINI, MISTRAL],
      allowlist: ['gemini'], pinnedProvider: 'gemini', pinnedModel: GEMINI.model,
    })
    expect(mixed.allowed).toBe(false)
    expect(mixed.code).toBe('FREE_ONLY_POOL_CONTAINS_INELIGIBLE_DEPLOYMENTS')
  })

  it('F9. the loader parses the REAL F4/F4.1/F4.2/F4.5/F4.6.3 pool: FOUR active deployments (deepseek, gemini, groq, mistral); cerebras stays out of service', () => {
    const real = readActivePoolDeployments(
      path.join(__dirname, '..', '..', '..', '..', 'litellm-config.yaml'),
    )
    expect(real.ok).toBe(true)
    if (!real.ok) return
    // UNIFIED-INTEGRATION FIX-3: F4.6.3.1 (commit 080748d) anadio el QUINTO
    // deployment (grupo dedicado model_name: deepseek/deepseek-v4-flash,
    // order 1) sin actualizar estos pins. Los pins siguen el YAML entregado
    // (precedente F4.5). El pool de ROUTING sigue siendo el grupo aicf-default;
    // el grupo dedicado solo se alcanza con autorizacion de gasto WP4.
    expect(real.deployments.length).toBe(5)
    const pool = real.deployments.filter(d => d.modelName === 'aicf-default')
    expect(pool.length).toBe(4)
    const dedicated = real.deployments.filter(d => d.modelName === 'deepseek/deepseek-v4-flash')
    expect(dedicated.length).toBe(1)
    expect(dedicated[0]?.order).toBe(1)
    const byModel = new Map(pool.map(d => [d.model, d] as const))
    expect(byModel.get('deepseek/deepseek-v4-flash')?.order).toBe(2) // F4.6.3: lessons explicitas
    expect(byModel.get('gemini/gemini-3.6-flash')?.order).toBe(1) // F4.6.3: default/assessments
    expect(byModel.get('gemini/gemini-3.6-flash')?.weight).toBe(0.5)
    expect(byModel.get('groq/openai/gpt-oss-20b')?.order).toBe(3)
    expect(byModel.get('mistral/mistral-small-latest')?.order).toBe(4)
  })

  it('F10. the parser handles multi-deployment pools, comments, quoting and inactive blocks', () => {
    const yaml = [
      '# header comment',
      'model_list:',
      "  # - model_name: aicf-default   # commented-out (out of service)",
      '  - model_name: aicf-default',
      '    litellm_params:',
      "      model: 'deepseek/deepseek-chat'",
      '      order: 1',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: gemini/gemini-3.8-flash  # inline comment',
      '      order: 2',
      '      weight: 0.5',
      '',
      'router_settings:',
      '  routing_strategy: least-busy',
    ].join('\n')
    const active = parseActiveModelList(yaml)
    expect(active.length).toBe(2)
    expect(active[0].model).toBe('deepseek/deepseek-chat')
    expect(active[0].order).toBe(1)
    expect(active[1].model).toBe('gemini/gemini-3.8-flash')
    expect(active[1].order).toBe(2)
    expect(active[1].weight).toBe(0.5)
  })

  it('F11. unreadable / malformed pool → FREE_ONLY_POOL_UNREADABLE (fail-closed)', () => {
    // Nonexistent file.
    const missing = readActivePoolDeployments(path.join(os.tmpdir(), `wp1-no-such-${process.pid}.yaml`))
    expect(missing.ok).toBe(false)

    // Unparseable content: parseActiveModelList is tolerant by design (it
    // returns [] for text without model_list); the ROUTE HELPER must still
    // block because an empty pool has no eligible provider.
    const tmp = path.join(os.tmpdir(), `wp1-garbage-${process.pid}.yaml`)
    fs.writeFileSync(tmp, 'this: [is: not: a: pool')
    const garbage = readActivePoolDeployments(tmp)
    expect(garbage.ok).toBe(true)
    if (garbage.ok) expect(garbage.deployments.length).toBe(0)
    const d = evaluateFreeOnlyRoutingForGeneration({ pool: garbage })
    expect(d.allowed).toBe(false)
    expect(d.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')

    // Explicit read failure → the unreadable code via the route helper.
    const d2 = evaluateFreeOnlyRoutingForGeneration({
      pool: { ok: false, error: 'cannot read pool config (test): boom' },
    })
    expect(d2.allowed).toBe(false)
    expect(d2.code).toBe('FREE_ONLY_POOL_UNREADABLE')
    expect(d2.state).toBe('BLOCKED')
  })

  it('F12. allowlist parsing: comma-separated, trimmed, case-insensitive, deduplicated', () => {
    expect(parseFreeOnlyAllowlist(' gemini , GEMINI ,,deepseek , ')).toEqual(['deepseek', 'gemini'])
    expect(parseFreeOnlyAllowlist(undefined)).toEqual([])
    expect(parseFreeOnlyAllowlist('')).toEqual([])
    expect(parseFreeOnlyAllowlist('   ')).toEqual([])
  })

  it('F13. the REAL F4.1 pool: Groq is in the env ∩ approval intersection → ALLOWED; unattested → FREE_ONLY_NO_ELIGIBLE_PROVIDER', () => {
    const real = readActivePoolDeployments(
      path.join(__dirname, '..', '..', '..', '..', 'litellm-config.yaml'),
    )
    expect(real.ok).toBe(true)
    if (!real.ok) return

    // The approval document (F4 formal source of truth) must approve groq
    // (and, since F4.5, the operator-authorized paid exception deepseek).
    const approval = JSON.parse(readFileSync(
      path.join(__dirname, '..', 'free-only-approval.json'),
      'utf-8',
    )) as { allowedProviders?: string[] }
    expect(approval.allowedProviders).toContain('groq')
    expect(approval.allowedProviders).toContain('deepseek')

    const prevAttest = process.env.AICF_FREE_ONLY_PROVIDERS
    const prevDm = process.env.DEFAULT_MODEL
    try {
      process.env.AICF_FREE_ONLY_PROVIDERS = 'deepseek,gemini,mistral,groq'
      process.env.DEFAULT_MODEL = 'aicf-default'
      const attested = evaluateFreeOnlyRoutingForGeneration({ pool: real })
      expect(attested.allowed).toBe(true)
      expect(attested.state).toBe('ELIGIBLE')
      // Groq AND the F4.5 paid exception deepseek are in the effective
      // intersection env ∩ approval:
      expect(attested.allowlist).toContain('groq')
      expect(attested.allowlist).toContain('deepseek')
      expect(attested.allowlist).toEqual(expect.arrayContaining(['deepseek', 'gemini', 'mistral', 'groq']))
      expect(attested.deployments.every(d => d.eligible)).toBe(true)

      delete process.env.AICF_FREE_ONLY_PROVIDERS
      const unattested = evaluateFreeOnlyRoutingForGeneration({ pool: real })
      expect(unattested.allowed).toBe(false)
      expect(unattested.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')
    } finally {
      if (prevAttest === undefined) delete process.env.AICF_FREE_ONLY_PROVIDERS
      else process.env.AICF_FREE_ONLY_PROVIDERS = prevAttest
      if (prevDm === undefined) delete process.env.DEFAULT_MODEL
      else process.env.DEFAULT_MODEL = prevDm
    }
  })

  it('F14. decision payloads are secret-free (provider ids, model strings, reason codes)', () => {
    const d = autoEval([GEMINI, DEEPSEEK], ['gemini'])
    const serialized = JSON.stringify(d) + JSON.stringify(freeOnlyDenialDetails(d))
    // No env var VALUES leak (only their NAMES appear in fixed reason texts).
    for (const secret of ['api_key', 'os.environ', 'sk-', 'AIza']) {
      expect(serialized).not.toContain(secret)
    }
    expect(freeOnlyDenialDetails(d)).toMatchObject({
      code: 'FREE_ONLY_POOL_CONTAINS_INELIGIBLE_DEPLOYMENTS',
      state: 'BLOCKED',
      mode: 'AUTO',
    })
  })

  it('F15. the route helper honors the injected pool + real env (DEFAULT_MODEL target)', () => {
    const prevAttest = process.env.AICF_FREE_ONLY_PROVIDERS
    const prevDm = process.env.DEFAULT_MODEL
    try {
      process.env.AICF_FREE_ONLY_PROVIDERS = 'gemini'
      process.env.DEFAULT_MODEL = 'aicf-default'
      const d = evaluateFreeOnlyRoutingForGeneration({
        pool: { ok: true, deployments: [GEMINI] },
      })
      expect(d.allowed).toBe(true)
      expect(d.targetModel).toBe('aicf-default')
      expect(d.allowlist).toEqual(['gemini'])

      // Dirty pool through the helper → blocked (worker would never start).
      const d2 = evaluateFreeOnlyRoutingForGeneration({
        pool: { ok: true, deployments: [GEMINI, DEEPSEEK, MISTRAL, CEREBRAS] },
      })
      expect(d2.allowed).toBe(false)
      expect(d2.code).toBe('FREE_ONLY_POOL_CONTAINS_INELIGIBLE_DEPLOYMENTS')
    } finally {
      if (prevAttest === undefined) delete process.env.AICF_FREE_ONLY_PROVIDERS
      else process.env.AICF_FREE_ONLY_PROVIDERS = prevAttest
      if (prevDm === undefined) delete process.env.DEFAULT_MODEL
      else process.env.DEFAULT_MODEL = prevDm
    }
  })
})

// -----------------------------------------------------------------------------
// Global invariant: the REAL rectified repo pool file is pinned (F9 semantic
// guard against an accidental re-activation of a catalog-disabled provider).
// -----------------------------------------------------------------------------
describe('WP1 GAP-05 — the rectified litellm-config.yaml keeps every catalog-disabled provider out of service', () => {
  it('GLOBAL. no active deployment belongs to cerebras (or any catalog-disabled provider); deepseek is the F4.5 operator-authorized exception', () => {
    const yamlText = readFileSync(
      path.join(__dirname, '..', '..', '..', '..', 'litellm-config.yaml'),
      'utf-8',
    )
    const active = parseActiveModelList(yamlText)
    expect(active.length).toBeGreaterThan(0)
    for (const dep of active) {
      expect(dep.model).not.toMatch(/^cerebras\//)
      // F4.5 generalization: every ACTIVE deployment's provider must have
      // positive catalog routing evidence (defaultEnabledForRouting=true) —
      // mistral/gemini are catalog-enabled since F4; deepseek was enabled
      // by the F4.5 restore path (operator-authorized paid tier); every
      // other paid provider stays disabled in the versioned catalog.
      const matched = PROVIDER_DEFINITIONS.filter(def =>
        typeof def.litellmPrefix === 'string' && dep.model.startsWith(def.litellmPrefix),
      )
      expect(matched.length).toBeGreaterThan(0)
      expect(matched.some(def => def.defaultEnabledForRouting === true)).toBe(true)
    }
  })
})
