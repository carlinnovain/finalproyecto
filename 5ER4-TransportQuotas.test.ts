// =============================================================================
// AICF V3 — 5E-R4 A/D — TRANSPORT ERRORS & QUOTA SEMANTICS (mandate tests 8–14)
// =============================================================================
// Offline (mocked fetch / scripted adapters — NO providers, NO /health):
//
//   8.  Groq 429 → typed error (RATE_LIMIT/429) + cause preservation through
//       the fail-closed course contract.
//   9.  Mistral code 1300 → the code is PRESERVED in the durable diagnostics
//       WITHOUT assuming its quota type (no TPM/OTP/RPM classification).
//   10. Local cooldown gate → 0 HTTP requests, local origin.
//       (FASE 2A: the gate is GATEWAY-SCOPED — the mock body is now a
//       confirmed litellm_gateway error, since upstream_provider 429s no
//       longer open the gate; LiteLLM owns deployment routing.)
//   11. Provider 429 with llm_provider-* passthrough headers → identified as
//       'upstream_provider' (only when the evidence demonstrates it).
//   12. No rescue calls convert the error into fallback content (P1 B).
//   13. No inadvertent retry multiplication (exactly ONE HTTP attempt per
//       logical chat()).
//   14. The output maxTokens follows the F4.6 reasoning-token contract
//       (24,576 on the main lesson route; the FROZEN rescue route keeps
//       4,096) and the ACTIVE litellm-config.yaml reflects the F4.5 routing
//       contract (V32, F4.6.3 order: gemini 1 + deepseek 2 + groq 3 + mistral 4 — the four
//       approved deployments; NO other active deployment) — validated
//       SEMANTICALLY (F4.6 supersedes the F4.4-era pins: the 12,288 pin and
//       the gemini+mistral-only pool were pre-existing failures since the
//       F4.5 delta; the pins now match the delivered YAML in semantics).
//
// F1 S-1 UPDATE (schema v2 — strictly necessary correction): runFailingCourse
// now exercises the REAL union — a job created in CourseJobStore with the
// correlation carrying ITS jobId, and a model-invented spec.courseId (the
// phantom) that must never determine a physical path. The durable record
// lands in the REAL course dir (job.courseId); test 9 reads it there.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import * as path from 'node:path'
import {
  checkP4ARoutingContract,
} from './helpers/litellmRoutingContract'
import { parseActiveModelList } from '@/lib/ai/FreeOnlyRoutingGuard'
import { ContentGenerationService } from '../ContentGenerationService'
import type { CurriculumSpecification } from '../CurriculumSpecification'
import type { ResearchResult } from '../ResearchEngine'
import { LiteLLMAdapter, classifyTransportError, detectQuotaExhaustion, resetCooldownGateForTests, resetRecentChatDiagnosticsForTests, runWithLLMCorrelation, updateLLMCorrelation } from '@/lib/ai/LiteLLMAdapter'
import { AIAdapterError, type AIAdapter, type AIModel, type AIHealth, type ChatRequest, type ChatResponse } from '@/lib/ai/AIAdapter'
import { LESSON_GENERATION_FAILURE_FILENAME } from '../LessonGenerationFailureDiagnostics'
import { CourseJobStore, type CourseJobRequest } from '../CourseJobStore'

// -----------------------------------------------------------------------------
// Shared fixtures
// -----------------------------------------------------------------------------

const COURSES_ROOT = path.join(process.cwd(), 'experiments', 'fase64', 'courses')

/** The incident-shaped terminal error: LiteLLM answered HTTP 429 after both
 * Groq (rate limit) and Mistral (code 1300) refused upstream. Built exactly
 * like LiteLLMAdapter.mapHttpError does (message is generic; the provider
 * detail lives in the sanitized bodySnippet + headers). */
