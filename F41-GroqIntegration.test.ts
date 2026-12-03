// =============================================================================
// AICF V3 — F4.1 — Groq integration (FREE_ONLY pool + research truncation)
// =============================================================================
// F4.1 mandate verification: Groq joined the FREE_ONLY pool (verified HTTP
// 200 direct test; free tier 14,400 req/day), the router gained EXPLICIT
// fallbacks (429 failover between the three free providers), and the
// research packaging truncates each source (15 KB/source; ≤50 KB total for
// 3 sources). Offline, hermetic, US$0: the REAL repo files + fictitious
// evidence. NO providers, NO inference, NO probing.
//
//   Test 1  free-only-approval.json includes groq (allowlist + provider
//           attestation entry with evidence/evidenceUrl).
//   Test 2  litellm-config.yaml has the groq deployment (order 1; gemini
//           order 2; mistral order 3 — the F4.1 priority order).
//   Test 3  router_settings.fallbacks include groq in the 3 directions +
//           context_window_fallbacks route gemini/mistral → groq.
//   Test 4  Research truncation: 3 sources × ~110 KB raw content → each
//           source ≤15 KB and the research.json-shaped serialization ≤50 KB;
//           summary/keyFacts/gaps are NOT truncated.
// =============================================================================

// F4.2 (2026-11-10): groq/openai/gpt-oss-120b → groq/openai/gpt-oss-20b (120b
// is a REASONING model: with the real ~3.5K-token pipeline prompts it burns
// max_tokens 4096 on reasoning_tokens — truncated output; the regeneration
// retry exceeds 120s → 504 timeout). The pipeline fragmentation is correct
// and is NOT touched by F4.2. Fallbacks/context_window_fallbacks now point
// at the F4.2 model strings (groq/openai/gpt-oss-20b, gemini/gemini-3.6-flash);
// the YAML timeouts move to 300 (asserted in the YAML itself). Test 1 pins
// approval version F4.2.

// F4.5 (2026-11-11): DeepSeek V4-Flash (order 1) joins as the
// operator-authorized PAID primary (free-only-approval.json vF4.5 tier
// "paid"); Groq moves from order 2 to order 3 and loses its weight (only
// Gemini keeps 0.5). Test 1 pins approval version F4.5 + the deepseek paid
// entry; Test 2 pins the four-deployment pool; Test 3 pins the ABSENCE of
// the fallbacks/context_window_fallbacks keys (F4.3 removed the broken
// keys — the per-deployment order performs the failover).

import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { readActivePoolDeployments } from '../FreeOnlyRoutingGuard'
import { acquisitionToResearchResult, type ResearchAcquisitionResult, type AcquiredEvidence } from '../../runtime/course/ResearchAcquisitionService'
import { MAX_SOURCE_CONTENT_BYTES } from '../../runtime/course/ResearchTruncation'

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..')
const APPROVAL_PATH = path.join(__dirname, '..', 'free-only-approval.json')
const YAML_PATH = path.join(REPO_ROOT, 'litellm-config.yaml')

