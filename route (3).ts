// =============================================================================
// FASE C (mandato 08 §5) — POST /api/course/[id]/delivery/short-answer/judge
// =============================================================================
// Recorrido del estudiante de respuesta corta:
//   respuesta del estudiante → envío autenticado → ShortAnswerJudge REAL →
//   resultado/feedback → persistencia → visualización (el player renderiza el
//   veredicto que el dashboard reenvía por postMessage).
//
// Seguridad y honestidad:
//   - Misma autorización fail-closed que la ruta delivery: GenerationAuthGuard
//     (token del operador) + allowlist de Origin loopback (defense-in-depth).
//   - La tarea se carga SERVER-SIDE desde short-answer-tasks.json: el cliente
//     NUNCA provee criterios, pesos ni respuestas de referencia (la copia del
//     paquete delivery está redactada).
//   - La respuesta viaja acotada (≤4000 chars, igual que el player) y no se
//     persiste en claro: solo su SHA-256 y el resultado.
//   - Límites documentados: AICF no tiene cuentas de usuario; el progreso es
//     un archivo por curso (student-progress.json) para UN estudiante anónimo
//     por curso — documentado en el reporte de entrega, sin maquillarlo.
//   - El Judge FROZEN (FASE 28B) corre intacto; esta ruta solo lo conecta.
// =============================================================================
import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { checkGenerationAuthFromHeaders } from '@/lib/ai/GenerationAuthGuard'
import { getCourseDir, readCourseFile } from '@/lib/runtime/course/FilesystemCourseStore'
import { ShortAnswerJudge } from '@/lib/runtime/course/ShortAnswerJudge'
import { getProductionAdapter } from '@/lib/ai/AIService'
import type { ShortAnswerAssessmentTask } from '@/lib/runtime/course/ShortAnswerTypes'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const DELIVERY_ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  'http://127.0.0.1:3000',
  'http://localhost:3000',
])

const MAX_ANSWER_CHARS = 4000
const PROGRESS_FILE = 'student-progress.json'

function authorizeDirectRequest(request: NextRequest, source: string): NextResponse | null {
  const denial = checkGenerationAuthFromHeaders(request.headers, source)
  if (denial) {
    return NextResponse.json({ ok: false, error: denial.reason, code: denial.code }, { status: denial.status })
  }
  const requestOrigin = request.headers.get('origin')
  if (requestOrigin !== null && !DELIVERY_ALLOWED_ORIGINS.has(requestOrigin)) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cross-origin Origin not allowed.', code: 'ORIGIN_NOT_ALLOWED' },
      { status: 403 },
    )
  }
  return null
}

interface StudentProgress {
  schemaVersion: 1
  courseId: string
  /** Por assessmentId: resultado del último intento + historial acotado. */
  shortAnswer: Record<string, {
    attempts: number
    lastScore: number
    lastPassed: boolean
    lastFeedback: string
    lastCriterionResults: unknown
    lastJudgedAt: string
    lastAnswerSha256: string
  }>
}

function readProgress(courseId: string): StudentProgress {
  try {
    const raw = readCourseFile(courseId, PROGRESS_FILE)
    if (raw) {
      const parsed = JSON.parse(raw) as StudentProgress
      if (parsed && parsed.shortAnswer) return parsed
    }
  } catch { /* progreso corrupto → reinicia honesto */ }
  return { schemaVersion: 1, courseId, shortAnswer: {} }
}