function groq429Error(opts?: { bodySnippet?: string; headers?: Record<string, string> }): AIAdapterError {
  const err = new AIAdapterError('Rate limit exceeded', 'RATE_LIMIT', 429)
  Object.assign(err, {
    retryAfter: '30',
    llmErrorDiagnostics: {
      origin: 'upstream_provider',
      headers: {
        'x-litellm-call-id': 'call-groq-incident-01',
        'x-litellm-model-id': 'groq/qwen/qwen3.8-27b',
        ...(opts?.headers ?? {}),
      },
      bodySnippet: opts?.bodySnippet ?? 'Rate limit reached for model. Please try again in 32s.',
      quotaExhausted: null,
    },
  })
  return err
}

const MISTRAL_1300_SNIPPET = 'Mistral API error: code 1300 — requests limit reached, retry later'

class ScriptedAdapter implements AIAdapter {
  public calls: ChatRequest[] = []
  constructor(private readonly script: (req: ChatRequest, idx: number) => string | Error) {}
  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.calls.push(request)
    const r = this.script(request, this.calls.length - 1)
    if (r instanceof Error) throw r
    return { content: r, model: 'fake', provider: 'fake', usage: null, durationMs: 1 }
  }
  async models(): Promise<AIModel[]> { return [] }
  async health(): Promise<AIHealth> { return { healthy: true, provider: 'fake' } }
}

const ADMISSIBLE_ANSWER = 'x'.repeat(0) // unused in the 429 flows (they fail on call 1)

function makeSpec(courseId: string): CurriculumSpecification {
  return {
    courseId,
    title: 'Transport quotas test',
    courseGoal: 'goal',
    audience: 'software engineers',
    prerequisites: [],
    domain: 'Software Engineering',
    modules: [{
      moduleId: 'mod-1',
      title: 'Modulo 1',
      goal: 'goal',
      prerequisiteModuleIds: [],
      lessons: [{
        lessonId: 'les-01',
        moduleId: 'mod-1',
        title: 'Leccion uno',
        goal: 'goal',
        objectives: [{
          objectiveId: 'obj-1',
          statement: 'Objetivo verificable de la leccion uno',
          cognitiveOperation: 'APPLY',
          bloomLevel: 'APPLY',
          bloomJustification: 'x',
          knowledgeType: 'procedural',
          assessability: { strategy: 'mcq', mcqFeasible: true, assessmentIntent: 'x' },
          prerequisiteObjectiveIds: [],
        }],
      }],
    }],
  } as CurriculumSpecification
}

const RESEARCH: ResearchResult = {
  topic: 't',
  sources: [{ title: 's', url: 'https://example.com/s1', content: 'c', confidence: 0.8, provider: 't', retrievedAt: new Date().toISOString(), hash: 'h', type: 'web' }],
  summary: 's',
  keyFacts: ['La replicacion por streaming de PostgreSQL envia registros WAL del primario a las replicas.'],
  gaps: [],
  confidence: 0.7,
} as unknown as ResearchResult

function makeJobRequest(): CourseJobRequest {
  return {
    title: 'Curso 5E-R4 transport',
    locale: 'es',
    country: 'pe',
    audience: 'developers',
    level: 'Intermedio',
    objective: 'Verificar la semantica de transporte y cuotas',
    certification: { finalExam: false, rubrics: false, certificate: false, badges: false, finalProject: false },
    contentTypes: ['pdf'],
    premiumLevel: 'Standard',
    model: 'Auto',
    budget: 100,
    mode: 'Balanceado',
  }
}

/** F1 S-1: real-union tracking (the REAL jobs created by runFailingCourse). */
const realJobs: Array<{ jobId: string; courseId: string }> = []

/**
 * F1 S-1 REAL UNION (same strictly-necessary correction as the
 * FailureDiagnostics suite): a REAL job is created in CourseJobStore
 * (server-generated ids) and the correlation carries THAT jobId — the
 * durable record lands in the REAL course dir (job.courseId). The spec's
 * courseId stays the model-invented phantom (never a physical path).
 */