describe('F4.1 — Groq integration (FREE_ONLY pool + research truncation)', () => {
  it('Test 1: free-only-approval.json incluye groq', () => {
    const doc = JSON.parse(readFileSync(APPROVAL_PATH, 'utf-8')) as {
      version?: string
      allowedProviders?: string[]
      providers?: Array<{ id?: string; tier?: string; approvedAt?: string; evidence?: string; evidenceUrl?: string }>
    }
    expect(doc.version).toMatch(/^F4\.5-/)
    expect(doc.allowedProviders).toContain('groq')
    // F4.5: the operator-authorized paid exception is approved too.
    expect(doc.allowedProviders).toContain('deepseek')
    const deepseek = (doc.providers ?? []).find(p => p.id === 'deepseek')
    expect(deepseek?.tier).toBe('paid')
    expect(deepseek?.evidence).toContain('authorizes the cost')
    const groq = (doc.providers ?? []).find(p => p.id === 'groq')
    expect(groq).toBeDefined()
    expect(groq?.tier).toBe('free')
    expect(typeof groq?.approvedAt).toBe('string')
    expect(groq?.evidence).toContain('verified EFFECTIVE')
    expect(groq?.evidence).toContain('HTTP 200')
    expect(groq?.evidenceUrl).toBe('https://groq.com/pricing')
  })

  it('Test 2: litellm-config.yaml tiene los 4 deployments (F4.6.3: gemini 1; deepseek 2; groq 3; mistral 4)', () => {
    // F4.6.3 (2026-11-11): MODEL PER STAGE reorder - gemini order 1 (the
    // default/assessments route), deepseek order 2 (lessons explicitas
    // 'deepseek/deepseek-v4-flash'); groq 3 / mistral 4 unchanged (F4.5
    // precedent: pins follow the delivered YAML).
    const real = readActivePoolDeployments(YAML_PATH)
    expect(real.ok).toBe(true)
    if (!real.ok) return
    // UNIFIED-INTEGRATION FIX-3: 5 deployments activos desde F4.6.3.1 (080748d)
    // — 4 en el grupo aicf-default + 1 grupo dedicado deepseek. El byModel se
    // construye SOLO desde el grupo para que las aserciones de order no se
    // sombren por la entrada dedicada (mismo model, order 1).
    expect(real.deployments.length).toBe(5)
    const pool = real.deployments.filter(d => d.modelName === 'aicf-default')
    const byModel = new Map(pool.map(d => [d.model, d] as const))
    const groq = byModel.get('groq/openai/gpt-oss-20b')
    expect(groq).toBeDefined()
    expect(groq?.modelName).toBe('aicf-default')
    expect(groq?.order).toBe(3)
    expect(byModel.get('deepseek/deepseek-v4-flash')?.order).toBe(2) // F4.6.3: lessons explicitas
    expect(byModel.get('gemini/gemini-3.6-flash')?.order).toBe(1) // F4.6.3: default/assessments
    expect(byModel.get('mistral/mistral-small-latest')?.order).toBe(4)
  })

  it('Test 3: router_settings NO define fallbacks/context_window_fallbacks (F4.3 los eliminó — el order hace failover)', () => {
    const yaml = readFileSync(YAML_PATH, 'utf-8')
    // F4.3/F4.5: the explicit fallbacks keys were REMOVED (they were broken:
    // keyed by 'model' instead of 'model_name', so LiteLLM never matched
    // them). No ACTIVE key line exists for them — mentions inside comments
    // are the historical record and do not count.
    expect(yaml).not.toMatch(/^[ \t]+fallbacks:/m)
    expect(yaml).not.toMatch(/^[ \t]+context_window_fallbacks:/m)
    // router_settings keeps the protected transport policy intact:
    expect(yaml).toMatch(/^[ \t]+routing_strategy: least-busy\r?$/m)
    expect(yaml).toMatch(/^[ \t]+num_retries: 2\r?$/m)
    expect(yaml).toMatch(/^[ \t]+timeout: 300\r?$/m)
    expect(yaml).toMatch(/^[ \t]+allowed_fails: 5/m)
    expect(yaml).toMatch(/^[ \t]+cooldown_time: 30/m)
  })

  it('Test 4: research truncation — 3 sources × ~110 KB raw content → each source ≤ 15 KB and research.json ≤ 50 KB', () => {
    const bigContent = (label: string): string => {
      const unit = `${label}: The complete extract continues with full page content that the Tavily raw_content acquisition persists as durable evidence, but the F4.1 packaging boundary must cap each source at 15 KB so prompts never overflow the free-tier context windows. `
      let out = ''
      while (out.length < 110_000) out += unit
      return out
    }
    const mk = (n: string, url: string): AcquiredEvidence => {
      const content = bigContent(n)
      return {
        evidenceId: `ev-${n}`,
        url,
        title: `Source ${n}`,
        content,
        confidence: 0.9,
        provider: 'tavily',
        retrievedAt: new Date().toISOString(),
        // ITER2 (fixture alineado al contrato S1 #3 / corrección A del operador):
        // el fixture histórico usaba hash SINTÉTICO (n.repeat(64)) y el límite
        // endurecido exige el hash real del contenido íntegro — como el
        // productor (computeResearchHash(content)). Solo el fixture cambia.
        hash: createHash('sha256').update(content).digest('hex'),
        type: 'web',
      }
    }
    const acq: ResearchAcquisitionResult = {
      provider: 'tavily',
      status: 'SUCCESS',
      evidence: [mk('A', 'https://example.org/a'), mk('B', 'https://example.org/b'), mk('C', 'https://example.org/c')],
      keyFacts: ['fact A', 'fact B', 'fact C'],
      gaps: ['gap A'],
      summary: 'Research summary: the topic, anchored to three sources.',
      queriesExecuted: ['q1', 'q2'],
      creditsUsed: 2,
    }
    // The latent bug's exact shape: ~110 KB per source of raw content.
    for (const e of acq.evidence) {
      expect(Buffer.byteLength(e.content, 'utf-8')).toBeGreaterThan(100_000)
    }
    const rr = acquisitionToResearchResult(acq, 'F4.1 truncation topic')
    expect(rr.sources.length).toBe(3)
    // keyFacts[i] ↔ sources[i] alignment preserved
    expect(rr.keyFacts.length).toBe(3)
    // summary/keyFacts/gaps are NOT truncated
    expect(rr.summary).toBe(acq.summary)
    expect(rr.keyFacts).toEqual(acq.keyFacts)
    expect(rr.gaps).toEqual(acq.gaps)
    // Each source's content capped at 15 KB (marker included in the budget)
    for (const s of rr.sources) {
      expect(Buffer.byteLength(s.content, 'utf-8')).toBeLessThanOrEqual(MAX_SOURCE_CONTENT_BYTES)
      expect(s.content).toContain('truncated')
    }
    // The research.json-shaped serialization stays ≤ 50 KB for 3 sources
    const researchJson = JSON.stringify({
      topic: rr.topic,
      summary: rr.summary,
      keyFacts: rr.keyFacts,
      gaps: rr.gaps,
      confidence: rr.confidence,
      provider: 'tavily',
      queriesExecuted: acq.queriesExecuted,
      creditsUsed: acq.creditsUsed,
      acquisitionStatus: 'SUCCESS',
      sources: rr.sources.map(s => ({
        title: s.title,
        url: s.url,
        content: s.content,
        confidence: s.confidence,
        provider: s.provider,
        retrievedAt: s.retrievedAt,
        hash: s.hash,
        type: s.type,
      })),
    }, null, 2)
    expect(Buffer.byteLength(researchJson, 'utf-8')).toBeLessThanOrEqual(50_000)
  })
})
