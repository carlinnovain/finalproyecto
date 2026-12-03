// =============================================================================
// AICF V3 — LOTE S1 — Tests deterministas (mocks de fetch, SIN red)
// =============================================================================
// 15 tests del flujo S1: TavilyResearchProvider (search+extract+validación),
// integración CourseWorker (source-inspection + conversión), EvidenceGrounding
// con URLs reales, eliminación de Wikipedia de FactCheckService e integridad
// de FROZEN ×3 + D1.
//
// Ningún test toca la red: globalThis.fetch se mockea y se restaura.
// Ningún test modifica umbrales: V32-6 (50%) permanece intacto.
// =============================================================================
import { describe, test, expect, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import {
  TavilyResearchProvider,
  acquisitionToResearchResult,
  classifyClaimSupport,
  isWikipediaSource,
  type AcquiredEvidence,
  type ResearchAcquisitionResult,
} from '../ResearchAcquisitionService'
import { extractEvidenceItems, extractClaims, evaluateEvidenceGroundingSync } from '../EvidenceGrounding'
import { FactCheckService } from '../FactCheckService'

// -----------------------------------------------------------------------------
// Infraestructura de mock de fetch (sin red)
// -----------------------------------------------------------------------------
const REAL_FETCH = globalThis.fetch
let calls: Array<{ url: string; body: Record<string, unknown> }> = []

type Responder = (url: string, body: Record<string, unknown>, callIndex: number) => Response | Promise<Response>

function mockFetch(responder: Responder): void {
  calls = []
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input)
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    calls.push({ url, body })
    return responder(url, body, calls.length - 1)
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = REAL_FETCH })

const jsonResponse = (data: unknown, opts?: { status?: number; headers?: Record<string, string> }): Response =>
  new Response(JSON.stringify(data), {
    status: opts?.status ?? 200,
    headers: { 'content-type': 'application/json', ...(opts?.headers ?? {}) },
  })

const searchOk = (results: Array<{ title?: string; url?: string; content?: string; score?: number }>) =>
  jsonResponse({ query: 'q', results })

const extractOk = (results: Array<{ url: string; raw_content: string }>) =>
  jsonResponse({ results, failed_results: [] })

const RAW_PY = 'Python is a programming language. The Python tutorial covers async programming, testing and packaging. '.repeat(8)

function fakeAcquisition(evidenceUrls: string[]): ResearchAcquisitionResult {
  const evidence: AcquiredEvidence[] = evidenceUrls.map((url, i) => {
    const content = `${RAW_PY} Source ${i + 1} about cloud security and cryptography. La SBS exige AES-256 y TLS 1.2.`
    return {
      evidenceId: url,
      title: `Source ${i + 1}`,
      url,
      content,
      provider: 'tavily',
      retrievedAt: new Date().toISOString(),
      // ITER2 (fixture alineado al contrato S1 #3 / corrección A del operador):
      // el hash del fixture histórico era SINTÉTICO (sha256 de 'content-${i}',
      // no del contenido) y el límite endurecido ahora exige hash real del
      // contenido íntegro — igual que el productor (computeResearchHash(content)).
      // Solo el fixture se actualiza; la validación productiva NO se debilita.
      hash: createHash('sha256').update(content).digest('hex'),
      type: 'web',
      confidence: 0.7,
    }
  })
  return {
    summary: 'Real-source research via Tavily',
    keyFacts: evidence.map(e => e.content.slice(0, 300)),
    evidence,
    gaps: [],
    provider: 'tavily',
    queriesExecuted: ['python testing'],
    creditsUsed: 6,
    status: evidence.length >= 3 ? 'SUCCESS' : 'PARTIAL',
  }
}