async function runFailingCourse(adapter: AIAdapter, specCourseId: string): Promise<Awaited<ReturnType<ContentGenerationService['generateFromSpec']>>> {
  const job = await CourseJobStore.create(makeJobRequest())
  realJobs.push({ jobId: job.id, courseId: job.courseId })
  const service = new ContentGenerationService({ aiAdapter: adapter })
  return runWithLLMCorrelation(async () => {
    updateLLMCorrelation({ jobId: job.id, stage: 'lessons' })
    return service.generateFromSpec({
      spec: makeSpec(specCourseId),
      researchResult: RESEARCH,
      knowledgeBase: null,
      level: 'intermediate',
      locale: 'es',
      semanticAssessor: null,
    })
  })
}

// -----------------------------------------------------------------------------
// 8–9 — typed 429s with cause preservation (service level)
// -----------------------------------------------------------------------------

describe('5E-R4 A/D — transport errors and quota semantics', () => {
  const createdCourses: string[] = []
  afterEach(() => {
    for (const c of createdCourses) {
      rmSync(path.join(COURSES_ROOT, c), { recursive: true, force: true })
    }
    createdCourses.length = 0
    // F1 S-1 real-union cleanup: the REAL course dirs, the central fallback
    // root (defensive — every run here resolves via the job store) and the
    // in-memory jobs themselves.
    for (const j of realJobs) {
      rmSync(path.join(COURSES_ROOT, j.courseId), { recursive: true, force: true })
      void CourseJobStore.delete(j.jobId)
    }
    realJobs.length = 0
    rmSync(path.join(COURSES_ROOT, '_diagnostics'), { recursive: true, force: true })
    resetCooldownGateForTests()
    resetRecentChatDiagnosticsForTests()
  })

  it('8. Groq 429 → typed RATE_LIMIT error and cause preservation through the fail-closed contract', async () => {
    const courseId = 'course-5er4-t8-groq'
    createdCourses.push(courseId)
    const err = groq429Error()
    const adapter = new ScriptedAdapter(() => err)
    const result = await runFailingCourse(adapter, courseId)

    // Fail-closed course contract (P1 A) with the typed cause preserved.
    expect(result.generationMode).toBe('FAILED')
    expect(result.lessons.length).toBe(0)
    expect(result.errors.length).toBe(1)
    expect(result.errors[0]).toContain('Rate limit exceeded')
    expect(result.errors[0]).toContain('transport:rate_limited')
    expect(result.errors[0]).toContain('code:RATE_LIMIT')
    expect(result.errors[0]).toContain('http:429')
    // Classification is the typed transport class — not guessed.
    expect(classifyTransportError(err)).toBe('rate_limited')
  })

  it('9. Mistral 1300 → code preserved in the durable record WITHOUT assuming its quota type', async () => {
    const courseId = 'course-5er4-t9-mistral'
    createdCourses.push(courseId)
    // The snippet mentions a limit but NEITHER month nor minute wording —
    // detectQuotaExhaustion must stay null (conservative: never classify).
    expect(detectQuotaExhaustion(MISTRAL_1300_SNIPPET)).toBeNull()
    // And a snippet that DOES mention per-minute stays per-minute (transient),
    // never 'monthly'.
    expect(detectQuotaExhaustion('limit reached per minute, code 1300')).toBe('per_minute')

    const adapter = new ScriptedAdapter(() => groq429Error({
      bodySnippet: MISTRAL_1300_SNIPPET,
      headers: { 'x-litellm-model-id': 'mistral/mistral-small-latest' },
    }))
    const result = await runFailingCourse(adapter, courseId)
    expect(result.generationMode).toBe('FAILED')

    // F1 S-1: the durable record lives in the REAL course dir (job.courseId)
    // — the model-invented spec dir (courseId above) is never written.
    const realCourseId = realJobs[realJobs.length - 1]!.courseId
    const record = JSON.parse(readFileSync(path.join(COURSES_ROOT, realCourseId, LESSON_GENERATION_FAILURE_FILENAME), 'utf-8')) as Record<string, unknown>
    // The provider code is preserved verbatim in the sanitized snippet...
    expect(String(record.providerBodySnippet)).toContain('1300')
    // ...the deployment is attributed (header evidence)...
    expect(record.provider).toBe('mistral/mistral-small-latest')
    // ...and NO quota type is assumed: transportClass stays 'rate_limited'
    // (NOT quota_exhausted_monthly), quota classification absent.
    expect(record.transportClass).toBe('rate_limited')
    expect(record.errorClass).toBe('transport')
    expect(record.quotaExhausted).toBeUndefined()
  })

  it('10. local cooldown gate (GATEWAY-origin 429) → 0 HTTP requests, local origin (fail fast, no gateway hammering)', async () => {
    const baseUrl = 'http://fake-litellm-t10.test'
    let fetchCalls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      fetchCalls++
      // FASE 2A: confirmed litellm_gateway error (virtual-key limiter) — the
      // only class of 429 (besides router_cooldown with recovery evidence)
      // that opens the client-side gate.
      return new Response('{"error":{"message":"Virtual key has hit it\'s tpm limit"}}', {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '30' },
      })
    }) as typeof fetch
    try {
      const adapter = new LiteLLMAdapter({ baseUrl, apiKey: 'test-key' })
      // First call: 1 HTTP attempt, terminal 429.
      await expect(adapter.chat({ model: 'aicf-default', messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow()
      expect(fetchCalls).toBe(1)
      // Second call while the gate is open: NO HTTP request at all.
      let gatedError: unknown
      try {
        await adapter.chat({ model: 'aicf-default', messages: [{ role: 'user', content: 'hi again' }] })
      } catch (e) { gatedError = e }
      expect(gatedError).toBeInstanceOf(AIAdapterError)
      const ge = gatedError as AIAdapterError & { retryAfter?: string; llmErrorDiagnostics?: { bodySnippet?: string } }
      expect(ge.code).toBe('RATE_LIMIT')
      expect(ge.statusCode).toBe(429)
      expect(ge.llmErrorDiagnostics?.bodySnippet).toContain('client-side cooldown gate')
      expect(fetchCalls).toBe(1) // STILL one — the gate issued no request
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('11. provider 429 with llm_provider-* passthrough headers → origin upstream_provider (evidence-gated attribution)', async () => {
    const baseUrl = 'http://fake-litellm-t11.test'
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      return new Response('{"error":{"message":"Rate limit reached for model on tokens per minute"}}', {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'llm_provider-x-ratelimit-remaining-tokens': '0',
          'x-litellm-call-id': 'call-upstream-42',
          'x-litellm-model-id': 'groq/qwen/qwen3.8-27b',
        },
      })
    }) as typeof fetch
    try {
      const adapter = new LiteLLMAdapter({ baseUrl, apiKey: 'test-key' })
      let err: unknown
      try {
        await adapter.chat({ model: 'aicf-default', messages: [{ role: 'user', content: 'hi' }] })
      } catch (e) { err = e }
      expect(err).toBeInstanceOf(AIAdapterError)
      const ae = err as AIAdapterError & { llmErrorDiagnostics?: { origin?: string; headers?: Record<string, string>; bodySnippet?: string } }
      // Definitive provider evidence (passthrough header) → upstream_provider.
      expect(ae.llmErrorDiagnostics?.origin).toBe('upstream_provider')
      expect(ae.llmErrorDiagnostics?.headers?.['llm_provider-x-ratelimit-remaining-tokens']).toBe('0')
      expect(ae.llmErrorDiagnostics?.bodySnippet).toContain('tokens per minute')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('12. no rescue calls: a terminal 429 in the main generation issues NO second LLM request', async () => {
    const courseId = 'course-5er4-t12-norescue'
    createdCourses.push(courseId)
    const adapter = new ScriptedAdapter(() => groq429Error())
    const premiumCalls: ChatRequest[] = []
    const generatorCalls: ChatRequest[] = []
    // Track route by system prompt (premiumLesson vs 'lesson' template).
    const trackingAdapter: AIAdapter = {
      async chat(request: ChatRequest): Promise<ChatResponse> {
        const system = request.messages[0]?.content ?? ''
        if (system.includes('premium course content writer')) generatorCalls.push(request)
        else premiumCalls.push(request)
        return adapter.chat(request)
      },
      async models() { return [] },
      async health() { return { healthy: true, provider: 'fake' } },
    }
    const result = await runFailingCourse(trackingAdapter, courseId)

    expect(result.generationMode).toBe('FAILED')
    // Exactly ONE logical LLM call (the main premiumLesson attempt) — the
    // ContentGenerator rescue request is NOT issued (P1 B).
    expect(premiumCalls.length).toBe(1)
    expect(generatorCalls.length).toBe(0)
    expect((trackingAdapter as unknown as { calls?: unknown }).calls).toBeUndefined()
    void ADMISSIBLE_ANSWER
  })

  it('13. no inadvertent retry multiplication: exactly ONE HTTP attempt per logical chat()', async () => {
    const baseUrl = 'http://fake-litellm-t13.test'
    let fetchCalls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      fetchCalls++
      return new Response('{"error":{"message":"Rate limit reached for model"}}', {
        status: 429,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const adapter = new LiteLLMAdapter({ baseUrl, apiKey: 'test-key' })
      await expect(adapter.chat({ model: 'aicf-default', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow()
      // The adapter issues exactly ONE HTTP attempt (the p-retry loop was
      // removed in LOTE 5B; transport retries belong to the LiteLLM router).
      expect(fetchCalls).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('14. the output maxTokens follows the F4.6 reasoning-token contract (24,576 requested; P4-A routing verified semantically)', async () => {
    const courseId = 'course-5er4-t14-maxtokens'
    createdCourses.push(courseId)
    const adapter = new ScriptedAdapter(() => groq429Error())
    const result = await runFailingCourse(adapter, courseId)
    expect(result.generationMode).toBe('FAILED')
    // F4.6 Fix 2: the main generation request now asks 24,576 (DeepSeek
    // reasoning tokens are emitted inside the completion budget — 12,288
    // could not hold reasoning + the bounded lesson contract); the FROZEN
    // ContentGenerator rescue route keeps its 4,096.
    expect(adapter.calls[0].maxTokens).toBe(24576) // F4.6: 12,288 → 24,576 (main route)
    // CORRECTIVO DE ESTABILIDAD (Trabajo A, mandate §5): the old SHA256 pin
    // (97139a63…) matched the HISTORICAL pre-P4-A pool (V30: Groq 1 →
    // Gemini 2 → Mistral 3) and failed on the recovery branch (d2d9a2a)
    // where P4-A is applied. Byte-pinning is replaced by SEMANTIC validation
    // of the routing contract. F4.5/F4.6 (2026-11-11): the pins are updated
    // to the F4.5 pool (V32): deepseek order 1 (operator-authorized PAID
    // primary) + gemini order 2 + groq order 3 + mistral order 4 (all
    // approved per free-only-approval.json vF4.5) and NOTHING else active.
    // F4.6.3 (2026-11-11): MODEL PER STAGE reorder - gemini order 1 (the
    // default route: assessments), deepseek order 2 (lessons explicitas
    // 'deepseek/deepseek-v4-flash'); groq 3 / mistral 4 unchanged. The
    // pins match the delivered YAML (F4.5 precedent).
    const active = parseActiveModelList(readFileSync(path.join(process.cwd(), 'litellm-config.yaml'), 'utf-8'))
    const deepseek = active.find(d => d.model.startsWith('deepseek/'))
    const gemini = active.find(d => d.model.startsWith('gemini/'))
    const groq = active.find(d => d.model.startsWith('groq/'))
    const mistral = active.find(d => d.model.startsWith('mistral/'))
    // UNIFIED-INTEGRATION FIX-3: 5 activos desde F4.6.3.1 (080748d): el find()
    // de deepseek sigue hallando la entrada del grupo aicf-default (order 2,
    // listada primero en el YAML).
    expect(active.length).toBe(5)
    expect(deepseek?.order).toBe(2) // F4.6.3: lessons explicitas
    expect(gemini?.order).toBe(1) // F4.6.3: default/assessments
    expect(groq?.order).toBe(3)
    expect(mistral?.order).toBe(4)
  })
})

// =============================================================================
// CORRECTIVO DE ESTABILIDAD — Trabajo A — P4-A CONFIG ALIGNMENT (§8: P4A-1…4)
// + semantic-parser fixtures (provable in ANY environment, including the
// pre-P4-A V30 sandbox workbench).
// =============================================================================
describe('P4-A/F4 config alignment — semantic routing contract (correctivo Trabajo A; pins updated by F4)', () => {
  const readActiveYaml = (): string => readFileSync(path.join(process.cwd(), 'litellm-config.yaml'), 'utf-8')

  const drainRealJobs = (): void => {
    for (const j of realJobs) {
      rmSync(path.join(COURSES_ROOT, j.courseId), { recursive: true, force: true })
      void CourseJobStore.delete(j.jobId)
    }
    realJobs.length = 0
    rmSync(path.join(COURSES_ROOT, '_diagnostics'), { recursive: true, force: true })
    resetCooldownGateForTests()
    resetRecentChatDiagnosticsForTests()
  }
  afterEach(() => { drainRealJobs() })

  it('P4A/F4-1. Gemini gemini/gemini-3.6-flash is ACTIVE with order 1 in model_list (F4.6.3)', () => {
    const active = parseActiveModelList(readActiveYaml())
    const gemini = active.find(d => d.model.startsWith('gemini/'))
    expect(gemini?.model).toBe('gemini/gemini-3.6-flash')
    expect(gemini?.modelName).toBe('aicf-default')
    expect(gemini?.order).toBe(1) // F4.6.3: default/assessments
    expect(gemini?.weight).toBe(0.5)
  })

  it('P4A/F4-2. Mistral mistral/mistral-small-latest is ACTIVE with order 4 in model_list (F4.5)', () => {
    const active = parseActiveModelList(readActiveYaml())
    const mistral = active.find(d => d.model.startsWith('mistral/'))
    expect(mistral?.model).toBe('mistral/mistral-small-latest')
    expect(mistral?.modelName).toBe('aicf-default')
    expect(mistral?.order).toBe(4)
  })

  it('P4A/F4-3. NO deployment outside the F4.5-approved pool (deepseek+gemini+groq+mistral) is ACTIVE in model_list', () => {
    const active = parseActiveModelList(readActiveYaml())
    // UNIFIED-INTEGRATION FIX-3: el grupo dedicado deepseek (F4.6.3.1) tambien
    // empieza por 'deepseek/' — sigue dentro del pool aprobado F4.5.
    expect(active.length).toBe(5)
    for (const dep of active) {
      expect(
        dep.model.startsWith('deepseek/') || dep.model.startsWith('gemini/') ||
        dep.model.startsWith('groq/') || dep.model.startsWith('mistral/'),
      ).toBe(true)
    }
  })

  it('P4A-4. the main generation request now asks maxTokens 24,576 (F4.6 reasoning-token contract)', async () => {
    const adapter = new ScriptedAdapter(() => groq429Error())
    const result = await runFailingCourse(adapter, 'course-p4a-t4-phantom')
    expect(result.generationMode).toBe('FAILED')
    expect(adapter.calls[0].maxTokens).toBe(24576) // F4.6: 12,288 → 24,576 (main route)
  })

  // --- Semantic-parser fixtures: environment-independent proof of the logic
  // (the P4-A shape asserted above is EXACTLY the recovery/d2d9a2a shape). ---

  it('P4A-P1. the semantic parser accepts a P4-A-shaped config (recovery d2d9a2a shape), even with comment/format noise', () => {
    const p4aYaml = [
      '# P4-A config (recovery d2d9a2a shape)',
      'model_list:',
      '  # primary deployment',
      '  - model_name: "aicf-default"',
      '    litellm_params:',
      '      model: "gemini/gemini-3.8-flash"   # order 1',
      '      api_key: os.environ/GEMINI_API_KEY',
      '      order: 1',
      '',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      order: 2  # secondary',
      '      model: mistral/mistral-small-latest',
      '      api_key: os.environ/MISTRAL_API_KEY',
      '',
      '  # groq — taken out of the routing pool by P4-A',
      '  # - model_name: aicf-default',
      '  #   litellm_params:',
      '  #     model: groq/qwen/qwen3.8-27b',
      '  #     order: 3',
      '',
      'router_settings:',
      '  routing_strategy: least-busy',
    ].join('\n')
    const check = checkP4ARoutingContract(p4aYaml)
    expect(check.conforms).toBe(true)
    expect(check.geminiActiveOrder1).toBe(true)
    expect(check.mistralActiveOrder2).toBe(true)
    expect(check.groqAbsentFromActive).toBe(true)
  })

  it('P4A-P2. the semantic parser correctly REJECTS the pre-P4-A V30 pool shape (Groq order 1 active)', () => {
    const v30Yaml = [
      'model_list:',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: groq/qwen/qwen3.8-27b',
      '      order: 1',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: gemini/gemini-3.8-flash',
      '      order: 2',
      '      weight: 0.5',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: mistral/mistral-small-latest',
      '      order: 3',
      'router_settings:',
      '  routing_strategy: least-busy',
    ].join('\n')
    const check = checkP4ARoutingContract(v30Yaml)
    expect(check.conforms).toBe(false)
    expect(check.geminiActiveOrder1).toBe(false)
    expect(check.mistralActiveOrder2).toBe(false)
    expect(check.groqAbsentFromActive).toBe(false)
    expect(check.reasons.length).toBe(3)
  })

  it('P4A-P3. comment/format changes do NOT alter the semantics (no SHA fragility)', () => {
    const base = [
      'model_list:',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: gemini/gemini-3.8-flash',
      '      order: 1',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: mistral/mistral-small-latest',
      '      order: 2',
      'router_settings:',
      '  routing_strategy: least-busy',
    ].join('\n')
    // Same ROUTING semantics, different formatting: banner comments, blank
    // lines, quoted scalars, inline comments, extra keys, reordered keys.
    const reformatted = [
      '# operator banner comment — 2026',
      '',
      'model_list:   # routing pool',
      '',
      '  # first',
      '  - model_name: "aicf-default"',
      '    litellm_params:',
      '      api_key: os.environ/GEMINI_API_KEY',
      '      drop_params: true',
      '      model: "gemini/gemini-3.8-flash"',
      '      request_timeout: 120',
      '      order: 1',
      '',
      '  - model_name: \'aicf-default\'',
      '    litellm_params:',
      '      order: 2',
      '      model: \'mistral/mistral-small-latest\'  # secondary',
      '',
      'router_settings:',
      '  routing_strategy: least-busy',
      '  cooldown_time: 30',
    ].join('\n')
    expect(checkP4ARoutingContract(base).conforms).toBe(true)
    expect(checkP4ARoutingContract(reformatted).conforms).toBe(true)
  })

  it('P4A-P4. a commented-out Groq deployment is NOT active (out-of-service semantics, LOTE 5A convention)', () => {
    const yaml = [
      'model_list:',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: gemini/gemini-3.8-flash',
      '      order: 1',
      '  - model_name: aicf-default',
      '    litellm_params:',
      '      model: mistral/mistral-small-latest',
      '      order: 2',
      '  # groq — OUT OF SERVICE (P4-A)',
      '  # - model_name: aicf-default',
      '  #   litellm_params:',
      '  #     model: groq/qwen/qwen3.8-27b',
      '  #     order: 3',
      'router_settings:',
      '  routing_strategy: least-busy',
    ].join('\n')
    const check = checkP4ARoutingContract(yaml)
    expect(check.groqAbsentFromActive).toBe(true)
    expect(check.conforms).toBe(true)
    // The commented-out groq entry is visible as INACTIVE evidence.
    expect(check.inactiveDeployments.some((d) => d.model === 'groq/qwen/qwen3.8-27b')).toBe(true)
  })
})
