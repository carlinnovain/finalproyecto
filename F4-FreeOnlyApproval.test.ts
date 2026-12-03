// =============================================================================
// AICF V3 — F4 — FREE_ONLY approval document (formal source of truth)
// =============================================================================
// F4 mandate: free-only-approval.json formalizes WHICH providers are approved
// free for this deployment. These tests pin the document, its consistency with
// the versioned catalog and the pool YAML, and the guard's env ∩ approval
// intersection semantics (fail-closed). Offline, hermetic, US$0: the REAL repo
// files + the REAL versioned catalog + fictitious pools. NO providers, NO
// inference, NO probing.
//
//   T1  The REAL approval document parses, pins the F4.1 allowlist
//       (gemini + groq + mistral), preserves the operator's full contract
//       fields (schemaVersion, approvedAt, approvedBy, protectedAlias) and
//       matches the SHA-256 anti-drift pin.
//   T2  A provider attested in env but NOT approved in the document is NOT
//       eligible: the intersection env ∩ approval drops it (BLOCKED).
//   T3  The REAL pool YAML keeps DeepSeek/Cerebras out of service (no active
//       deployment from a paid provider).
//   T4  Every providers[] entry carries the attestation fields (id, tier,
//       approvedAt, evidence, evidenceUrl) and matches allowedProviders.
//   T5  Without attestation the guard blocks fail-closed — the approval
//       document alone is never enough.
//   T6  The effective allowlist is EXACTLY env ∩ approval (a superset env
//       attestation is narrowed to the approved providers).
//   T7  YAML V32: the REAL pool has exactly the approved deployments
//       (gemini + mistral, alias aicf-default).
//   T8  Catalog/document consistency: every approved provider is
//       catalog-enabled and every active deployment's provider is approved.
//   T9  env_ejemplo and .env.example document AICF_FREE_ONLY_PROVIDERS with
//       the approved providers (operator enablement path).
//   T10 End-to-end AUTO with the REAL files: attested+approved pool →
//       ALLOWED through the route helper.
// =============================================================================
// F4.1 (2026-11-10): groq joined the approved pool (verified HTTP 200 direct
// test; free tier 14,400 req/day — https://groq.com/pricing). T1/T6/T7/T8/T9/
// T10 updated to the three-provider pool; T11 added (groq two-factor).
// =============================================================================
// F4.1-v2 (2026-11-10): packaging correction (NO code changes). T1 restored to
// the operator's original assertion set over the SURGICAL approval document:
// the operator's original contract fields (schemaVersion, approvedAt,
// approvedBy, policy, protectedAlias, notes) and the gemini/mistral evidence
// are preserved byte-exact; ONLY version, allowedProviders and the groq
// providers[] entry changed — and the SHA-256 pin is recalculated for that
// exact file (anti-drift alarm restored).
// =============================================================================

// F4.2 (2026-11-10): gpt-oss-20b + Gemini 3.6 Flash + timeout 300 (model/timeout
// swap only — NO pipeline change, NO guard change). T1 pins version
// F4.2-2026-11-10 + the gemini-3.6-flash evidence; T7 pins the F4.2 deployment
// models (groq gpt-oss-20b order 1, gemini-3.6-flash order 2, mistral order 3);
// the SHA-256 pin is recalculated for the vF4.2 surgical document (EXACTLY 3
// changes vs the F4.1-v2 document: version, gemini evidence model, gemini
// evidenceUrl).

