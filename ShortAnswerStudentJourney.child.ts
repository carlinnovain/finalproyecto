// =============================================================================
// ShortAnswerStudentJourney.child.ts — FASE C (mandato 08 §5, Gate C)
// =============================================================================
// Recorrido completo del estudiante de respuesta corta, con Judge REAL:
//   respuesta → envío autenticado → ShortAnswerJudge (FASE 28B intacto) →
//   resultado/feedback → persistencia (student-progress.json) → visualización
//   (markup del player con veredicto restaurable).
//
// Frontera simulada (determinista, sin red): el proveedor LLM del juez
// (LiteLLMAdapter REAL contra loopback con stub de fetch). El veredicto del
// juez se deriva de marcadores en la respuesta del estudiante.
// =============================================================================
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { NextRequest } from 'next/server'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicf-sa-journey-'))
const AUTH = 'sa-journey-auth-token-9d4c'
const COURSE_ID = `course-sa-journey-${process.pid}`

process.env.AICF_JOBS_DB_PATH = path.join(tmpDir, 'jobs.db')
process.env.LLM_BUDGET_DB_PATH = path.join(tmpDir, 'budget.db')
process.env.AICF_GENERATION_AUTH = AUTH
process.env.DEFAULT_MODEL = 'aicf-default'
process.env.AICF_FREE_ONLY_PROVIDERS = 'gemini'
process.env.LITELLM_BASE_URL = 'http://litellm-loopback-sa.test'
process.env.LITELLM_API_KEY = 'sa-journey-loopback-key'

const poolPath = path.join(tmpDir, 'litellm-config.yaml')
fs.writeFileSync(poolPath, `model_list:
  - model_name: aicf-default
    litellm_params:
      model: gemini/gemini-3.6-flash
      api_key: os.environ/GEMINI_API_KEY
`, 'utf-8')
process.env.AICF_LITELLM_CONFIG_PATH = poolPath