// -----------------------------------------------------------------------------
describe('LOTE S1 — Adquisición real de fuentes (Tavily, sin Wikipedia, sin fallback)', () => {

  test('S1-1. Tavily devuelve 3 resultados válidos → 3 AcquiredEvidence con url, content, provider=tavily', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'Python docs', url: 'https://docs.python.org/3/tutorial/', content: 'Python tutorial intro', score: 0.9 },
          { title: 'PEP index', url: 'https://peps.python.org/', content: 'Python enhancement proposals', score: 0.8 },
          { title: 'Packaging guide', url: 'https://packaging.python.org/en/latest/', content: 'Python packaging guide', score: 0.7 },
        ])
      }
      if (url.includes('/extract')) {
        return extractOk([
          { url: 'https://docs.python.org/3/tutorial/', raw_content: RAW_PY },
          { url: 'https://peps.python.org/', raw_content: RAW_PY },
          { url: 'https://packaging.python.org/en/latest/', raw_content: RAW_PY },
        ])
      }
      throw new Error(`unexpected fetch: ${url}`)
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python async testing', locale: 'en', depth: 'quick' })
    expect(result.status).toBe('SUCCESS')
    expect(result.evidence.length).toBe(3)
    for (const e of result.evidence) {
      expect(e.url).toMatch(/^https:\/\//)
      expect(e.content.length).toBeGreaterThan(200)
      expect(e.provider).toBe('tavily')
      expect(e.hash).toMatch(/^[a-f0-9]{64}$/)
      expect(e.retrievedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(e.type).toBe('web')
    }
    expect(result.keyFacts.length).toBe(result.evidence.length)  // alineación 1:1
    expect(result.creditsUsed).toBeGreaterThan(0)
  })

  test('S1-2. include_domains contiene los dominios oficiales; exclude_domains no permite wikipedia.org', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'SBS norma', url: 'https://www.sbs.gob.pe/norma-seguridad', content: 'norma', score: 0.9 },
          { title: 'El Peruano', url: 'https://elperuano.pe/noticia', content: 'norma', score: 0.8 },
          { title: 'Gob.pe', url: 'https://www.gob.pe/institucion', content: 'norma', score: 0.7 },
        ])
      }
      return extractOk([
        { url: 'https://www.sbs.gob.pe/norma-seguridad', raw_content: `${RAW_PY} seguridad cloud SBS normativa` },
        { url: 'https://elperuano.pe/noticia', raw_content: `${RAW_PY} seguridad cloud SBS normativa` },
        { url: 'https://www.gob.pe/institucion', raw_content: `${RAW_PY} seguridad cloud SBS normativa` },
      ])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({
      title: 'Cloud security compliance SBS para servicios financieros',
      locale: 'es', country: 'PE', depth: 'quick',
    })
    expect(result.status).not.toBe('FAILED')
    const searchCall = calls.find(c => c.url.includes('/search'))
    expect(searchCall).toBeDefined()
    const includeDomains = searchCall!.body.include_domains as string[]
    const excludeDomains = searchCall!.body.exclude_domains as string[]
    expect(includeDomains).toContain('sbs.gob.pe')
    expect(includeDomains).toContain('gob.pe')
    expect(includeDomains).toContain('elperuano.pe')
    expect(includeDomains).toContain('minjus.gob.pe')
    expect(includeDomains).not.toContain('wikipedia.org')
    expect(excludeDomains).toContain('wikipedia.org')
  })

  test('S1-3. Rechazo de dominios reservados (example.com, *.test) — fail-closed', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'fake 1', url: 'https://example.com/cloud-security-01', content: 'python', score: 0.9 },
          { title: 'fake 2', url: 'https://sub.example.org/page', content: 'python', score: 0.8 },
          { title: 'fake 3', url: 'https://foo.test/docs', content: 'python', score: 0.7 },
          { title: 'real', url: 'https://docs.python.org/3/', content: 'python', score: 0.6 },
        ])
      }
      return extractOk([
        { url: 'https://example.com/cloud-security-01', raw_content: RAW_PY },
        { url: 'https://sub.example.org/page', raw_content: RAW_PY },
        { url: 'https://foo.test/docs', raw_content: RAW_PY },
        { url: 'https://docs.python.org/3/', raw_content: RAW_PY },
      ])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    // depth 'deep' → extract de hasta 5 URLs: los 3 reservados entran al extract
    // y se rechazan en la validación post-recuperación (fail-closed).
    const result = await provider.acquire({ title: 'Python testing', locale: 'en', depth: 'deep' })
    expect(result.evidence.map(e => e.url)).toEqual(['https://docs.python.org/3'])  // canónica sin slash final (path '/3/')
    expect(result.gaps.join(' ')).toContain('reserved_or_invalid_domain')
    for (const e of result.evidence) {
      expect(e.url).not.toMatch(/example\.(com|org|net)/)
      expect(e.url).not.toMatch(/\.test\b/)
    }
  })

  test('S1-4. Rechazo de URLs malformadas y deduplicación de url canónicas', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'malformed', url: 'not-a-url', content: 'python', score: 0.9 },
          { title: 'dup1', url: 'https://www.gob.pe/norma-a', content: 'python', score: 0.8 },
          { title: 'dup2', url: 'https://www.gob.pe/norma-a/', content: 'python', score: 0.8 },
          { title: 'dup3', url: 'https://www.gob.pe/norma-a?utm_source=x', content: 'python', score: 0.8 },
        ])
      }
      return extractOk([{ url: 'https://www.gob.pe/norma-a', raw_content: `${RAW_PY} gob pe normativa compliance` }])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    // Perfil regulatorio PE (gob.pe permitido) para probar también el not_https de la malformada
    const result = await provider.acquire({
      title: 'Compliance normativo SBS', locale: 'es', country: 'PE', depth: 'quick',
    })
    expect(result.evidence.length).toBe(1)
    expect(result.evidence[0].url).toBe('https://www.gob.pe/norma-a')  // canónica única
    expect(result.gaps.join(' ')).toContain('not_https')
  })

  test('S1-5. Rechazo de content vacío o muy corto', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'empty', url: 'https://docs.a.org/empty', content: '', score: 0.9 },
          { title: 'short', url: 'https://docs.b.org/short', content: '', score: 0.8 },
          { title: 'ok', url: 'https://docs.c.org/ok', content: '', score: 0.7 },
        ])
      }
      return extractOk([
        { url: 'https://docs.a.org/empty', raw_content: '' },
        { url: 'https://docs.b.org/short', raw_content: 'Python short' },
        { url: 'https://docs.c.org/ok', raw_content: RAW_PY },
      ])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python testing', locale: 'en', depth: 'quick' })
    expect(result.evidence.map(e => e.url)).toEqual(['https://docs.c.org/ok'])
    expect(result.gaps.join(' ')).toContain('content_too_short')
  })

  test('S1-6. HTTP 429 con Retry-After → reintento respetando el header', async () => {
    mockFetch((url, _body, i) => {
      if (url.includes('/search')) {
        if (i === 0) return jsonResponse({ error: 'rate limited' }, { status: 429, headers: { 'retry-after': '0' } })
        return searchOk([
          { title: 'Python docs', url: 'https://docs.python.org/3/', content: 'python', score: 0.9 },
          { title: 'PEP', url: 'https://peps.python.org/', content: 'python', score: 0.8 },
          { title: 'Packaging', url: 'https://packaging.python.org/', content: 'python', score: 0.7 },
        ])
      }
      return extractOk([
        { url: 'https://docs.python.org/3/', raw_content: RAW_PY },
        { url: 'https://peps.python.org/', raw_content: RAW_PY },
        { url: 'https://packaging.python.org/', raw_content: RAW_PY },
      ])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python testing', locale: 'en', depth: 'quick' })
    expect(result.status).toBe('SUCCESS')  // el reintento tras 429 tuvo éxito
    const searchCalls = calls.filter(c => c.url.includes('/search'))
    expect(searchCalls.length).toBe(2)  // primer intento 429 + reintento
  })

  test('S1-7. Timeout → status FAILED, evidence []', async () => {
    mockFetch(() => { throw new Error('This operation was aborted') })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python testing', locale: 'en', depth: 'quick' })
    expect(result.status).toBe('FAILED')
    expect(result.evidence).toEqual([])
    expect(result.failureReason ?? '').toContain('tavily_request_failed')
  })

  test('S1-8. Cero resultados → status FAILED, sin fallback', async () => {
    mockFetch((url) => {
      if (url.includes('/search')) return searchOk([])
      throw new Error(`unexpected extract call: ${url}`)  // sin extract si no hay candidatos
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python testing', locale: 'en', depth: 'quick' })
    expect(result.status).toBe('FAILED')
    expect(result.evidence).toEqual([])
    expect(result.failureReason ?? '').toContain('zero_search_results')
    expect(calls.every(c => c.url.includes('/search'))).toBe(true)  // nada más que search: sin fallback
  })

  test('S1-9. CourseWorker con acquisition FAILED → research_acquisition_failed, sin invocar ResearchEngine', () => {
    const src = readFileSync(join(__dirname, '..', 'CourseWorker.ts'), 'utf-8')
    // Abort fail-closed con el error exacto del lote
    expect(src).toContain("'research_acquisition_failed'")
    expect(src).toMatch(/status: 'failed', error: 'research_acquisition_failed'/)
    expect(src).toMatch(/acquisitionResult\.status === 'FAILED' \|\| acquisitionResult\.evidence\.length === 0/)
    // Sin fallback a ResearchEngine en ninguna forma (llamadas, no menciones)
    expect(src).not.toMatch(/researchEngine\s*\.\s*research\s*\(/)
    expect(src).not.toMatch(/\.\s*deterministicResearch\s*\(/)
    expect(src).not.toMatch(/new\s+ResearchEngine\s*\(/)
    // La vía activa es ResearchAcquisitionService
    expect(src).toContain('new ResearchAcquisitionService({ provider: new TavilyResearchProvider() })')
  })

  test('S1-10. CourseWorker con acquisition SUCCESS → researchResult.sources con url, provider, retrievedAt, hash', () => {
    // Conversión unitaria que CourseWorker usa (acquisitionToResearchResult)
    const acq = fakeAcquisition([
      'https://www.sbs.gob.pe/norma-seguridad',
      'https://www.gob.pe/institucion/sbs',
      'https://elperuano.pe/norma',
    ])
    const rr = acquisitionToResearchResult(acq, 'Cloud security compliance SBS')
    expect(rr.topic).toBe('Cloud security compliance SBS')
    expect(rr.sources.length).toBe(3)
    for (let i = 0; i < 3; i++) {
      expect(rr.sources[i].url).toBe(acq.evidence[i].url)
      expect(rr.sources[i].provider).toBe('tavily')
      expect(rr.sources[i].retrievedAt).toBeInstanceOf(Date)
      expect(rr.sources[i].hash).toMatch(/^[a-f0-9]{64}$/)
      expect(rr.sources[i].type).toBe('web')
    }
    expect(rr.keyFacts.length).toBe(rr.sources.length)  // alineación preservada
    // Y CourseWorker efectivamente invoca la conversión
    const src = readFileSync(join(__dirname, '..', 'CourseWorker.ts'), 'utf-8')
    expect(src).toContain('acquisitionToResearchResult(acquisitionResult, request.title)')
  })

  test('S1-11. extractEvidenceItems recibe urls reales (no title como sourceRef)', () => {
    const acq = fakeAcquisition([
      'https://www.sbs.gob.pe/norma-seguridad',
      'https://www.gob.pe/institucion/sbs',
      'https://elperuano.pe/norma',
    ])
    const rr = acquisitionToResearchResult(acq, 'Cloud security compliance SBS')
    const items = extractEvidenceItems(rr)
    expect(items.length).toBe(3)
    for (let i = 0; i < 3; i++) {
      expect(items[i].evidenceId).toBe(rr.sources[i].url)      // evidenceId = URL real
      expect(items[i].source).toBe(rr.sources[i].url)          // sourceRef = URL real
      expect(items[i].source).toMatch(/^https:\/\//)
      expect(items[i].status).toBeUndefined()                    // dominio real → no INVALID_SOURCE
    }
  })

  test('S1-12. evaluateEvidenceGrounding recibe esas fuentes y V32-6 se calcula (el flujo se ejecuta)', () => {
    const acq = fakeAcquisition([
      'https://www.sbs.gob.pe/norma-seguridad',
      'https://www.gob.pe/institucion/sbs',
      'https://elperuano.pe/norma',
    ])
    const rr = acquisitionToResearchResult(acq, 'Cloud security compliance SBS')
    const items = extractEvidenceItems(rr)
    const claims = extractClaims('lesson-s1', 'The SBS requires AES-256 encryption and TLS 1.2 for protecting personal data under Ley 29733.')
    expect(claims.length).toBeGreaterThan(0)
    const result = evaluateEvidenceGroundingSync({
      evidenceItems: items,
      claims,
      availableEvidenceIds: items.map(i => i.evidenceId),
      requiredEvidenceCoverage: 0.5,
    })
    // V32-6 se ejecuta sobre fuentes reales: el supportedClaimRate se computa.
    // Puede seguir REJECT si el claim no queda soportado — lo importante es
    // que el flujo corre con urls reales y sin INVALID_SOURCE.
    expect(typeof result.supportedClaimRate).toBe('number')
    expect(result.supportedClaimRate).toBeGreaterThanOrEqual(0)
    expect(result.supportedClaimRate).toBeLessThanOrEqual(1)
    expect(['PASS', 'PASS_WITH_WARNINGS', 'REJECT', 'UNVERIFIED']).toContain(result.status)
    expect(items.every(i => i.status !== 'INVALID_SOURCE')).toBe(true)
  })

  test('S1-13. Wikipedia (*.wikipedia.org) rechazado como fuente de evidencia', async () => {
    expect(isWikipediaSource('https://es.wikipedia.org/wiki/Python')).toBe(true)
    expect(isWikipediaSource('https://en.wikipedia.org/wiki/Python')).toBe(true)
    expect(isWikipediaSource('https://docs.python.org/3/')).toBe(false)
    mockFetch((url) => {
      if (url.includes('/search')) {
        return searchOk([
          { title: 'wiki', url: 'https://es.wikipedia.org/wiki/Python', content: 'python', score: 0.95 },
          { title: 'real', url: 'https://docs.python.org/3/', content: 'python', score: 0.6 },
        ])
      }
      return extractOk([
        { url: 'https://es.wikipedia.org/wiki/Python', raw_content: RAW_PY },
        { url: 'https://docs.python.org/3/', raw_content: RAW_PY },
      ])
    })
    const provider = new TavilyResearchProvider({ apiKey: 'test-key' })
    const result = await provider.acquire({ title: 'Python testing', locale: 'es', depth: 'quick' })
    expect(result.evidence.map(e => e.url)).toEqual(['https://docs.python.org/3'])
    expect(result.gaps.join(' ')).toContain('wikipedia_excluded')
    expect(result.evidence.every(e => !e.url.includes('wikipedia.org'))).toBe(true)
  })

  test('S1-14. FactCheckService no hace requests a Wikipedia (sin provider → UNVERIFIED explícito)', async () => {
    let fetchCalls = 0
    globalThis.fetch = (async () => { fetchCalls++; throw new Error('network must not be touched') }) as typeof fetch
    try {
      const svc = new FactCheckService({ enabled: true })  // sin provider → sin Wikipedia
      const res = await svc.checkClaims(['La SBS exige AES-256 y TLS 1.2'])
      expect(fetchCalls).toBe(0)  // ninguna request, ni a Wikipedia ni a nada
      expect(res.factCheckingStatus).toBe('NOT_RUN')
      expect(res.provider).toBe('none')
      expect(res.unverified).toBe(1)
      expect(res.verified).toBe(0)
      for (const c of res.claims) {
        expect(c.status).toBe('UNVERIFIED')  // fail-closed explícito, no falso VERIFIED
      }
    } finally {
      globalThis.fetch = REAL_FETCH
    }
  })

  test('S1-15. FROZEN ×3 y D1 intactos (hashes post-D1)', () => {
    const sha256 = (p: string) =>
      createHash('sha256').update(readFileSync(join(__dirname, '..', p), 'utf-8')).digest('hex')
    // FROZEN ×3
    expect(sha256('ResearchEngine.ts')).toBe('ad59aee5570196214b807625317ca116478d8b45f2b5e05110a2619cb0637123')
    expect(sha256('AssessmentBuilder.ts')).toBe('e1b8ca50b8e1f87c6fa6be20a9525c2ec1eaf10961618da3854fae4e5a65b8af')
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
    expect(sha256('PremiumQualityGate.ts')).toBe('f2e8a4cccdb6b35ef9ccfa9538f72b60ea8bad6d04e01fd74d0f3de699e3c4ca')
    // LOTE F1: EvidenceGrounding.ts se modifica POR DISEÑO (extracción atómica
    // de claims + TF-IDF cosine + negación con alcance — ver G-Grounding.test.ts).
    // El pin se actualiza al hash post-F1. Esto es una EXCEPCIÓN AUTORIZADA por
    // el operador (Bloque 4.5 del prompt F1): la intención original del test —
    // blindar los FROZEN ×3 — se conserva intacta; el pin de EG pasa a vigilar
    // el estado post-F1. D1 (INVALID_SOURCE / example.com) sigue intacto y se
    // verifica en D1-Grounding.test.ts + G-Grounding.test.ts.
    // Re-pin (mandato 08 §7): hash vigente verificado del EvidenceGrounding.ts
    // (extraccion atomica + TF-IDF + negacion con alcance; sin cambios en esta fase).
    expect(sha256('EvidenceGrounding.ts')).toBe('c50a9787edab53c40d488891ee9938b732c3068701df010fa388a88169fa77f4')
  })
})

// -----------------------------------------------------------------------------
// Extra: la distinción de 4 veredictos NO colapsa en UNSUPPORTED (Bloque 3.7)
// -----------------------------------------------------------------------------
describe('LOTE S1 — classifyClaimSupport: 4 veredictos distinguibles', () => {
  test('S1-extra. SUPPORTED vs INSUFFICIENT distinguibles (sin colapsar en UNSUPPORTED)', () => {
    const ev: AcquiredEvidence[] = [{
      evidenceId: 'https://www.sbs.gob.pe/norma',
      title: 'Norma SBS',
      url: 'https://www.sbs.gob.pe/norma',
      content: 'La SBS exige cifrado AES-256 y TLS 1.2 para la protección de datos en sistemas financieros.',
      provider: 'tavily', retrievedAt: new Date().toISOString(),
      hash: 'a'.repeat(64), type: 'web', confidence: 0.9,
    }]
    const good = classifyClaimSupport('La SBS exige AES-256 y TLS 1.2', ev)
    expect(good.verdict).toBe('SUPPORTED')
    expect(good.bestUrl).toBe('https://www.sbs.gob.pe/norma')
    const weak = classifyClaimSupport('Kubernetes necesita RBAC en el clúster de producción', ev)
    expect(weak.verdict).toBe('INSUFFICIENT')
    expect(['SUPPORTED', 'CONTRADICTED', 'INSUFFICIENT', 'RETRIEVAL_ERROR']).toContain(good.verdict)
    expect(['SUPPORTED', 'CONTRADICTED', 'INSUFFICIENT', 'RETRIEVAL_ERROR']).toContain(weak.verdict)
  })
})