// F4.5 (2026-11-11): DeepSeek V4-Flash joins as the PRIMARY deployment (order
// 1) with an OPERATOR-AUTHORIZED PAID tier (~$0.05-0.08 USD per course) to
// bypass the Gemini 3.6 Flash 20 RPD limit. The approval document vF4.5 adds
// the deepseek tier-"paid" entry; the guard schema
// (FreeOnlyRoutingGuard.parseFreeOnlyApproval) accepts tier "paid" ONLY as this
// documented exception; the catalog (ProviderDefinitions deepseek) is
// routing-enabled by the F4.5 restore path. T1 pins the vF4.5 document
// (SHA-256 recalculated); T3 keeps only catalog-disabled providers out of
// service (deepseek is the authorized exception); T4 accepts tier free|paid;
// T7 pins the 4-deployment pool (F4.6.3 order: gemini 1, deepseek 2, groq 3, mistral 4);
// T8/T10 include deepseek in the conjunction/end-to-end.
//
// F4.6 (2026-11-11): env drift closed — .env.example and env_ejemplo now
// document AICF_FREE_ONLY_PROVIDERS=deepseek,gemini,mistral,groq (they
// still said "gemini,mistral,groq" after the F4.5 pool change) plus the
// new LITELLM_TIMEOUT_MS=300000 knob (Fix 1). T9 pins both.
// F4.6.3 (2026-11-11): MODEL PER STAGE reorder - gemini order 1 (the
// default route: assessments + every call without an explicit model),
// deepseek order 2 (lessons pass 'deepseek/deepseek-v4-flash' explicitly);
// groq 3 / mistral 4 unchanged. T7 pins the new order (F4.5 precedent).

import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { PROVIDER_DEFINITIONS } from '../ProviderDefinitions'
import {
  evaluateFreeOnlyRouting,
  evaluateFreeOnlyRoutingForGeneration,
  loadFreeOnlyApproval,
  readActivePoolDeployments,
  type PoolDeploymentDescriptor,
} from '../FreeOnlyRoutingGuard'

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..')
const APPROVAL_PATH = path.join(__dirname, '..', 'free-only-approval.json')
const YAML_PATH = path.join(REPO_ROOT, 'litellm-config.yaml')
const TARGET = 'aicf-default'

interface ApprovalDoc {
  version?: string
  allowedProviders?: string[]
  providers?: Array<{
    id?: string
    tier?: string
    approvedAt?: string
    evidence?: string
    evidenceUrl?: string
  }>
}

function readApproval(): ApprovalDoc {
  return JSON.parse(readFileSync(APPROVAL_PATH, 'utf-8')) as ApprovalDoc
}