// --- Stub de fetch: SOLO el loopback LLM del juez; todo lo demás bloqueado ---
const REAL_FETCH = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input)
  if (!url.includes('litellm-loopback-sa.test')) {
    return new Response(JSON.stringify({ error: 'BLOCKED_BY_SA_JOURNEY_STUB', url }), { status: 599 })
  }
  const body = init?.body ? JSON.parse(String(init.body)) : {}
  const user = String((body.messages as Array<{ role: string; content: string }> | undefined)?.find(m => m.role === 'user')?.content ?? '')
  if (user.includes('JUEZ-CAE')) {
    return new Response('upstream boom', { status: 500 })
  }
  let content: string
  if (user.includes('BASURA-JSON')) {
    content = 'esto no es json {{{'
  } else {
    const ids = [...user.matchAll(/"criterionId"\s*:\s*"(c\d+)"/g)].map(m => m[1])
    const criterionIds = ids.length > 0 ? ids : ['c1', 'c2', 'c3']
    let criterionResults: Array<Record<string, unknown>>
    if (user.includes('RESPUESTA-PARCIAL')) {
      criterionResults = criterionIds.map((c, i) => ({
        criterionId: c,
        status: i === 0 ? 'SATISFIED' : 'NOT_SATISFIED',
        evidenceFound: i === 0 ? 'criterio principal citado' : '',
        rationale: i === 0 ? 'El estudiante citó el criterio principal.' : 'No hay evidencia del criterio.',
        confidence: 'HIGH',
      }))
    } else if (user.includes('RESPUESTA-INCORRECTA')) {
      criterionResults = criterionIds.map(c => ({
        criterionId: c, status: 'NOT_SATISFIED', evidenceFound: '',
        rationale: 'La respuesta no abordó el criterio.', confidence: 'HIGH',
      }))
    } else {
      criterionResults = criterionIds.map(c => ({
        criterionId: c, status: 'SATISFIED',
        evidenceFound: `evidencia de ${c} presente`,
        rationale: 'El estudiante abordó el criterio con evidencia.', confidence: 'HIGH',
      }))
    }
    content = JSON.stringify({ criterionResults })
  }
  return new Response(JSON.stringify({
    id: 'chatcmpl-sa', object: 'chat.completion', created: 0, model: 'aicf-default',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

// --- Fixture: curso con una tarea SA (criterios y pesos conocidos) -----------
const COURSES_ROOT = path.join(process.cwd(), 'experiments', 'fase64', 'courses')
const courseDir = path.join(COURSES_ROOT, COURSE_ID)
fs.mkdirSync(courseDir, { recursive: true })
const TASK = {
  assessmentId: 'sa-assess-001',
  objectiveId: 'obj-m1l2-05',
  modality: 'short_answer',
  taskPrompt: 'Dado el siguiente escenario: una billetera recibe un intento de fraude externo por QR. Aplica la definición de riesgo operacional de la SBS al caso e indica cómo registrar el evento.',
  referenceAnswer: 'Es fraude externo: intención dolosa de atacante externo. El registro consigna categoría fraude externo, pérdida evitada, control detectado (MFA) y evidencia.',
  atomicCriteria: [
    { criterionId: 'c1', description: 'Clasifica el evento como fraude externo citando la intención dolosa del atacante externo', weight: 0.4, evidenceIndicators: ['fraude externo', 'intención dolosa'] },
    { criterionId: 'c2', description: 'Indica la pérdida evitada y el monto intentado como campos del registro', weight: 0.3, evidenceIndicators: ['pérdida evitada'] },
    { criterionId: 'c3', description: 'Identifica el control que detectó el evento (autenticación multifactor)', weight: 0.3, evidenceIndicators: ['autenticación multifactor'] },
  ],
  expectedEvidence: ['fraude externo', 'pérdida evitada', 'MFA'],
  successThreshold: 0.7,
}
fs.writeFileSync(path.join(courseDir, 'short-answer-tasks.json'), JSON.stringify({
  phase: 'FASE 30.5C', judgeInvoked: false, judgeNote: 'runtime-only', generatedAt: '2026-12-03T00:00:00.000Z',
  totalObjectives: 1, tasksGenerated: 1, tasksFailed: 0, maxAttemptsPerObjective: 3,
  tasks: [TASK], failures: [], regenerationResults: [],
}, null, 2))
fs.writeFileSync(path.join(courseDir, 'manifest.json'), JSON.stringify({
  projectId: COURSE_ID, version: 1, jobId: `job-${COURSE_ID}`, status: 'completed',
  title: 'Curso SA — Fixture',
  qualityScore: 90, premiumScore: 92, premiumDecision: 'APPROVED', fallbackPct: 0,
  assessmentCoveragePct: 90, reviewStatus: 'PENDING',
}))
fs.writeFileSync(path.join(courseDir, 'course.json'), JSON.stringify({
  content: '# Curso SA', metadata: { title: 'Curso SA', locale: 'es-PE', country: 'pe' },
}))
fs.writeFileSync(path.join(courseDir, 'lesson-1.md'), '## Bienvenida\n\nContenido de la lección de prueba con oraciones suficientes.')
fs.writeFileSync(path.join(courseDir, 'quiz.json'), '[]')
fs.writeFileSync(path.join(courseDir, 'alignment-map.json'), JSON.stringify({
  totalObjectives: 1, direct: 1, indirect: 0, uncovered: 0, directPct: 100,
  assessmentCoveragePct: 100, entries: [],
}))

const results: Record<string, unknown> = {}
let passed = 0
let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) { passed++; results[name] = 'PASS' }
  else { failed++; results[name] = detail === undefined ? 'FAIL' : `FAIL: ${String(detail).slice(0, 200)}` }
}

async function main(): Promise<void> {
  // =========================================================================
  // 1) BUILDER: paquete con SA redactado + player con interfaz SA
  // =========================================================================
  const { buildHTML5LearnerPackage } = await import('@/lib/runtime/course/delivery/HTML5LearnerPackageBuilder')
  const pkg = buildHTML5LearnerPackage(COURSE_ID)
  const saPath = path.join(pkg.packagePath, 'assessments', 'short-answer.json')
  const saRedacted = JSON.parse(fs.readFileSync(saPath, 'utf-8')) as { tasks: Array<Record<string, unknown>> }
  const r = saRedacted.tasks[0] ?? {}
  check('builder: redaccion sin referenceAnswer', r.referenceAnswer === undefined)
  check('builder: redaccion sin atomicCriteria', r.atomicCriteria === undefined)
  check('builder: redaccion sin successThreshold', r.successThreshold === undefined)
  check('builder: redaccion conserva taskPrompt', typeof r.taskPrompt === 'string' && r.taskPrompt.length > 20)
  check('builder: redaccion conserva criteria descripciones', Array.isArray(r.criteria) && r.criteria.length === 3)
  const idx = fs.readFileSync(path.join(pkg.packagePath, 'index.html'), 'utf-8')
  check('player: seccion sa-view presente', idx.includes('id="sa-view"'))
  check('player: textarea SA presente', idx.includes('sa-input-'))
  check('player: motor postMessage presente', idx.includes("type: 'aicf:sa-submit'") && idx.includes("'aicf:sa-verdict'"))
  check('player: datos SA inline redactados', idx.includes('window.__AICF_SA__') && !idx.includes('referenceAnswer'))
  check('player: MCQ intacto (quiz-view + submit)', idx.includes('id="quiz-view"') && idx.includes('id="quiz-submit"'))
  check('player: restauracion de veredicto previo', idx.includes('saVerdicts'))

  // =========================================================================
  // 2) RUTA DIRECTA del juez: autenticación, validación, judge, persistencia
  // =========================================================================
  const { POST } = await import('@/app/api/course/[id]/delivery/short-answer/judge/route')
  const req = (body: unknown, opts: { auth?: boolean; origin?: string } = {}): NextRequest => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (opts.auth !== false) headers.set('x-aicf-generation-auth', AUTH)
    if (opts.origin !== undefined) headers.set('origin', opts.origin)
    return new NextRequest(`http://localhost:3000/api/course/${COURSE_ID}/delivery/short-answer/judge`, {
      method: 'POST', headers, body: JSON.stringify(body),
    })
  }
  const post = async (body: unknown, opts?: { auth?: boolean; origin?: string }): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await POST(req(body, opts), { params: Promise.resolve({ id: COURSE_ID }) })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  let out = await post({ assessmentId: 'sa-assess-001', answer: 'x' }, { auth: false })
  check('ruta: 403 sin token', out.status === 403, out.status)
  out = await post({ assessmentId: 'sa-assess-001', answer: 'x' }, { origin: 'https://evil.example' })
  check('ruta: 403 cross-origin', out.status === 403, out.status)
  out = await post({ answer: 'x' })
  check('ruta: 400 sin assessmentId', out.status === 400, out.status)
  out = await post({ assessmentId: 'sa-assess-001', answer: '   ' })
  check('ruta: 422 respuesta vacía', out.status === 422, out.status)
  out = await post({ assessmentId: 'sa-assess-001', answer: 'a'.repeat(4001) })
  check('ruta: 422 excede límite 4000', out.status === 422, out.status)
  out = await post({ assessmentId: 'no-existe', answer: 'respuesta' })
  check('ruta: 404 tarea desconocida', out.status === 404, out.status)

  // Correcta: todos SATISFIED → score 1.0 ≥ 0.7 → passed
  out = await post({ assessmentId: 'sa-assess-001', answer: 'RESPUESTA-CORRECTA: es fraude externo con intención dolosa; se registra pérdida evitada y el control MFA lo detectó.' })
  const v1 = out.body.verdict as Record<string, unknown> | undefined
  check('ruta: 200 respuesta correcta', out.status === 200, out.status)
  check('ruta: veredicto passed=true', v1?.passed === true, JSON.stringify(v1)?.slice(0, 120))
  check('ruta: veredicto sin referenceAnswer', JSON.stringify(out.body).includes('referenceAnswer') === false)
  check('ruta: feedback presente', typeof v1?.feedback === 'string' && (v1.feedback as string).length > 0)
  check('ruta: criterionResults presentes', Array.isArray(v1?.criterionResults) && (v1?.criterionResults as unknown[]).length === 3)

  // Progreso persistido (recuperable)
  const prog = JSON.parse(fs.readFileSync(path.join(courseDir, 'student-progress.json'), 'utf-8'))
  const rec = prog.shortAnswer?.['sa-assess-001']
  check('persistencia: attempts=1 tras primer envío', rec?.attempts === 1, JSON.stringify(rec)?.slice(0, 100))
  check('persistencia: lastScore=1.0', rec?.lastScore === 1.0)
  check('persistencia: respuesta NO en claro (solo sha256)', !JSON.stringify(prog).includes('RESPUESTA-CORRECTA') && typeof rec?.lastAnswerSha256 === 'string')

  // Parcial: 1/3 SATISFIED → score 0.4 < 0.7 → no passed
  out = await post({ assessmentId: 'sa-assess-001', answer: 'RESPUESTA-PARCIAL: solo menciono el fraude externo.' })
  const v2 = out.body.verdict as Record<string, unknown> | undefined
  check('ruta: parcial passed=false', out.status === 200 && v2?.passed === false, JSON.stringify(v2)?.slice(0, 120))

  // Incorrecta: todos NOT_SATISFIED
  out = await post({ assessmentId: 'sa-assess-001', answer: 'RESPUESTA-INCORRECTA: no sé.' })
  const v3 = out.body.verdict as Record<string, unknown> | undefined
  check('ruta: incorrecta score=0', v3?.overallScore === 0, JSON.stringify(v3)?.slice(0, 100))

  // Doble envío consecutivo: permitido y contabilizado (reintento honesto)
  out = await post({ assessmentId: 'sa-assess-001', answer: 'RESPUESTA-CORRECTA segunda vez: fraude externo, pérdida evitada, MFA.' })
  check('ruta: reintento (doble envío) 200', out.status === 200, out.status)
  const prog2 = JSON.parse(fs.readFileSync(path.join(courseDir, 'student-progress.json'), 'utf-8'))
  check('persistencia: attempts incrementado (doble envío)', prog2.shortAnswer?.['sa-assess-001']?.attempts === 4, prog2.shortAnswer?.['sa-assess-001']?.attempts)

  // Fallo del juez: LLM 500 → 502 honesto
  out = await post({ assessmentId: 'sa-assess-001', answer: 'JUEZ-CAE: respuesta válida pero el proveedor falla.' })
  check('ruta: 502 fallo del juez', out.status === 502, out.status)
  // JSON basura del juez → 502
  out = await post({ assessmentId: 'sa-assess-001', answer: 'BASURA-JSON: el juez devuelve algo ilegible.' })
  check('ruta: 502 juez ilegible', out.status === 502, out.status)

  // =========================================================================
  // 3) BFF: sesión del dashboard (401 sin sesión; 200 con sesión válida)
  // =========================================================================
  const bff = await import('@/app/api/bff/delivery/[courseId]/short-answer/judge/route')
  const bffReq = (body: unknown, cookie?: string): NextRequest => {
    const headers = new Headers({ 'content-type': 'application/json', origin: 'http://localhost:3000' })
    if (cookie) headers.set('cookie', `aicf-session=${cookie}`)
    return new NextRequest(`http://localhost:3000/api/bff/delivery/${COURSE_ID}/short-answer/judge`, {
      method: 'POST', headers, body: JSON.stringify(body),
    })
  }
  let res = await bff.POST(bffReq({ assessmentId: 'sa-assess-001', answer: 'x' }), { params: Promise.resolve({ courseId: COURSE_ID }) })
  check('bff: 401 sin sesión', res.status === 401, res.status)
  const sessionRoute = await import('@/app/api/bff/session/route')
  const sres = await sessionRoute.POST(new NextRequest('http://localhost:3000/api/bff/session', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify({ operatorToken: AUTH }),
  }))
  const sc = sres.headers.get('set-cookie') ?? ''
  const cookie = /aicf-session=([^;]+)/.exec(sc)?.[1] ?? ''
  check('bff: sesión creada', sres.status === 200 && cookie.length > 0, sres.status)
  res = await bff.POST(bffReq({ assessmentId: 'sa-assess-001', answer: 'RESPUESTA-CORRECTA vía BFF: fraude externo con pérdida evitada y MFA.' }, cookie), { params: Promise.resolve({ courseId: COURSE_ID }) })
  const bffBody = (await res.json()) as Record<string, unknown>
  check('bff: 200 con sesión válida + veredicto', res.status === 200 && bffBody.ok === true && (bffBody.verdict as Record<string, unknown>)?.passed === true, res.status)

  console.log('__VERDICT__' + JSON.stringify({ passed, failed, results }))
}

void main().catch(err => {
  console.error('CHILD CRASH:', err)
  console.log('__VERDICT__' + JSON.stringify({ passed, failed: failed + 1, results, crash: String(err).slice(0, 300) }))
}).finally(() => {
  try { fs.rmSync(courseDir, { recursive: true, force: true }) } catch { /* noop */ }
})