function writeProgress(courseId: string, progress: StudentProgress): void {
  const dir = getCourseDir(courseId)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `${PROGRESS_FILE}.tmp-${process.pid}`)
  fs.writeFileSync(tmp, JSON.stringify(progress, null, 2), 'utf-8')
  fs.renameSync(tmp, path.join(dir, PROGRESS_FILE))
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const denial = authorizeDirectRequest(request, 'delivery/short-answer/judge')
  if (denial) return denial

  const { id: courseId } = await params
  if (!/^[A-Za-z0-9_-]+$/.test(courseId)) {
    return NextResponse.json({ ok: false, error: 'courseId inválido.', code: 'BAD_COURSE_ID' }, { status: 400 })
  }

  let body: { assessmentId?: unknown; answer?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ ok: false, error: 'Cuerpo JSON inválido.', code: 'BAD_JSON' }, { status: 400 })
  }
  const assessmentId = typeof body.assessmentId === 'string' ? body.assessmentId : ''
  const answer = typeof body.answer === 'string' ? body.answer.trim() : ''
  if (!assessmentId || assessmentId.length > 128) {
    return NextResponse.json({ ok: false, error: 'assessmentId requerido.', code: 'BAD_ASSESSMENT_ID' }, { status: 400 })
  }
  if (!answer) {
    return NextResponse.json({ ok: false, error: 'La respuesta no puede estar vacía.', code: 'EMPTY_ANSWER' }, { status: 422 })
  }
  if (answer.length > MAX_ANSWER_CHARS) {
    return NextResponse.json(
      { ok: false, error: `La respuesta excede el límite de ${MAX_ANSWER_CHARS} caracteres.`, code: 'ANSWER_TOO_LONG' },
      { status: 422 },
    )
  }

  // Tarea completa SERVER-SIDE (la copia delivery está redactada sin clave).
  let task: ShortAnswerAssessmentTask | null = null
  try {
    const raw = readCourseFile(courseId, 'short-answer-tasks.json')
    if (raw) {
      const parsed = JSON.parse(raw) as { tasks?: ShortAnswerAssessmentTask[] }
      task = (parsed.tasks ?? []).find(t => t.assessmentId === assessmentId) ?? null
    }
  } catch { /* sin fuente → 404 abajo */ }
  if (!task) {
    return NextResponse.json(
      { ok: false, error: 'Tarea no encontrada para este curso.', code: 'TASK_NOT_FOUND' },
      { status: 404 },
    )
  }

  // Judge REAL (FASE 28B, intacto). Sin adaptador configurado → 503 honesto.
  let aiAdapter
  try {
    aiAdapter = await getProductionAdapter()
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Proveedor de IA no configurado para el juez (FREE_ONLY).', code: 'JUDGE_UNAVAILABLE' },
      { status: 503 },
    )
  }
  const judge = new ShortAnswerJudge({ aiAdapter })
  let judgment = null
  try {
    judgment = await judge.judge({ task, studentAnswer: answer })
  } catch {
    judgment = null
  }
  if (!judgment) {
    return NextResponse.json(
      { ok: false, error: 'El juez no pudo evaluar la respuesta. Inténtalo de nuevo.', code: 'JUDGE_FAILED' },
      { status: 502 },
    )
  }

  // Persistencia coherente con el mecanismo disponible (archivo por curso,
  // un estudiante anónimo por curso — límite documentado).
  const progress = readProgress(courseId)
  const prev = progress.shortAnswer[assessmentId]
  progress.shortAnswer[assessmentId] = {
    attempts: (prev?.attempts ?? 0) + 1,
    lastScore: judgment.overallScore,
    lastPassed: judgment.passed,
    lastFeedback: judgment.feedback,
    lastCriterionResults: judgment.criterionResults,
    lastJudgedAt: new Date().toISOString(),
    lastAnswerSha256: createHash('sha256').update(answer, 'utf-8').digest('hex'),
  }
  try {
    writeProgress(courseId, progress)
  } catch {
    // La persistencia falló pero el veredicto es válido: se informa el estado.
    return NextResponse.json({
      ok: true,
      verdict: judgment,
      progressPersisted: false,
      progressNote: 'El veredicto no pudo persistirse en el servidor; el player lo conserva localmente.',
    })
  }

  return NextResponse.json({ ok: true, verdict: judgment, progressPersisted: true })
}
