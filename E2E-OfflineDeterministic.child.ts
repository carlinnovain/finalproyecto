// =============================================================================
// E2E-OfflineDeterministic.child.ts — AICF V5.2 (mandato 08, Fase B)
// =============================================================================
// CORREDOR E2E_OFFLINE_DETERMINISTIC del pipeline INTERNO REAL:
//
//   brief Premium es-PE/PEN → POST /api/generate-course (route REAL, en
//   proceso) → CourseWorker REAL (FROZEN #7, sin mocks) → research →
//   curriculum → lessons → assessments → quality gates → HTML → ZIP →
//   release/versions/r1.
//
// FRONTERAS EXTERNAS SIMULADAS (adaptadores deterministas — TODAS por
// interceptación de globalThis.fetch, CERO mock.module, CERO red):
//   1. Proveedor LLM (LiteLLM /v1/chat/completions): respondedor
//      determinista dirigido por reglas de marcador
//      (e2e-llm-responses.json); el LiteLLMAdapter REAL y el presupuesto
//      F1 REAL (reserve→call→commit) se ejecutan íntegros.
//   2. Research (Tavily /search y /extract): fixture determinista
//      (e2e-research.json) con 3 fuentes HTTPS del regulador peruano.
//   3. Diagramas (Kroki): SVG determinista.
//   4. Imágenes (aihorde/pollinations): 404 inmediato → fallback SVG local
//      determinista del propio ImageGenerator.
//   Cualquier otra URL externa: bloqueada (599) y registrada — la corrida
//   queda marcada NO-HERMÉTICA si ocurre.
//
// El veredicto se imprime como ÚLTIMA línea de stdout en JSON (clave
// "__VERDICT__"). Los prompts LLM sin regla se registran en
// <tmpdir>/llm-log/ para iterar el respondedor.
// =============================================================================
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'

// --- 1. Entorno (ANTES de importar módulos que lean env) ----------------------

const HERE = __dirname
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicf-e2e-offline-'))
const AUTH = 'e2e-offline-auth-token-3f9a'
process.env.AICF_JOBS_DB_PATH = path.join(tmpDir, 'jobs.db')
process.env.LLM_BUDGET_DB_PATH = path.join(tmpDir, 'budget.db')
process.env.AICF_GENERATION_AUTH = AUTH
process.env.DEFAULT_MODEL = 'aicf-default'
process.env.AICF_FREE_ONLY_PROVIDERS = 'gemini'
process.env.LITELLM_BASE_URL = 'http://litellm-loopback.e2e.internal'
process.env.LITELLM_API_KEY = 'e2e-loopback-key'
process.env.TAVILY_API_KEY = 'e2e-tavily-key'
process.env.KROKI_SERVER_URL = 'http://kroki-loopback.e2e.internal'

// Pool offline: SOLO gemini (1 deployment) — receta WP7 probada; NO se toca
// el litellm-config.yaml protegido (AICF_LITELLM_CONFIG_PATH apunta a tmp).
const poolPath = path.join(tmpDir, 'litellm-config.yaml')
fs.writeFileSync(poolPath, `model_list:
  - model_name: aicf-default
    litellm_params:
      model: gemini/gemini-3.6-flash
      api_key: os.environ/GEMINI_API_KEY
`, 'utf-8')
process.env.AICF_LITELLM_CONFIG_PATH = poolPath

// --- 2. Carga de fixtures y estadísticas de fronteras --------------------------

interface ResearchFixture {
  sources: Array<{ url: string; title: string; snippet: string; raw_content: string }>
}
const researchFx = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-research.json'), 'utf-8')
) as ResearchFixture

interface ResponseRules {
  rules: Array<{ marker: string; response: unknown }>
}
const responseRules = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-llm-responses.json'), 'utf-8')
) as ResponseRules

const llmLogDir = path.join(tmpDir, 'llm-log')
fs.mkdirSync(llmLogDir, { recursive: true })
const boundaryStats = {
  llmCalls: 0,
  llmMatched: 0,
  llmUnmatched: 0,
  tavilySearch: 0,
  tavilyExtract: 0,
  krokiCalls: 0,
  imageBlocked: 0,
  blockedExternal: 0,
  blockedUrls: [] as string[],
}

// --- 3. Respondedor LLM determinista -------------------------------------------
// Orden: cerebro tópico (lecciones) → reglas estáticas (curriculum, juez) →
// registro del prompt sin regla (para iterar).