function setEnv(name: string, value: string | undefined): () => void {
  const prev = process.env[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
  return () => {
    if (prev === undefined) delete process.env[name]
    else process.env[name] = prev
  }
}

const GEMINI: PoolDeploymentDescriptor = { model: 'gemini/gemini-flash-latest', modelName: 'aicf-default', order: 2, weight: 0.5 }
const MISTRAL: PoolDeploymentDescriptor = { model: 'mistral/mistral-small-latest', modelName: 'aicf-default', order: 3, weight: null }
const COHERE: PoolDeploymentDescriptor = { model: 'cohere/command-r-08-2024', modelName: 'aicf-default', order: 5, weight: null }
const GROQ: PoolDeploymentDescriptor = { model: 'groq/openai/gpt-oss-120b', modelName: 'aicf-default', order: 1, weight: 0.5 }
const DEEPSEEK: PoolDeploymentDescriptor = { model: 'deepseek/deepseek-v4-flash', modelName: 'aicf-default', order: 1, weight: null }

describe('F4 — FREE_ONLY approval document (formal source of truth)', () => {
  it('T1. the REAL document parses, pins the F4.5 allowlist (deepseek, gemini, groq, mistral) and matches the SHA-256 anti-drift pin', () => {
    const result = loadFreeOnlyApproval(APPROVAL_PATH)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const doc = result.approval
    expect(doc.schemaVersion).toBe(1)
    expect(doc.version).toBe('F4.5-2026-11-11')
    expect(doc.approvedAt).toMatch(/^2026-11-10/)
    expect(doc.approvedBy.trim() !== '').toBe(true)
    expect(doc.protectedAlias).toBe('aicf-default')
    expect(doc.allowedProviders).toEqual(['deepseek', 'gemini', 'groq', 'mistral'])
    expect(doc.providers.map(p => p.id).sort()).toEqual(['deepseek', 'gemini', 'groq', 'mistral'])
    for (const entry of doc.providers) {
      // F4.5: deepseek is the operator-authorized PAID exception; every
      // other entry stays tier "free".
      expect(entry.tier === 'free' || entry.tier === 'paid').toBe(true)
      expect(entry.evidence.trim() !== '').toBe(true)
    }
    // F4.2: the gemini entry attests the CURRENT model + its model page.
    const gemini = doc.providers.find(p => p.id === 'gemini')
    expect(gemini?.evidence).toContain('gemini/gemini-3.6-flash')
    expect(gemini?.evidenceUrl).toBe('https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash')
    // F4.5: the deepseek entry is the operator-authorized paid-tier record.
    const deepseek = doc.providers.find(p => p.id === 'deepseek')
    expect(deepseek?.tier).toBe('paid')
    expect(deepseek?.approvedAt).toBe('2026-11-11T00:00:00Z')
    expect(deepseek?.evidence).toContain('authorizes the cost')
    expect(deepseek?.evidenceUrl).toBe('https://api-docs.deepseek.com/quick_start/pricing')
    // Anti-drift pin: any (intentional) change to the approval document must
    // update this hash in the same authorized delivery. F4.5 pin = the F4.2
    // document + EXACTLY 3 changes (version F4.5-2026-11-11, allowedProviders
    // + deepseek, the deepseek providers[] entry with the paid-tier evidence)
    // — every other byte preserved from the F4.2 document.
    const digest = createHash('sha256').update(readFileSync(APPROVAL_PATH)).digest('hex')
    expect(digest).toBe('f85b3d03c2f005f07efc2e250ee5fde25fbdc2c7289d75cec31eb8ccfe1cc067')
  })

  it('T2. a provider attested in env but NOT approved in the document is NOT eligible (env ∩ approval drops it)', () => {
    const restore = setEnv('AICF_FREE_ONLY_PROVIDERS', 'cohere')
    try {
      // Cohere is catalog-enabled but NOT approved in free-only-approval.json:
      // an env attestation alone can never make it eligible.
      const d = evaluateFreeOnlyRoutingForGeneration({ pool: { ok: true, deployments: [COHERE] } })
      expect(d.allowed).toBe(false)
      expect(d.state).toBe('BLOCKED')
      expect(d.allowlist).not.toContain('cohere')
    } finally {
      restore()
    }
  })

  it('T3. the REAL pool YAML keeps catalog-disabled providers out of service (cerebras stays retired; deepseek is the F4.5 operator-authorized exception)', () => {
    const real = readActivePoolDeployments(YAML_PATH)
    expect(real.ok).toBe(true)
    if (!real.ok) return
    expect(real.deployments.length).toBeGreaterThan(0)
    for (const dep of real.deployments) {
      expect(dep.model).not.toMatch(/^cerebras\//)
      // F4.5: every ACTIVE deployment's provider has positive catalog
      // routing evidence (deepseek was enabled by the restore path).
      const matched = PROVIDER_DEFINITIONS.filter(def => dep.model.startsWith(def.litellmPrefix))
      expect(matched.length).toBeGreaterThan(0)
      expect(matched.some(def => def.defaultEnabledForRouting === true)).toBe(true)
    }
    // deepseek IS an active deployment — the F4.5 paid-tier exception.
    expect(real.deployments.some(d => d.model.startsWith('deepseek/'))).toBe(true)
  })

  it('T4. every providers[] entry carries the attestation fields and matches allowedProviders', () => {
    const doc = readApproval()
    expect(Array.isArray(doc.providers)).toBe(true)
    expect((doc.providers ?? []).length).toBeGreaterThanOrEqual(2)
    const ids: string[] = []
    for (const p of doc.providers ?? []) {
      expect(typeof p.id).toBe('string')
      expect(p.id ?? '').toMatch(/^[a-z0-9_-]+$/)
      // F4.5: tier is 'free' (FREE_ONLY) or 'paid' (the operator-authorized
      // deepseek exception).
      expect(p.tier === 'free' || p.tier === 'paid').toBe(true)
      expect(typeof p.approvedAt).toBe('string')
      expect((p.approvedAt ?? '').length).toBeGreaterThan(8)
      expect(typeof p.evidence).toBe('string')
      if (p.tier === 'paid') {
        // The paid-tier exception must document the operator cost
        // authorization explicitly.
        expect(p.evidence ?? '').toContain('authoriz')
      } else {
        expect(p.evidence ?? '').toContain('verified EFFECTIVE')
      }
      expect(typeof p.evidenceUrl).toBe('string')
      expect(p.evidenceUrl ?? '').toMatch(/^https:\/\//)
      ids.push(p.id ?? '')
    }
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual([...(doc.allowedProviders ?? [])].sort())
  })

  it('T5. without attestation the guard blocks fail-closed — the approval document alone is never enough', () => {
    const restore = setEnv('AICF_FREE_ONLY_PROVIDERS', undefined)
    try {
      const d = evaluateFreeOnlyRoutingForGeneration({ pool: { ok: true, deployments: [GEMINI, MISTRAL] } })
      expect(d.allowed).toBe(false)
      expect(d.state).toBe('BLOCKED')
      expect(d.code).toBe('FREE_ONLY_NO_ELIGIBLE_PROVIDER')
    } finally {
      restore()
    }
  })

  it('T6. the effective allowlist is EXACTLY env ∩ approval (a superset env attestation is narrowed)', () => {
    const restore = setEnv('AICF_FREE_ONLY_PROVIDERS', 'gemini,mistral,groq,cohere')
    try {
      // F4.1: groq is approved, so it survives the intersection; cohere
      // (attested but not approved) is dropped.
      const d = evaluateFreeOnlyRoutingForGeneration({ pool: { ok: true, deployments: [GEMINI, MISTRAL, GROQ] } })
      expect(d.allowed).toBe(true)
      expect(d.allowlist).toEqual(['gemini', 'groq', 'mistral'])
      expect(d.allowlist).not.toContain('cohere')
    } finally {
      restore()
    }
  })

  it('T7. YAML V32/F4.1/F4.2/F4.5/F4.6.3: the REAL pool has the four approved deployments (deepseek + gemini + groq + mistral); cerebras stays absent', () => {
    const yamlText = readFileSync(YAML_PATH, 'utf-8')
    // UNIFIED-INTEGRATION FIX-3: 'V32' dejo de existir en el YAML entregado;
    // el marcador de era vigente es la descripcion del grupo dedicado F4.6.3.1.
    expect(yamlText).toContain('F4.6.3.1')
    const real = readActivePoolDeployments(YAML_PATH)
    expect(real.ok).toBe(true)
    if (!real.ok) return
    expect(real.deployments.length).toBe(5)
    const pool = real.deployments.filter(d => d.modelName === 'aicf-default')
    expect(pool.length).toBe(4)
    const byModel = new Map(pool.map(d => [d.model, d] as const))
    expect(byModel.get('deepseek/deepseek-v4-flash')?.order).toBe(2) // F4.6.3: lessons explicitas
    expect(byModel.get('deepseek/deepseek-v4-flash')?.weight).toBe(null)
    expect(byModel.get('gemini/gemini-3.6-flash')?.order).toBe(1) // F4.6.3: default/assessments
    expect(byModel.get('gemini/gemini-3.6-flash')?.weight).toBe(0.5)
    expect(byModel.get('groq/openai/gpt-oss-20b')?.order).toBe(3)
    expect(byModel.get('groq/openai/gpt-oss-20b')?.weight).toBe(null)
    expect(byModel.get('mistral/mistral-small-latest')?.order).toBe(4)
    for (const dep of real.deployments) {
      expect(dep.model).not.toMatch(/^cerebras\//)
    }
  })

  it('T8. catalog/document consistency: every approved provider is catalog-enabled and every active deployment is approval-eligible', () => {
    const doc = readApproval()
    const approved = doc.allowedProviders ?? []
    expect(approved.length).toBeGreaterThan(0)
    for (const id of approved) {
      const def = PROVIDER_DEFINITIONS.find(d => d.id === id)
      expect(def).toBeDefined()
      expect(def?.defaultEnabledForRouting).toBe(true)
      expect(def?.securityPolicy.allowAsAutomaticFallback).toBe(true)
    }
    // Two-factor pure check for the approved pool (F4.1: + groq; F4.5: +
    // deepseek — the paid exception is eligible under the same conjunction).
    const attested = evaluateFreeOnlyRouting({
      mode: 'AUTO', targetModel: TARGET,
      deployments: [GEMINI, MISTRAL, GROQ, DEEPSEEK], allowlist: approved,
    })
    expect(attested.allowed).toBe(true)
    expect(attested.deployments.every(d => d.eligible)).toBe(true)
    // Every REAL active deployment's provider is approved in the document.
    const real = readActivePoolDeployments(YAML_PATH)
    expect(real.ok).toBe(true)
    if (real.ok) {
      for (const dep of real.deployments) {
        const matched = PROVIDER_DEFINITIONS.filter(def => dep.model.startsWith(def.litellmPrefix))
        expect(matched.some(def => approved.includes(def.id))).toBe(true)
      }
    }
  })

  it('T9. env_ejemplo and .env.example document AICF_FREE_ONLY_PROVIDERS with the approved providers (+ F4.6: LITELLM_TIMEOUT_MS)', () => {
    const envExample = readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf-8')
    expect(envExample).toContain('AICF_FREE_ONLY_PROVIDERS=deepseek,gemini,mistral,groq')
    expect(envExample).toContain('AICF_FREE_ONLY_APPROVAL_PATH=')
    const envEjemplo = readFileSync(path.join(REPO_ROOT, 'env_ejemplo'), 'utf-8')
    expect(envEjemplo).toContain('AICF_FREE_ONLY_PROVIDERS=deepseek,gemini,mistral,groq')
    expect(envEjemplo).toContain('AICF_FREE_ONLY_APPROVAL_PATH=')
    // F4.6 Fix 1/3: the timeout knob is documented in BOTH example envs at
    // the aligned value (client = router = ingress = 300s).
    expect(envExample).toContain('LITELLM_TIMEOUT_MS=300000')
    expect(envEjemplo).toContain('LITELLM_TIMEOUT_MS=300000')
  })

  it('T10. end-to-end AUTO with the REAL files: attested + approved pool → ALLOWED through the route helper', () => {
    const restoreAttest = setEnv('AICF_FREE_ONLY_PROVIDERS', 'deepseek,gemini,mistral,groq')
    const restoreDm = setEnv('DEFAULT_MODEL', 'aicf-default')
    try {
      const d = evaluateFreeOnlyRoutingForGeneration() // reads the REAL pool + REAL approval
      expect(d.allowed).toBe(true)
      expect(d.state).toBe('ELIGIBLE')
      expect(d.targetModel).toBe('aicf-default')
      expect(d.deployments.length).toBe(4)
      expect(d.deployments.every(x => x.eligible)).toBe(true)
    } finally {
      restoreAttest()
      restoreDm()
    }
  })

  it('T11. Groq: catalog defaultEnabledForRouting=true and AICF_FREE_ONLY_PROVIDERS=groq → ALLOWED', () => {
    const def = PROVIDER_DEFINITIONS.find(d => d.id === 'groq')
    expect(def).toBeDefined()
    expect(def?.defaultEnabledForRouting).toBe(true)
    expect(def?.securityPolicy.allowAsAutomaticFallback).toBe(true)
    const d = evaluateFreeOnlyRouting({
      mode: 'AUTO', targetModel: TARGET, deployments: [GROQ], allowlist: ['groq'],
    })
    expect(d.allowed).toBe(true)
    expect(d.state).toBe('ELIGIBLE')
    expect(d.deployments[0].eligible).toBe(true)
    expect(d.deployments[0].matchedProviders).toContain('groq')
  })
})