const { llmBrainRespond } = await import('./e2e-llm-brain')

function llmRespond(system: string, user: string): { content: string; matched: string | null } {
  const brain = llmBrainRespond(system, user)
  if (brain !== null) return { content: brain, matched: 'llm-brain' }
  const hay = `${system}\n${user}`
  for (const rule of responseRules.rules) {
    if (hay.includes(rule.marker)) {
      return {
        content: typeof rule.response === 'string' ? rule.response : JSON.stringify(rule.response),
        matched: rule.marker,
      }
    }
  }
  return { content: '{}', matched: null }
}

// --- 4. Router de fetch (TODAS las fronteras externas) -------------------------

const REAL_FETCH = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input)

  // 4a. LLM loopback (LiteLLMAdapter real → parsea OpenAI shape)
  if (url.includes('litellm-loopback.e2e.internal')) {
    boundaryStats.llmCalls += 1
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const system = String((body.messages as Array<{ role: string; content: string }> | undefined)?.find(m => m.role === 'system')?.content ?? '')
    const user = String((body.messages as Array<{ role: string; content: string }> | undefined)?.find(m => m.role === 'user')?.content ?? '')
    const idx = boundaryStats.llmCalls
    const { content, matched } = llmRespond(system, user)
    if (matched) boundaryStats.llmMatched += 1
    else boundaryStats.llmUnmatched += 1
    // Log completo para iteración del respondedor (fuera del repo)
    fs.writeFileSync(
      path.join(llmLogDir, `prompt-${String(idx).padStart(3, '0')}${matched ? '' : '-UNMATCHED'}.txt`),
      `=== SYSTEM ===\n${system}\n\n=== USER ===\n${user}\n\n=== MODEL ===\n${String(body.model ?? '?')}\n=== MAX_TOKENS ===\n${String(body.max_tokens ?? '?')}\n`
    )
    return new Response(JSON.stringify({
      id: `chatcmpl-e2e-${idx}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: String(body.model ?? 'aicf-default'),
      choices: [{
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 500, completion_tokens: 800, total_tokens: 1300 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // 4b. Tavily /search
  if (url.includes('/search')) {
    boundaryStats.tavilySearch += 1
    return new Response(JSON.stringify({
      query: 'e2e',
      results: researchFx.sources.map(s => ({ title: s.title, url: s.url, content: s.snippet, score: 0.9 })),
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // 4c. Tavily /extract
  if (url.includes('/extract')) {
    boundaryStats.tavilyExtract += 1
    return new Response(JSON.stringify({
      results: researchFx.sources.map(s => ({ url: s.url, raw_content: s.raw_content })),
      failed_results: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // 4d. Kroki (diagramas) — SVG determinista
  if (url.includes('kroki-loopback.e2e.internal')) {
    boundaryStats.krokiCalls += 1
    return new Response(
      `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="120" viewBox="0 0 420 120"><rect width="420" height="120" rx="8" fill="#0f172a"/><text x="210" y="55" fill="#38bdf8" font-family="monospace" font-size="16" text-anchor="middle">Diagrama determinista E2E</text><text x="210" y="85" fill="#94a3b8" font-family="monospace" font-size="12" text-anchor="middle">${createHash('sha256').update(url).digest('hex').slice(0, 12)}</text></svg>`,
      { status: 200, headers: { 'content-type': 'image/svg+xml' } }
    )
  }

  // 4e. Proveedores de imágenes anónimos — bloqueo rápido → fallback SVG local
  if (url.includes('aihorde.net') || url.includes('pollinations.ai') || url.includes('huggingface.co') || url.includes('cloudflareclient.com')) {
    boundaryStats.imageBlocked += 1
    return new Response('offline-e2e', { status: 404 })
  }

  // 4f. Cualquier otra URL externa: BLOQUEADA (hermeticidad US$0)
  boundaryStats.blockedExternal += 1
  boundaryStats.blockedUrls.push(url)
  return new Response(JSON.stringify({ error: 'BLOCKED_BY_E2E_HERMETIC_FETCH_STUB', url }), {
    status: 599,
    headers: { 'content-type': 'application/json' },
  })
}) as typeof fetch

// --- 5. Invocación de la ruta REAL ----------------------------------------------

interface Verdict {
  ok: boolean
  label: 'E2E_OFFLINE_DETERMINISTIC'
  httpStatus: number
  courseId?: string
  jobId?: string
  status?: string
  stage?: string
  qualityScore?: number | null
  premiumScore?: number | null
  premiumDecision?: string | null
  commercialReadinessScore?: number | null
  release?: { revision?: number; status?: string; zipPath?: string; zipSha256?: string } | null
  zipUrl?: string | null
  errorTail?: string
  boundaryStats: typeof boundaryStats
  tmpDir: string
  bodyPreview?: unknown
}

async function main(): Promise<void> {
  const { POST } = await import('@/app/api/generate-course/route')
  const brief = JSON.parse(fs.readFileSync(path.join(HERE, 'e2e-brief.json'), 'utf-8'))

  const req = new NextRequest('http://localhost:3000/api/generate-course', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-aicf-generation-auth': AUTH,
    },
    body: JSON.stringify(brief),
  })

  const t0 = Date.now()
  const res = await POST(req)
  const elapsedMs = Date.now() - t0
  const text = await res.text()
  let body: Record<string, unknown> = {}
  try { body = JSON.parse(text) as Record<string, unknown> } catch { /* respuesta no-JSON */ }

  const verdict: Verdict = {
    ok: res.status === 200 && body.success === true,
    label: 'E2E_OFFLINE_DETERMINISTIC',
    httpStatus: res.status,
    courseId: typeof body.courseId === 'string' ? body.courseId : undefined,
    jobId: typeof body.jobId === 'string' ? body.jobId : undefined,
    status: typeof body.status === 'string' ? body.status : undefined,
    stage: typeof body.stage === 'string' ? body.stage : undefined,
    qualityScore: typeof body.qualityScore === 'number' ? body.qualityScore : null,
    premiumScore: typeof body.premiumScore === 'number' ? body.premiumScore : null,
    premiumDecision: typeof body.premiumDecision === 'string' ? body.premiumDecision : null,
    commercialReadinessScore: typeof body.commercialReadinessScore === 'number' ? body.commercialReadinessScore : null,
    release: (body.release as Verdict['release']) ?? null,
    zipUrl: typeof body.zipUrl === 'string' ? body.zipUrl : null,
    errorTail: text.slice(-2000),
    boundaryStats,
    tmpDir,
    bodyPreview: JSON.parse(JSON.stringify(body)).hasOwnProperty('reasonCode') ? { reasonCode: body.reasonCode, message: body.message } : undefined,
  }

  // ---------------------------------------------------------------------------
  // Fase 2 (mandato B.4/B.5): extracción del ZIP FUERA del proyecto,
  // verificación de estructura/assets/rutas, Viewer sobre los bytes reales
  // y captura de evidencia reproducible.
  // ---------------------------------------------------------------------------
  const extraction: Record<string, unknown> = { ok: false }
  const viewer: Record<string, unknown> = { ok: false }
  const evidence: Record<string, unknown> = {}
  if (verdict.ok && verdict.courseId && verdict.release?.zipPath) {
    const coursesRoot = path.join(process.cwd(), 'experiments', 'fase64', 'courses')
    const courseDir = path.join(coursesRoot, verdict.courseId)
    const zipAbs = path.join(courseDir, verdict.release.zipPath)

    // 2a. Extraer el ZIP en un directorio LIMPIO fuera del proyecto
    const extractDir = path.join(tmpDir, 'extracted')
    fs.mkdirSync(extractDir, { recursive: true })
    const zipBuf = fs.readFileSync(zipAbs)
    const zipSha = createHash('sha256').update(zipBuf).digest('hex')
    // descompresión con el propio runtime (Bun/Node zip no estándar: usar
    // el ZipExporter inverso no existe; usamos 'unzip' vía child_process del
    // propio bun (determinista, sin red))
    const { execFileSync } = await import('node:child_process')
    try {
      execFileSync('unzip', ['-o', '-q', zipAbs, '-d', extractDir], { stdio: 'pipe' })
    } catch {
      // fallback: python3 (entornos sin unzip)
      execFileSync('python3', ['-c',
        'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        zipAbs, extractDir], { stdio: 'pipe' })
    }

    // 2b. Verificar estructura, assets y rutas relativas
    const files: string[] = []
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p2 = path.join(d, e.name)
        if (e.isDirectory()) walk(p2)
        else files.push(path.relative(extractDir, p2))
      }
    }
    walk(extractDir)
    // el ZIP anida todo bajo {courseId}/ — normalizar quitando el prefijo
    const prefix = `${verdict.courseId}/`
    const norm = files.map(f => (f.startsWith(prefix) ? f.slice(prefix.length) : f))
    const hasIndex = norm.includes('delivery/index.html')
    const hasManifest = norm.some(f => f === 'manifest.json' || f === 'delivery/manifest.json' || f.endsWith('/manifest.json'))
    const hasLessons = norm.some(f => f.startsWith('delivery/lessons/'))
    const hasAssets = norm.some(f => f.startsWith('delivery/assets/'))
    const hasQuiz = norm.some(f => f.includes('quiz'))
    const hasExportFormatsDoc = norm.includes('EXPORT-FORMATS.md')
    // rutas relativas: ningún href/src del index debe ser absoluto
    const indexHtml = hasIndex ? fs.readFileSync(path.join(extractDir, prefix, 'delivery/index.html'), 'utf-8') : ''
    const absRefs = (indexHtml.match(/(?:href|src)=["']\//g) ?? []).length
    // assets referenciados existen
    const assetRefs = [...indexHtml.matchAll(/(?:src|href)=["']([^"'?#]+)["']/g)].map(m => m[1]).filter(u => !/^https?:|^data:|^#/.test(u))
    const missingAssets = assetRefs.filter(u => !fs.existsSync(path.join(extractDir, prefix, 'delivery', u.replace(/^\.?\//, ''))))
    // FASE D (mandato 08 §6.5) — localización es-PE/PEN de extremo a extremo:
    // el brief declara country 'pe' (ISO-2); el paquete debe resolver Perú/PEN.
    let localeOk = false
    const localePath = path.join(extractDir, prefix, 'delivery', 'localization', 'locale.json')
    if (fs.existsSync(localePath)) {
      try {
        const locale = JSON.parse(fs.readFileSync(localePath, 'utf-8')) as {
          country?: string; countryCode?: string; locale?: string
          currency?: { code?: string; symbol?: string; formatLocale?: string }
        }
        localeOk = locale.countryCode === 'pe' &&
          (locale.locale === 'es-PE' || String(locale.locale ?? '').startsWith('es')) &&
          locale.currency?.code === 'PEN' &&
          locale.currency?.symbol === 'S/' &&
          locale.currency?.formatLocale === 'es-PE'
        Object.assign(extraction, { localeCheck: { ok: localeOk, country: locale.country, countryCode: locale.countryCode, locale: locale.locale, currency: locale.currency } })
      } catch {
        Object.assign(extraction, { localeCheck: { ok: false, error: 'locale.json ilegible' } })
      }
    } else {
      Object.assign(extraction, { localeCheck: { ok: false, error: 'locale.json ausente' } })
    }

    extraction.ok = hasIndex && hasManifest && hasLessons && hasAssets && hasQuiz && hasExportFormatsDoc && absRefs === 0 && missingAssets.length === 0 && localeOk
    Object.assign(extraction, {
      fileCount: files.length,
      hasIndex, hasManifest, hasLessons, hasAssets, hasQuiz,
      absoluteRefs: absRefs, missingAssets: missingAssets.slice(0, 5),
      zipBytes: zipBuf.byteLength, zipSha256Extracted: zipSha,
      zipSha256MatchesRelease: zipSha === verdict.release?.zipSha256,
      indexBytes: indexHtml.length,
      sampleFiles: files.slice(0, 12),
    })

    // 2c. Viewer sobre los bytes realmente empaquetados: invocar la ruta REAL
    // de preview (lee delivery/index.html del curso y lo sirve con CSP) y
    // comparar los bytes con los del ZIP extraído.
    try {
      const { GET: previewGET } = await import('@/app/api/course/[id]/delivery/preview/route')
      const previewReq = new NextRequest(`http://localhost:3000/api/course/${verdict.courseId}/delivery/preview`, { method: 'GET' })
      const previewRes = await previewGET(previewReq, { params: Promise.resolve({ id: verdict.courseId }) })
      const previewBody = await previewRes.text()
      const previewSha = createHash('sha256').update(previewBody).digest('hex')
      const zipIndexSha = createHash('sha256').update(indexHtml).digest('hex')
      viewer.ok = previewRes.status === 200 && previewSha === zipIndexSha
      Object.assign(viewer, {
        httpStatus: previewRes.status,
        contentType: previewRes.headers.get('content-type'),
        csp: previewRes.headers.get('content-security-policy'),
        previewSha256: previewSha,
        zipIndexSha256: zipIndexSha,
        bytesMatch: previewSha === zipIndexSha,
      })
    } catch (err) {
      viewer.error = String(err)
    }

    // 2d. Evidencia reproducible: copiar zip + reportes clave + manifiesto
    const evidenceDir = path.join(tmpDir, 'evidence')
    fs.mkdirSync(evidenceDir, { recursive: true })
    fs.copyFileSync(zipAbs, path.join(evidenceDir, path.basename(zipAbs)))
    for (const name of ['manifest.json', 'course.json', 'premium-rubric16.json', 'quality-report.json', 'content-quality-report.json', 'course-quality-report.json', 'alignment-map.json', 'research.json', 'assessment-report.json']) {
      const src2 = path.join(courseDir, name)
      if (fs.existsSync(src2)) fs.copyFileSync(src2, path.join(evidenceDir, name))
    }
    const evidenceManifest = {
      label: 'E2E_OFFLINE_DETERMINISTIC',
      generatedAt: new Date().toISOString(),
      brief: JSON.parse(fs.readFileSync(path.join(HERE, 'e2e-brief.json'), 'utf-8')),
      courseId: verdict.courseId,
      jobId: verdict.jobId,
      zip: { path: verdict.release.zipPath, sha256: verdict.release.zipSha256, bytes: zipBuf.byteLength },
      simulatedBoundaries: [
        'Proveedor LLM (LiteLLMAdapter REAL contra http://litellm-loopback.e2e.internal): respondedor determinista por reglas (curriculum/lecciones/quiz/SO corto/juez) + verificador léxico con stemming. Cero llamadas de red reales.',
        'Research (TavilyResearchProvider REAL contra /search y /extract servidos por el stub de fetch): fixture determinista de 16 fuentes (e2e-research.json). Cero llamadas de red reales.',
        'Diagramas (Kroki REAL contra http://kroki-loopback.e2e.internal): SVG determinista por hash de URL.',
        'Imágenes (ImageGenerator REAL): proveedores anónimos bloqueados con 404 inmediato → fallback SVG local determinista del propio generador.',
      ],
      boundaryStats,
      quality: {
        status: verdict.status,
        qualityScore: verdict.qualityScore,
        premiumScore: verdict.premiumScore,
        premiumDecision: verdict.premiumDecision,
        commercialReadinessScore: verdict.commercialReadinessScore,
      },
      extraction, viewer,
    }
    fs.writeFileSync(path.join(evidenceDir, 'EVIDENCE.json'), JSON.stringify(evidenceManifest, null, 2))
    evidence.evidenceDir = evidenceDir
    evidence.evidenceFiles = fs.readdirSync(evidenceDir)
  }

  // Limpieza del almacén de cursos (patrón WP7): la evidencia ya fue copiada
  // a tmpDir/evidence; el curso generado no debe permanecer en el árbol.
  if (verdict.courseId) {
    try {
      const coursesRoot = path.join(process.cwd(), 'experiments', 'fase64', 'courses')
      fs.rmSync(path.join(coursesRoot, verdict.courseId), { recursive: true, force: true })
      // Cursos/ versiones duales (COURSE_STORAGE_DIR por defecto 'Cursos')
      const cursosDir = path.join(process.cwd(), 'Cursos', verdict.courseId)
      if (fs.existsSync(cursosDir)) fs.rmSync(cursosDir, { recursive: true, force: true })
    } catch { /* la limpieza no invalida el veredicto */ }
  }

  const out = {
    ...verdict,
    elapsedMs,
    bodyKeys: Object.keys(body),
    extraction,
    viewer,
    evidence,
  }
  console.log('__VERDICT__' + JSON.stringify(out))
}

void main().catch(err => {
  console.error('CHILD CRASH:', err)
  console.log('__VERDICT__' + JSON.stringify({
    ok: false,
    label: 'E2E_OFFLINE_DETERMINISTIC',
    httpStatus: 0,
    errorTail: String(err?.stack ?? err).slice(-2000),
    boundaryStats,
    tmpDir,
  }))
  process.exitCode = 1
})
