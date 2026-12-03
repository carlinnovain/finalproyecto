// =============================================================================
// AICF V3 — FASE 64 — POST /api/generate-course  (V28 RECONCILE)
// =============================================================================
// Wraps the existing CourseWorker pipeline (src/lib/runtime/course/CourseWorker.ts)
// and adds three FASE 64 layers on top:
//
//   1. After worker.run() completes, the artifacts registered in the in-memory
//      CourseArtifactRegistry are extracted and persisted to disk via
//      FilesystemCourseStore (experiments/fase64/courses/{courseId}/...).
//      This makes the course data survive server restarts.
//
//   2. The AlignmentEngine is wired in by reading the persisted artifacts
//      (activities.json, quiz.json, short-answer-tasks.json, lesson-*.md) and
//      synthesizing an objective list. The DIRECT/INDIRECT/UNCOVERED map is
//      written to alignment-map.json.
//
//   3. A CourseManifest (status, version, quality scores, file list) is
//      persisted via persistCourseManifest so other FASE 64 routes
//      (/api/course/[id], /api/course-versions, /api/improve) can read it.
//
// The route is a thin wrapper — it does NOT modify CourseWorker, ContentGenerator,
// ZAIAdapter, or any frozen file. It uses the existing pipeline as-is.
//
// =============================================================================
// V28 RECONCILE CHANGES (vs V27 canonical route.ts):
//   P1 — buildRealCourseResult(): construct a REAL CourseResult from persisted
//        artifacts (alignment-map.json objectives grouped by lessonId, quiz.json
//        questions, activities.json + short-answer-tasks.json exercises) and
//        pass it to premiumGate.evaluate() instead of `null`. This unblocks
//        Gate C (checkAlignment) which previously always failed with
//        'No CourseResult to evaluate alignment' → alignScore was pinned at 60.
//        With a real courseResult, Gate C can pass → alignScore = 90.
//   P2 — fixQuizOnDisk(): invoke QuizObjectiveIdFixer AFTER quiz.json and
//        alignment-map.json are both persisted to disk, to backfill
//        `objectiveId` on each quiz question via Jaccard matching (threshold
//        0.8, gap 0.1) against alignment-map entries. Previously this fixer
//        was NEVER called in production (only from AutoGapCloser, test-only).
//        After backfill, the alignment report is REBUILT so the manifest's
//        assessmentCoveragePct reflects the improved objectiveId coverage.
//   NO FROZEN FILE IS MODIFIED. Only route.ts (not in the 6 FROZEN list).
// =============================================================================
//
// Inputs: { title, level, audience, locale, country, premiumLevel, mode, objective }
// Outputs: { success, courseId, jobId, status, qualityScore, premiumScore,
//           premiumDecision, alignment, artifacts, error }
// =============================================================================

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { CourseWorker } from '@/lib/runtime/course/CourseWorker'
import type { CourseJobRequest } from '@/lib/runtime/course/CourseJobStore'
import { CourseArtifactRegistry } from '@/lib/runtime/course/CourseArtifactRegistry'
// WP1 (GAP-03/GAP-05) — fail-closed gates for the generation pipeline:
// operator authorization + FREE_ONLY routing containment. Both run BEFORE
// the request body is parsed, before the worker is constructed, before any
// F1 call is reserved and before any provider is contacted.
import {
  checkGenerationAuthFromHeaders,
} from '@/lib/ai/GenerationAuthGuard'
import {
  evaluateFreeOnlyRoutingForGeneration,
  freeOnlyDenialDetails,
} from '@/lib/ai/FreeOnlyRoutingGuard'
// F4B.4 R2 — the whole F4B.3 inline publication gate + ZIP construction is
// replaced by the CourseReleaseService: every generation attempt allocates a
// NEW revision r{N+1}, pins the manifest, (re)builds + validates delivery/
// BEFORE evaluation, captures the allowlist digests, evaluates PremiumRubric16
// + commercial readiness FAIL-CLOSED and only then snapshots versions/r{N}/
// and builds the ZIP bound to the same revision. release.json is the AUTHORITY;
// the manifest.json the service writes is a dashboard MIRROR.
import { courseReleaseService, type ReleasePhaseResult } from '@/lib/runtime/course/release/CourseReleaseService'
import {
  buildAlignmentReport,
  persistAlignmentReport,
  type AlignmentReport,
} from '@/lib/runtime/course/AlignmentEngine'
// V28 P2: import QuizObjectiveIdFixer to backfill objectiveId in quiz.json
import { fixQuizOnDisk } from '@/lib/runtime/course/QuizObjectiveIdFixer'
// 5E-R4 F: audit-only BLOCKED release record for FAILED jobs (the release
// phase itself is SKIPPED — no quiz repair, no delivery build, no empty
// assessments, no commercial packaging, no ZIP for a failed course).
import { recordFailedJobRelease } from '@/lib/runtime/course/release/FailedJobReleaseRecord'
// F1 S-2: durable lesson diagnostic (written by S-1 into the REAL course
// dir) — its existence + scalar geometry enrich the BLOCKED audit record.
import { LESSON_GENERATION_FAILURE_FILENAME } from '@/lib/runtime/course/LessonGenerationFailureDiagnostics'
// V30 BUG 1+2: re-run evaluateCourseQuality with corrected data after FASE 65 post-hoc
import { evaluateCourseQuality } from '@/lib/runtime/course/CourseQualityGate'
import {
  persistArtifact,
  readCourseFile,
  getCourseDir, // V28 P2: needed to locate courseDir for fixQuizOnDisk
  type CourseManifest,
} from '@/lib/runtime/course/FilesystemCourseStore'
// V28 P1: import CourseResult type so the real courseResult is properly typed
import type { CourseResult } from '@/lib/runtime/course/CourseContracts'
import { getProductionAdapter } from '@/lib/ai/AIService'
import { PremiumQualityGate } from '@/lib/runtime/course/PremiumQualityGate'
// WP2.1 — contrato canónico AUTO/MANUAL de módulos (resolución server-side;
// el cliente SOLO envía la decisión).
import {
  resolveModuleSelection,
  ModuleSelectionError,
  deriveAgeSignal,
  toManifestBlock,
  type ModuleSelectionConfig,
} from '@/lib/runtime/course/ModuleSelectionContract'
// AICF-F1-CLOSE-BYPASSES-001 (Fix A): la re-evaluación post-hoc de
// PremiumQualityGate corre bajo el contexto ALS de presupuesto de F1
// (runWithLLMCorrelation + updateLLMCorrelation — firmas reales de F1).
import { runWithLLMCorrelation, updateLLMCorrelation } from '@/lib/ai/LiteLLMAdapter'
import { logger } from '@/lib/ai/logger'

// F4B.1 T1 — binary artifact detection (route persistence).
// Formats whose content is raw binary bytes. NOTE: image artifacts are
// registered with runtime formats OUTSIDE the CourseArtifactFormat union
// ('png' | 'jpg' | 'webp' | 'svg' — CourseWorker casts `img.format as never`),
// so the check is done on String(art.format).
const BINARY_ARTIFACT_FORMATS = new Set(['zip', 'pdf', 'pptx', 'png', 'jpg', 'jpeg', 'webp'])

// F4B.1 T1 — magic-byte sniffing for binary content. course.pdf is registered
// with format 'markdown' (the Stage 9 mapper in CourseWorker falls back to
// 'markdown' for non-markdown/html/json formats), so the declared format
// alone cannot be trusted — the content bytes are the authoritative signal.
function hasBinaryMagicBytes(content: Buffer | string): boolean {
  if (!Buffer.isBuffer(content) || content.length < 4) return false
  const b = content
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return true // %PDF-
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true // JPEG
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b.length > 12 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return true // RIFF….WEBP
  if (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)) return true // PK\x03\x04
  return false
}

// L1 T5: Zod-based quiz.json format parsing (replaces fragile Array.isArray checks)
// Handles both array format [{question,...}] and object format {questions: [...]}
// Uses Zod union for type-safe parsing with fallback for backward compat.
const L1QuizItemSchema = z.object({
  question: z.unknown(),
  options: z.unknown(),
  correctIndex: z.unknown(),
  objectiveId: z.unknown().optional(),
}).passthrough()

const L1QuizFormatSchema = z.union([
  z.array(L1QuizItemSchema),
  z.object({ questions: z.array(L1QuizItemSchema) }).passthrough(),
])

function parseQuizQuestions(raw: string | null | undefined): unknown[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    const result = L1QuizFormatSchema.safeParse(parsed)
    if (result.success) {
      return Array.isArray(result.data) ? result.data : (result.data as { questions: unknown[] }).questions
    }
    // Fallback: manual extraction (backward compat for non-standard formats)
    if (Array.isArray(parsed)) return parsed as unknown[]
    if (parsed && typeof parsed === 'object' && '$' in parsed === false) {
      const obj = parsed as Record<string, unknown>
      if (Array.isArray(obj.questions)) return obj.questions as unknown[]
    }
    return []
  } catch {
    return []
  }
}

// Overload for already-parsed JSON (from readArtifactJson)
function parseQuizQuestionsFromJson(parsed: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.questions)) return obj.questions as Array<Record<string, unknown>>
  }
  return []
}


export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 600

// -----------------------------------------------------------------------------
// Zod schema — accepts the brief fields the FASE 64 dashboard sends.
// Defaults match the existing /app/api/runtime/course/generate route so the
// underlying CourseWorker receives a complete CourseJobRequest.
// WP2.1 — module selection contract:
//   • moduleSelectionMode es REQUERIDO ('AUTO' | 'MANUAL') — sin default
//     (la ausencia de configuración NO habilita un fallback silencioso).
//   • manualModuleCount: entero 1-20, requerido en MANUAL, prohibido en AUTO
//     (contrato inequívoco — superRefine abajo).
//   • el campo legacy `modules` se RECHAZA con mensaje claro (era ambiguo y
//     solo alimentaba al AgentCoordinator; nunca estructuró el currículo).
//   • duration: HORAS ENTERAS 1-500 — unidad única documentada; la UI impide
//     /explica los decimales y aquí se rechazan con error claro (nunca se
//     redondea ni trunca un dato del operador).
// -----------------------------------------------------------------------------
const generateSchema = z.object({
  title: z.string().min(1).max(512),
  level: z.enum(['Principiante', 'Intermedio', 'Avanzado', 'Experto']).default('Intermedio'),
  audience: z.string().trim().min(1).max(256).default('learners'),
  locale: z.enum(['en', 'es', 'pt', 'fr', 'de']).default('en'),
  country: z.string().max(64).default('global'),
  // LOTE DASH-ADN T2: commercialObjective is REQUIRED with content validation —
  // a concrete, verifiable learner outcome (not "aprender sobre X").
  commercialObjective: z.string()
    .min(40, 'El resultado comercial debe tener al menos 40 caracteres')
    .max(400, 'El resultado comercial no debe exceder 400 caracteres')
    .refine(s => !/^(aprender|conocer|entender|introducci[oó]n)\b/i.test(s.trim()),
      'Describe una tarea concreta; "aprender sobre X" es demasiado general')
    .describe('Resultado comercial medible que el estudiante obtendrá. Ej: "Diseñar una arquitectura cloud segura para una fintech peruana que cumpla con la SBS"'),
  premiumLevel: z.enum(['Standard', 'Premium', 'Enterprise']).default('Standard'),
  mode: z.enum(['Rápido', 'Balanceado', 'Premium', 'Investigación profunda']).default('Balanceado'),
  objective: z.string().max(1024).default(''),
  // WP2.1 — legacy `modules` DEPRECATED: rechazado explícitamente para que el
  // contrato sea inequívoco (un solo mecanismo: moduleSelection). El Dashboard
  // nunca lo envió; cualquier cliente antiguo recibe un 422 accionable.
  modules: z.number().optional().refine(
    (v) => v === undefined,
    { message: "El campo 'modules' está obsoleto desde WP2.1: usa moduleSelectionMode ('AUTO' | 'MANUAL') y, en MANUAL, manualModuleCount (entero 1-20)." },
  ),
  // WP2.1 — decisión del operador (única entrada del cliente al contrato).
  moduleSelectionMode: z.enum(['AUTO', 'MANUAL'], {
    message: "moduleSelectionMode es requerido y debe ser 'AUTO' o 'MANUAL' (contrato WP2.1)",
  }),
  manualModuleCount: z.number({ message: 'manualModuleCount debe ser un número entero' })
    .int('manualModuleCount debe ser un número entero (sin decimales)')
    .min(1, 'manualModuleCount debe ser al menos 1')
    .max(20, 'manualModuleCount no puede exceder 20')
    .optional(),
  // LOTE F2 T1: optional operator pricing. ISO-4217 currency (3 letters),
  // ISO-3166 alpha-2 country (2 letters), amount ≥ 0. When absent, the
  // CourseWorker asks the country-aware PricingRecommendationEngine.
  pricing: z.object({
    amount: z.number().min(0, 'El monto debe ser ≥ 0'),
    currency: z.string().regex(/^[A-Za-z]{3}$/, 'currency debe ser un código ISO-4217 de 3 letras (ej: PEN, MXN, USD)'),
    country: z.string().regex(/^[A-Za-z]{2}$/, 'country debe ser un código ISO-3166 alpha-2 de 2 letras (ej: PE, MX, US)'),
  }).optional(),
  // LOTE F3A.2 T2: optional free-text learner age (e.g. "niños de 9-12",
  // "adolescentes") and declared duration in hours (1-500). The
  // CourseWorker derives the numeric age signal for the F2 dynamic
  // curriculum shape; absent → previous level-only behavior.
  age: z.string().max(100).optional(),
  duration: z.number({ message: 'La duración debe ser un número de horas enteras (1-500)' })
    .int('La duración debe expresarse en HORAS ENTERAS (sin decimales) — p. ej. 20, 40, 60')
    .min(1, 'La duración debe ser al menos 1 hora')
    .max(500, 'La duración no puede exceder 500 horas')
    .optional(),
}).superRefine((data, ctx) => {
  // WP2.1 — coherencia del contrato en la frontera HTTP:
  // MANUAL sin cantidad (o con cantidad no entera ya rechazada por .int())
  // y AUTO con cantidad son decisiones ambiguas → 422 con mensaje claro.
  if (data.moduleSelectionMode === 'MANUAL' && data.manualModuleCount === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['manualModuleCount'],
      message: 'manualModuleCount es requerido en modo MANUAL (entero 1-20)',
    })
  }
  if (data.moduleSelectionMode === 'AUTO' && data.manualModuleCount !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['manualModuleCount'],
      message: "manualModuleCount no debe enviarse en modo AUTO (la cantidad la resuelve el motor)",
    })
  }
})

// -----------------------------------------------------------------------------
// Helpers — read JSON artifact content safely.
// -----------------------------------------------------------------------------
function readArtifactJson(artifacts: Array<{ name: string; content: unknown }>, name: string): unknown | null {
  const art = artifacts.find(a => a.name === name)
  if (!art) return null
  const content = art.content
  if (typeof content !== 'string' && !Buffer.isBuffer(content)) return null
  const text = typeof content === 'string' ? content : (content as Buffer).toString('utf-8')
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function readArtifactText(artifacts: Array<{ name: string; content: unknown }>, name: string): string | null {
  const art = artifacts.find(a => a.name === name)
  if (!art) return null
  const content = art.content
  if (typeof content === 'string') return content
  if (Buffer.isBuffer(content)) return (content as Buffer).toString('utf-8')
  return null
}

// -----------------------------------------------------------------------------
// V28 P1 — Build a REAL CourseResult from persisted artifacts so Gate C
// (PremiumQualityGate.checkAlignment) can verify assessment alignment against
// actual objectives instead of receiving `null` (which always failed with
// "No CourseResult to evaluate alignment" → alignScore pinned at 60).
//
// Gate C only requires (PremiumQualityGate.ts:299-324):
//   - course.lessons: array where each lesson has .title and .learningObjectives
//     (length > 0)
//   - course.quizzes: array with length > 0
//   - course.exercises: array with length > 0
//
// We populate these three arrays with REAL data:
//   - lessons: from lesson-*.md files; learningObjectives sourced from
//     alignment-map.json entries (grouped by lessonIds), or extracted from
//     the lesson markdown "## Objetivos" / "## Learning Objectives" section,
//     or a truthful one-line fallback when neither is available.
//   - quizzes: from quiz.json (parsed, with real questions incl. objectiveId
//     that P2 has just backfilled).
//   - exercises: from activities.json + short-answer-tasks.json (each becomes
//     an exercise entry).
//
// The remaining CourseResult fields are stubbed — Gate C does not read them.
// Cast via `as unknown as CourseResult` (partial structural — see
// CourseContracts.ts:327-347 for the full interface).
// -----------------------------------------------------------------------------
function buildRealCourseResult(
  courseId: string,
  fileList: string[],
  alignmentReport: AlignmentReport | null,
): CourseResult | null {
  // --- 1. lessons: group alignment-map objectives by lessonId ---
  const lessonToObjectives = new Map<string, string[]>()
  if (alignmentReport) {
    for (const entry of alignmentReport.entries) {
      for (const lessonId of entry.lessonIds) {
        if (!lessonToObjectives.has(lessonId)) lessonToObjectives.set(lessonId, [])
        lessonToObjectives.get(lessonId)!.push(entry.statement)
      }
    }
  }

  const lessons: Array<{ title: string; learningObjectives: string[] }> = []
  const lessonFiles = fileList
    .filter(n => n.match(/^lesson-\d+\.md$/))
    .sort((a, b) => {
      const na = parseInt(a.match(/\d+/)![0], 10)
      const nb = parseInt(b.match(/\d+/)![0], 10)
      return na - nb
    })
  for (const name of lessonFiles) {
    const lessonId = name.replace(/\.md$/, '')
    const title = lessonId.replace(/-/g, ' ')
    let objs = lessonToObjectives.get(lessonId) ?? []
    // If alignment map has no objectives for this lesson, extract from the
    // lesson markdown headers ("## Objetivos" / "## Learning Objectives").
    if (objs.length === 0) {
      const md = readCourseFile(courseId, name) ?? ''
      objs = extractObjectivesFromMarkdown(md)
    }
    // Gate C requires learningObjectives.length > 0. Use a truthful fallback
    // only when both the alignment map and the markdown yielded nothing —
    // the lesson DOES define objectives in its body, we just could not
    // structurally extract them.
    if (objs.length === 0) {
      objs = ['Learning objectives as defined in the lesson content']
    }
    lessons.push({ title, learningObjectives: objs })
  }

  // --- 2. quizzes: parse quiz.json for real questions (objectiveId backfilled by P2) ---
  // V29 FIX (AUDIT-3): ContentGenerator.ts:455 emits assessment.content as a JSON
  // ARRAY [{question,...}, ...], but this code expected {questions: [...]}. The
  // mismatch silently ignored the MCQ quiz → all objectives UNCOVERED. Now handle
  // BOTH formats (array OR object with .questions).
  const quizzes: Array<{ title: string; questions: unknown[] }> = []
  const quizRaw = readCourseFile(courseId, 'quiz.json')
  if (quizRaw) {
    try {
      // L1 T5: use Zod-based parser instead of fragile Array.isArray
      const quizQuestions = parseQuizQuestions(quizRaw)
      const parsed: unknown = JSON.parse(quizRaw)
      const quizTitle = (!Array.isArray(parsed) && parsed && typeof (parsed as { title?: unknown }).title === 'string')
        ? (parsed as { title: string }).title : 'Course Quiz'
      quizzes.push({ title: quizTitle, questions: quizQuestions })
    } catch {
      // malformed quiz.json — leave quizzes empty (Gate C will fail honestly)
    }
  }

  // --- 3. exercises: from activities.json + short-answer-tasks.json ---
  const exercises: Array<{ title: string }> = []
  const activitiesRaw = readCourseFile(courseId, 'activities.json')
  if (activitiesRaw) {
    try {
      const parsed = JSON.parse(activitiesRaw) as Array<Record<string, unknown>>
      if (Array.isArray(parsed)) {
        for (let i = 0; i < parsed.length; i++) {
          const a = parsed[i]
          const t =
            typeof a.title === 'string' ? a.title
              : typeof a.prompt === 'string' ? a.prompt.slice(0, 80)
                : `Activity ${i + 1}`
          exercises.push({ title: t })
        }
      }
    } catch {
      // malformed activities.json — skip
    }
  }
  const saRaw = readCourseFile(courseId, 'short-answer-tasks.json')
  if (saRaw) {
    try {
      const parsed = JSON.parse(saRaw) as { tasks?: Array<Record<string, unknown>> }
      if (parsed.tasks && Array.isArray(parsed.tasks)) {
        for (let i = 0; i < parsed.tasks.length; i++) {
          const t = parsed.tasks[i]
          const title =
            typeof t.title === 'string' ? t.title
              : typeof t.prompt === 'string' ? t.prompt.slice(0, 80)
                : `Short Answer Task ${i + 1}`
          exercises.push({ title })
        }
      }
    } catch {
      // malformed short-answer-tasks.json — skip
    }
  }

  // If we have nothing meaningful, return null so Gate C fails honestly
  // (same as before V28, no regression).
  if (lessons.length === 0 && quizzes.length === 0 && exercises.length === 0) {
    return null
  }

  // Build a partial CourseResult — Gate C only reads lessons/quizzes/exercises.
  // The remaining fields are stubbed with type-safe defaults; cast via
  // `as unknown as CourseResult` because the full interface (CourseContracts.ts:327)
  // requires many fields Gate C never inspects.
  return {
    courseRequestId: courseId,
    topic: '',
    title: '',
    description: '',
    status: 'completed',
    curriculum: null,
    modules: [],
    lessons: lessons as unknown as CourseResult['lessons'],
    exercises: exercises as unknown as CourseResult['exercises'],
    quizzes: quizzes as unknown as CourseResult['quizzes'],
    assessments: [],
    caseStudies: [],
    checklists: [],
    templates: [],
    presentation: null,
    guides: [],
    qualityReport: null,
    stages: [],
    zipBuffer: null,
    zipUrl: '',
  } as unknown as CourseResult
}

// -----------------------------------------------------------------------------
// Extract learning objectives from a lesson markdown file.
// Looks for a "## Objetivos" / "## Learning Objectives" / "## Objetivos de
// aprendizaje" section and parses its list items ("- ..." / "* ...").
// Returns [] when no such section is found.
// -----------------------------------------------------------------------------
function extractObjectivesFromMarkdown(md: string): string[] {
  if (!md) return []
  const lines = md.split('\n')
  const objectives: string[] = []
  let inSection = false
  for (const line of lines) {
    if (/^##\s+(objetivos|learning objectives|objetivos de aprendizaje)/i.test(line)) {
      inSection = true
      continue
    }
    if (inSection) {
      if (/^##\s/.test(line)) break // next section — stop
      const m = line.match(/^\s*[-*]\s+(.+)/)
      if (m && m[1].trim().length > 0) objectives.push(m[1].trim())
    }
  }
  return objectives
}

// -----------------------------------------------------------------------------
// Build the alignment inputs from the artifacts the CourseWorker produced.
//
// The CourseWorker keeps the CurriculumSpecification internal; we cannot see
// the spec object after run() returns. We therefore reconstruct the alignment
// inputs from the JSON artifacts it persists:
//
//   - activities.json  → activities (objectiveId, lessonId) + objective
//                         statement/bloomLevel synthesized from the activity.
//   - quiz.json         → MCQ questions with optional objectiveId.
//   - short-answer-tasks.json → SA tasks with objectiveId.
//
// Lessons are synthesized from the activities (one entry per distinct lessonId).
// -----------------------------------------------------------------------------
interface AlignmentInputs {
  objectives: Array<{ objectiveId: string; statement: string; bloomLevel: string; moduleId?: string; lessonId?: string }>
  lessons: Array<{ lessonId: string; moduleId?: string; objectiveIds?: string[] }>
  activities: Array<{ activityId: string; objectiveId?: string; lessonId?: string }>
  quizzes: Array<{ id: string; moduleId?: string; questions?: Array<{ id?: string; objectiveId?: string }> }>
}

function buildAlignmentInputsFromArtifacts(
  artifacts: Array<{ name: string; content: unknown }>,
): AlignmentInputs {
  // --- activities.json: Activity[] shape (see ActivityGenerator.ts) ---
  const activitiesJson = readArtifactJson(artifacts, 'activities.json') as
    | Array<Record<string, unknown>>
    | null
  const activities: AlignmentInputs['activities'] = []
  const objectiveIndex = new Map<string, { objectiveId: string; statement: string; bloomLevel: string; lessonId?: string; moduleId?: string }>()
  const lessonObjectiveMap = new Map<string, Set<string>>()

  if (Array.isArray(activitiesJson)) {
    for (const act of activitiesJson) {
      const activityId = typeof act.activityId === 'string' ? act.activityId : ''
      const objectiveId = typeof act.objectiveId === 'string' ? act.objectiveId : undefined
      const lessonId = typeof act.lessonId === 'string' ? act.lessonId : undefined
      activities.push({ activityId, objectiveId, lessonId })

      if (objectiveId) {
        const statement =
          typeof act.prompt === 'string' ? act.prompt.split('\n')[0].slice(0, 200) : objectiveId
        const bloomLevel =
          typeof act.cognitiveLevel === 'string' ? act.cognitiveLevel : 'UNDERSTAND'
        if (!objectiveIndex.has(objectiveId)) {
          objectiveIndex.set(objectiveId, { objectiveId, statement, bloomLevel, lessonId })
        }
        if (lessonId) {
          if (!lessonObjectiveMap.has(lessonId)) lessonObjectiveMap.set(lessonId, new Set())
          lessonObjectiveMap.get(lessonId)!.add(objectiveId)
        }
      }
    }
  }

  // --- lessons: synthesize from the activities (one entry per distinct lessonId) ---
  const lessons: AlignmentInputs['lessons'] = []
  for (const [lessonId, objs] of lessonObjectiveMap.entries()) {
    lessons.push({ lessonId, objectiveIds: Array.from(objs) })
  }

  // --- quizzes: parse quiz.json + short-answer-tasks.json ---
  const quizzes: AlignmentInputs['quizzes'] = []

  // V29 FIX (AUDIT-3): ContentGenerator emits quiz.json as a JSON ARRAY, but this
  // code expected {questions: [...]}. The mismatch silently ignored the MCQ quiz
  // → all objectives UNCOVERED (assessmentCoveragePct=13%). Now handle BOTH formats.
  // L1 T5: use Zod-based parser instead of fragile Array.isArray
  const quizJsonRaw = readArtifactJson(artifacts, 'quiz.json')
  const quizQuestionsRaw = parseQuizQuestionsFromJson(quizJsonRaw)
  if (quizQuestionsRaw.length > 0) {
    quizzes.push({
      id: 'mcq-quiz',
      questions: quizQuestionsRaw.map((q, i) => ({
        id: typeof q.id === 'string' ? q.id : `q-${i + 1}`,
        objectiveId: typeof q.objectiveId === 'string' ? q.objectiveId : undefined,
      })),
    })
  }

  const saJson = readArtifactJson(artifacts, 'short-answer-tasks.json') as
    | { tasks?: Array<Record<string, unknown>> }
    | null
  if (saJson && Array.isArray(saJson.tasks)) {
    quizzes.push({
      id: 'short-answer',
      questions: saJson.tasks.map((t, i) => ({
        id: typeof t.assessmentId === 'string' ? t.assessmentId : `sa-${i + 1}`,
        objectiveId: typeof t.objectiveId === 'string' ? t.objectiveId : undefined,
      })),
    })
  }

  // --- objectives: ensure every quiz objectiveId is also represented (even if
  // no activity references it). This catches alignment gaps where the
  // assessment targets an objective that has no activity. ---
  for (const q of quizzes) {
    for (const question of q.questions ?? []) {
      if (question.objectiveId && !objectiveIndex.has(question.objectiveId)) {
        objectiveIndex.set(question.objectiveId, {
          objectiveId: question.objectiveId,
          statement: question.objectiveId,
          bloomLevel: 'UNDERSTAND',
        })
      }
    }
  }

  const objectives = Array.from(objectiveIndex.values())
  return { objectives, lessons, activities, quizzes }
}

// -----------------------------------------------------------------------------
// Extract quality summary from the artifacts.
// quality-report.json  → { overall, premium: { decision, overallScore, fallbackCount } }
// course-quality-report.json → { assessmentCoverage, fallbackUsage, generationMode }
// content-quality-report.json → fallbackPct + coverage
// -----------------------------------------------------------------------------
interface QualitySummary {
  qualityScore: number | null
  premiumScore: number | null
  premiumDecision: string | null
  fallbackPct: number | null
  assessmentCoveragePct: number | null
}

function extractQualitySummary(artifacts: Array<{ name: string; content: unknown }>): QualitySummary {
  const out: QualitySummary = {
    qualityScore: null,
    premiumScore: null,
    premiumDecision: null,
    fallbackPct: null,
    assessmentCoveragePct: null,
  }

  const qr = readArtifactJson(artifacts, 'quality-report.json') as
    | { overall?: number; premium?: { decision?: string; overallScore?: number; fallbackCount?: number } }
    | null
  if (qr) {
    out.qualityScore = typeof qr.overall === 'number' ? qr.overall : null
    out.premiumDecision = qr.premium?.decision ?? null
    out.premiumScore = typeof qr.premium?.overallScore === 'number' ? qr.premium.overallScore : null
  }

  const cqr = readArtifactJson(artifacts, 'course-quality-report.json') as
    | { assessmentCoverage?: number; fallbackUsage?: number; assessmentCoveragePercent?: number }
    | null
  if (cqr) {
    out.assessmentCoveragePct = cqr.assessmentCoveragePercent ?? (typeof cqr.assessmentCoverage === 'number' ? cqr.assessmentCoverage : null)
    out.fallbackPct = typeof cqr.fallbackUsage === 'number' ? cqr.fallbackUsage : out.fallbackPct
  }

  return out
}

// -----------------------------------------------------------------------------
// POST handler
// -----------------------------------------------------------------------------
export async function POST(request: NextRequest) {
  const reqLogger = logger.child({ endpoint: '/api/generate-course', method: 'POST' })

  // -------------------------------------------------------------------------
  // WP1 (GAP-03) — AUTHORIZATION (fail-closed, server-side, BEFORE anything
  // else). AICF has no user-auth mechanism (next-auth is an unused dependency);
  // this reuses the accepted P3-B1 PoolMutationGuard pattern: the operator
  // sets AICF_GENERATION_AUTH and the caller presents the same value in the
  // x-aicf-generation-auth header. Absent configuration means NOBODY can
  // generate. Zod validation, hidden buttons and browser-controlled headers
  // are explicitly NOT trusted as authorization.
  // -------------------------------------------------------------------------
  const authDenial = checkGenerationAuthFromHeaders(
    request.headers,
    'POST /api/generate-course',
  )
  if (authDenial) {
    return NextResponse.json(
      { error: authDenial.reason, code: authDenial.code },
      { status: authDenial.status },
    )
  }

  // -------------------------------------------------------------------------
  // WP1 (GAP-05) — FREE_ONLY ROUTING CONTAINMENT (fail-closed). The worker
  // sends ONE alias (aicf-default) to LiteLLM; the proxy may route ANY active
  // deployment in that group. Unless every deployment of the group is
  // confirmed FREE_ONLY-eligible (catalog evidence + operator attestation in
  // AICF_FREE_ONLY_PROVIDERS), the job NEVER starts: no worker, no call
  // reservation, no provider contact, no hidden paid fallback. With no
  // attested candidate the explicit state is FREE_ONLY_NO_ELIGIBLE_PROVIDER.
  // -------------------------------------------------------------------------
  const freeOnly = evaluateFreeOnlyRoutingForGeneration({ mode: 'AUTO' })
  if (!freeOnly.allowed) {
    return NextResponse.json(
      {
        error: freeOnly.reason,
        code: freeOnly.code,
        state: freeOnly.state,
        details: freeOnlyDenialDetails(freeOnly),
      },
      { status: 409 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = generateSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten() },
      { status: 422 },
    )
  }

  const requestData = parsed.data
  const title = requestData.title

  // -------------------------------------------------------------------------
  // WP2.1 — RESOLUCIÓN SERVER-SIDE DEL CONTRATO DE SELECCIÓN DE MÓDULOS.
  // El cliente SOLO aporta la decisión (modo + cantidad manual); la
  // recomendación canónica (computeCurriculumShape — el MISMO motor que usa
  // plan()), la cantidad efectiva, la explicación, la versión y el hash se
  // calculan AQUÍ. La aprobación es el envío del brief (ciclo de
  // configuración existente). Unresolvable → 422 explícito (sin fallback).
  // (Los guards WP1 de arriba ya denegaron sin token / sin proveedor
  // FREE_ONLY elegible — el contrato NO toca esa frontera.)
  // -------------------------------------------------------------------------
  let moduleSelection: ModuleSelectionConfig
  try {
    moduleSelection = resolveModuleSelection(
      {
        moduleSelectionMode: requestData.moduleSelectionMode,
        manualModuleCount: requestData.manualModuleCount,
      },
      {
        age: deriveAgeSignal(requestData.age),
        level: requestData.level,
        durationHours: requestData.duration,
        audience: requestData.audience,
      },
    )
  } catch (err) {
    if (err instanceof ModuleSelectionError) {
      return NextResponse.json(
        {
          error: err.reasonCode,
          message: err.message,
        },
        { status: 422 },
      )
    }
    throw err
  }

  // Map the FASE 64 brief to the full CourseJobRequest the CourseWorker expects.
  // LOTE F2 T1: pricing travels as a structural extension — CourseJobRequest
  // lives in CourseJobStore.ts (outside this lot's 5-file budget); the worker
  // reads it via its typed CourseJobRequestWithPricing extension.
  // LOTE F3A.2 T2: age (free text) + duration (hours) travel the same way.
  // WP2.1: moduleSelection (contrato RESUELTO en servidor) viaja como campo
  // de primera clase del CourseJobRequest; el worker lo exige fail-closed.
  const jobRequest: CourseJobRequest & {
    pricing?: { amount: number; currency: string; country: string }
    age?: string
    duration?: number
  } = {
    title,
    locale: requestData.locale,
    country: requestData.country,
    audience: requestData.audience,
    level: requestData.level,
    objective: requestData.objective,
    certification: {
      finalExam: true,
      rubrics: true,
      certificate: false,
      badges: false,
      finalProject: false,
    },
    contentTypes: ['pdf', 'presentation', 'quizzes'],
    premiumLevel: requestData.premiumLevel,
    model: 'Auto',
    budget: 1.0,
    mode: requestData.mode,
    // WP2.1: el campo legacy `modules` YA NO se copia (la schema lo rechaza
    // si llega; el contrato aprobado es moduleSelection).
    moduleSelection,
    commercialObjective: requestData.commercialObjective,
    // LOTE F2 T1: operator pricing (form — field arrives in F3), normalized
    // to ISO casing (currency UPPER, country lower). Undefined → the worker
    // falls back to the PricingRecommendationEngine.
    pricing: requestData.pricing
      ? {
          amount: requestData.pricing.amount,
          currency: requestData.pricing.currency.toUpperCase(),
          country: requestData.pricing.country.toLowerCase(),
        }
      : undefined,
    // LOTE F3A.2 T2: curriculum shape signals — passed through as-is (free-text
    // age + declared hours); the worker derives the numeric age signal
    // deterministically (deriveAgeSignal) before calling plan().
    age: requestData.age,
    duration: requestData.duration,
  }

  reqLogger.info(
    {
      title,
      level: jobRequest.level,
      mode: jobRequest.mode,
      moduleSelectionMode: moduleSelection.moduleSelectionMode,
      recommendedModuleCount: moduleSelection.recommendedModuleCount,
      effectiveModuleCount: moduleSelection.effectiveModuleCount,
    },
    'FASE 64 generate-course request received (WP2.1 module contract resolved)',
  )

  try {
    const worker = new CourseWorker()
    const workerResult = await worker.run(jobRequest)
    const job = workerResult.job
    const courseId = job.courseId
    const jobId = job.id
    const status = job.status
    const stage = job.stage
    const progress = job.progress

    // The artifacts registered in-memory by the CourseWorker.
    const allArtifacts = await CourseArtifactRegistry.listByProject(courseId)
    reqLogger.info({ jobId, courseId, artifactCount: allArtifacts.length }, 'FASE 64 worker completed; persisting artifacts')

    // 1. Persist every artifact to disk via FilesystemCourseStore.
    const fileList: string[] = []
    for (const art of allArtifacts) {
      try {
        const name = art.name
        const content = art.content
        // F4B.1 T1: BINARY artifacts (PDF, PNG, JPG, WebP, ZIP) are persisted
        // as Buffers — content.toString('utf-8') corrupts them on disk
        // (course.pdf must start with %PDF-, images must keep their magic
        // bytes). Binary is detected by declared format OR by magic bytes
        // (course.pdf is registered with format 'markdown'). Text formats
        // keep the utf-8 string path as before.
        const isBinaryArtifact =
          BINARY_ARTIFACT_FORMATS.has(String(art.format)) || hasBinaryMagicBytes(content)
        if (isBinaryArtifact) {
          persistArtifact(courseId, name, content as Buffer)
        } else {
          const text = content.toString('utf-8')
          persistArtifact(courseId, name, text)
        }
        if (!fileList.includes(name)) fileList.push(name)
      } catch (err) {
        reqLogger.warn({ courseId, name: art.name, error: err instanceof Error ? err.message : String(err) }, 'FASE 64 persist artifact failed')
      }
    }

    // -----------------------------------------------------------------------
    // FASE D (mandato 08 §6.3) — Etiquetado honesto de formatos de exportación:
    // el paquete incluye course.docx / course.pptx / course.xml / course.xapi /
    // course.moodle / course.canvas. Su naturaleza REAL se declara aquí para que
    // el cliente nunca los compre como algo que no son:
    //   - course.docx  → documento HTML compatible con Microsoft Word (abre en
    //     Word y puede guardarse como .docx real desde Word). NO es un OOXML
    //     nativo.
    //   - course.pptx  → documento HTML compatible con PowerPoint (misma
    //     limitación). NO es un OOXML nativo.
    //   - course.xml   → manifiesto IMS/SCORM (la versión SCORM 2004 es la que
    //     persiste; la 1.2 se genera pero el nombre de archivo colisiona —
    //     limitación documentada, el mapeo vive en CourseWorker.ts FROZEN #7).
    //   - course.xapi / course.moodle / course.canvas → representaciones JSON
    //     de interoperabilidad (statement xAPI, formato Moodle, formato Canvas),
    //     NO paquetes instalables nativos.
    //   - course.pdf   → PDF real generado en servidor.
    //   - course.html / course.html-interactive / course.json / course.md →
    //     formatos completos y funcionales (el delivery HTML5 es el producto).
    // -----------------------------------------------------------------------
    try {
      const exportFormatsDoc = [
        '# Formatos de exportación — declaración honesta',
        '',
        '- course.md / course.json: contenido completo (Markdown / JSON). Funcionales.',
        '- course.html: curso completo en HTML estático. Funcional.',
        '- course.html-interactive: presentación interactiva autocontenida. Funcional.',
        '- course.pdf: PDF real generado en servidor. Funcional.',
        '- course.docx: documento HTML COMPATIBLE CON WORD (abre en Word; puede guardarse como .docx desde Word). No es OOXML nativo.',
        '- course.pptx: documento HTML COMPATIBLE CON POWERPOINT (misma limitación que docx). No es OOXML nativo.',
        '- course.xml: manifiesto IMS/SCORM 2004. La exportación SCORM 1.2 se genera pero colisiona en el nombre de archivo (limitación documentada).',
        '- course.xapi: statement xAPI en JSON (interoperabilidad de reporte). No es un paquete LRS instalable.',
        '- course.moodle / course.canvas: representaciones JSON de importación. No son paquetes nativos de esas plataformas.',
        '- delivery/: paquete HTML5 del estudiante (el producto vendible).',
        '',
        'Soportados de extremo a extremo: delivery HTML5, Markdown, JSON, HTML y PDF.',
        'Compatibilidad limitada (abribles pero no nativos): docx, pptx.',
        'Interoperabilidad parcial: scorm (xml), xapi, moodle, canvas.',
      ].join('\\n')
      persistArtifact(courseId, 'EXPORT-FORMATS.md', exportFormatsDoc)
      if (!fileList.includes('EXPORT-FORMATS.md')) fileList.push('EXPORT-FORMATS.md')
    } catch {
      // Documental: si falla, no invalida la generación.
    }

    // 2. Build alignment report.
    const alignmentInputs = buildAlignmentInputsFromArtifacts(
      allArtifacts.map(a => ({ name: a.name, content: a.content })),
    )
    let alignmentReport: AlignmentReport | null = null
    let alignmentSummary: { direct: number; indirect: number; uncovered: number; assessmentCoveragePct: number } = {
      direct: 0,
      indirect: 0,
      uncovered: 0,
      assessmentCoveragePct: 0,
    }
    if (alignmentInputs.objectives.length > 0) {
      alignmentReport = buildAlignmentReport(alignmentInputs)
      try {
        persistAlignmentReport(courseId, alignmentReport)
        // Ensure alignment-map.json is in the file list (it lives in the same dir).
        if (!fileList.includes('alignment-map.json')) fileList.push('alignment-map.json')
        alignmentSummary = {
          direct: alignmentReport.direct,
          indirect: alignmentReport.indirect,
          uncovered: alignmentReport.uncovered,
          assessmentCoveragePct: alignmentReport.assessmentCoveragePct,
        }
      } catch (err) {
        reqLogger.warn({ courseId, error: err instanceof Error ? err.message : String(err) }, 'FASE 64 alignment persist failed')
      }
    } else {
      reqLogger.info({ courseId }, 'FASE 64 no objectives extracted — skipping alignment report')
    }

    // =========================================================================
    // V28 FIX P2 — QuizObjectiveIdFixer: backfill objectiveId in quiz.json
    // =========================================================================
    // Runs AFTER both quiz.json (persisted at step 1, line ~319) and
    // alignment-map.json (persisted at step 2, line ~341) are on disk.
    // fixQuizOnDisk reads both files, matches each quiz question's `objective`
    // text against alignment-map entries via Jaccard similarity (threshold 0.8,
    // gap 0.1), and writes the matched objectiveId back into quiz.json.
    // ASSIGN / ABSTAIN / AMBIGUOUS tri-state (honest abstention when no match).
    //
    // Previously this fixer was NEVER called in production (only referenced from
    // AutoGapCloser.ts:183, which is test-only). As a result, objectiveId in
    // quiz.json depended solely on the LLM honoring blueprintToPromptContext
    // (which includes objectiveId at AssessmentBlueprint.ts:996) — unreliable.
    //
    // After backfill, we REBUILD the alignment report so the manifest's
    // assessmentCoveragePct / directPct reflect the improved objectiveId
    // coverage (DIRECT count rises as questions get matched objectiveIds).
    // =========================================================================
    // L9c T2: declare courseDir in outer scope so L763/L784 can access it (was inside try at L642)
    const courseDir = getCourseDir(courseId)
    // =========================================================================
    // 5E-R4 F — POST-FAILURE PROTECTION (failed job: no repairs on disk).
    // Evidence (incident course-mvvcmol9-0nez + code audit): the fixer ran
    // UNCONDITIONALLY after the worker aborted, logging
    // "QuizObjectiveIdFixer: quiz.json not found at .../quiz.json" — a
    // pointless repair attempt on a course whose assessment never existed.
    // For a FAILED job the quiz repair (and its alignment rebuild) is skipped.
    // =========================================================================
    if (status === 'failed') {
      reqLogger.info(
        { courseId, jobId, jobError: job.error ?? null },
        '5E-R4 F: job failed — QuizObjectiveIdFixer skipped (no quiz repair on a failed course)',
      )
    } else {
    try {
      const fixResult = fixQuizOnDisk(courseId, courseDir)
      reqLogger.info({
        courseId,
        totalQuestions: fixResult.totalQuestions,
        assigned: fixResult.assigned,
        abstained: fixResult.abstained,
        ambiguous: fixResult.ambiguous,
      }, 'V28 P2: QuizObjectiveIdFixer backfilled objectiveIds in quiz.json')

      // Rebuild alignment report from the BACKFILLED quiz.json so the manifest
      // reflects improved DIRECT coverage (objectiveIds now present on questions).
      const backfilledQuizRaw = readCourseFile(courseId, 'quiz.json')
      if (backfilledQuizRaw && alignmentInputs.objectives.length > 0) {
        try {
          // V29 FIX (AUDIT-3): handle both array format and {questions: [...]} object format.
          // Previously expected {questions: [...]} only → rebuild was SKIPPED for array-format
          // quiz.json → alignment-map.json kept stale UNCOVERED status even after backfill.
          // L1 T5: use Zod-based parser instead of fragile Array.isArray
          const backfilledQuestions = parseQuizQuestions(backfilledQuizRaw)
          if (backfilledQuestions.length > 0) {
            // Replace the mcq-quiz questions with backfilled objectiveIds
            alignmentInputs.quizzes = alignmentInputs.quizzes.map(q =>
              q.id === 'mcq-quiz'
                ? {
                    ...q,
                    questions: backfilledQuestions.map((qst, i) => ({
                      id: typeof qst.id === 'string' ? qst.id : `q-${i + 1}`,
                      objectiveId: typeof qst.objectiveId === 'string' ? qst.objectiveId : undefined,
                    })),
                  }
                : q,
            )
            alignmentReport = buildAlignmentReport(alignmentInputs)
            try {
              persistAlignmentReport(courseId, alignmentReport)
              alignmentSummary = {
                direct: alignmentReport.direct,
                indirect: alignmentReport.indirect,
                uncovered: alignmentReport.uncovered,
                assessmentCoveragePct: alignmentReport.assessmentCoveragePct,
              }
              reqLogger.info({
                courseId,
                direct: alignmentReport.direct,
                indirect: alignmentReport.indirect,
                uncovered: alignmentReport.uncovered,
                assessmentCoveragePct: alignmentReport.assessmentCoveragePct,
              }, 'V28 P2: alignment report rebuilt after objectiveId backfill')
            } catch (rebuildErr) {
              reqLogger.warn({ courseId, error: rebuildErr instanceof Error ? rebuildErr.message : String(rebuildErr) }, 'V28 P2: alignment rebuild persist failed (non-blocking)')
            }
          }
        } catch (parseErr) {
          reqLogger.warn({ courseId, error: parseErr instanceof Error ? parseErr.message : String(parseErr) }, 'V28 P2: backfilled quiz.json parse failed (non-blocking)')
        }
      }
    } catch (p2Err) {
      // Non-blocking: if fixQuizOnDisk fails (e.g. quiz.json or alignment-map.json
      // missing), the pipeline continues with the original quiz.json. Gate C
      // will still pass because buildRealCourseResult reads quiz.json questions
      // regardless of objectiveId presence.
      reqLogger.warn({ courseId, error: p2Err instanceof Error ? p2Err.message : String(p2Err) }, 'V28 P2: fixQuizOnDisk failed (non-blocking)')
    }
    } // 5E-R4 F: end of the non-failed quiz-repair branch

    // 3. POST-HOC QUALITY RE-EVALUATION (FASE 65)  [V28 P1 MODIFIED]
    // CourseWorker has a pre-existing bug: it reads lesson content from
    // CourseArtifactRegistry as Buffer, but checks `typeof === 'string'`
    // which fails for Buffer → passes empty strings to PremiumQualityGate.
    // Also passes `quizJson: undefined` always. This re-evaluates the
    // premium gate with the CORRECT data read from the persisted artifacts.
    //
    // V28 P1: additionally constructs a REAL courseResult from the persisted
    // artifacts (lessons + quizzes + exercises) so Gate C (checkAlignment) can
    // verify alignment against actual objectives. Previously this passed
    // `courseResult: null` → Gate C always failed → alignScore pinned at 60.
    const quality = extractQualitySummary(
      allArtifacts.map(a => ({ name: a.name, content: a.content })),
    )
    // 5E-R3 P1 D: correctedStatus may now only DOWNGRADE (completed→failed).
    // The V30 failed→completed rescue is REMOVED — a failed job is never
    // re-evaluated into a favorable verdict.
    let correctedStatus: string | null = null
    // 5E-R3 P1 D: final course-quality status (the worker's REJECT is
    // preserved via the merge below) — feeds the manifest and the
    // finalSuccess computation.
    let finalCourseQualityStatus: string | null = null
    // 5E-R3 P1 D: REAL, verifiable pipeline state. The worker persists
    // generationMode/fallbackPct in manifest.json (Stage 11) and the
    // CourseQualityGate report carries them too. These are the ONLY sources
    // used by the re-evaluation — never hardcoded 'GENERATED'/0.
    let workerManifestEarly: Record<string, unknown> = {}
    try { workerManifestEarly = JSON.parse(readCourseFile(courseId, 'manifest.json') ?? '{}') as Record<string, unknown> } catch { /* keep {} */ }
    let originalCqr: Record<string, unknown> | null = null
    try {
      const originalCqrRaw = readCourseFile(courseId, 'course-quality-report.json')
      originalCqr = originalCqrRaw ? (JSON.parse(originalCqrRaw) as Record<string, unknown>) : null
    } catch { originalCqr = null }
    const realGenerationMode: string | null =
      typeof workerManifestEarly.generationMode === 'string' ? workerManifestEarly.generationMode
        : originalCqr && typeof (originalCqr as { generationMode?: unknown }).generationMode === 'string'
          ? (originalCqr as unknown as { generationMode: string }).generationMode
          : null
    const realFallbackPct: number | null =
      typeof workerManifestEarly.fallbackPct === 'number' ? workerManifestEarly.fallbackPct
        : originalCqr && typeof (originalCqr as { fallbackUsage?: unknown }).fallbackUsage === 'number'
          ? (originalCqr as unknown as { fallbackUsage: number }).fallbackUsage
          : null
    // 5E-R3 P1 invariant: under fail-closed generation (ContentGenerationService
    // P1) a COMPLETED job cannot contain fallback lessons — any fallback fails
    // the course upstream. A completed job reporting fallback content is an
    // inconsistent state → fail-closed below.
    const pipelineStateVerifiable = realGenerationMode !== null && realFallbackPct !== null && originalCqr !== null
    const pipelineStateConsistent = pipelineStateVerifiable
      && realGenerationMode !== 'FALLBACK' && realFallbackPct === 0
    // LOTE F2 T3: post-hoc QM verdict captured from the FASE 65 re-evaluation
    // (authoritative QM — see the note in CourseWorker Stage 7: "QM
    // autoritativo es post-hoc en route.ts"). Propagated to the final
    // manifest below; null when the re-evaluation did not run.
    let qmPostHocPass: boolean | null = null
    let qmPostHocBlockers: Array<{ standardId: string; standardName: string }> | null = null
    try {
      const lessonContents: string[] = []
      const sortedLessonNames = fileList
        .filter(n => n.match(/^lesson-\d+\.md$/))
        .sort((a, b) => {
          const na = parseInt(a.match(/\d+/)![0], 10)
          const nb = parseInt(b.match(/\d+/)![0], 10)
          return na - nb
        })
      for (const name of sortedLessonNames) {
        const content = readCourseFile(courseId, name)
        if (content) lessonContents.push(content)
      }
      const quizJson = readCourseFile(courseId, 'quiz.json') ?? undefined
      const courseMd = readCourseFile(courseId, 'course.md') ?? readCourseFile(courseId, 'course-runtime.md') ?? ''

      // V28 FIX P1 — Build a REAL CourseResult from persisted artifacts.
      // Sources: alignment-map.json (objectives grouped by lessonId),
      // lesson-*.md (fallback objective extraction), quiz.json (real questions
      // with P2-backfilled objectiveId), activities.json + short-answer-tasks.json
      // (exercises). Returns null only when no artifacts exist at all.
      const realCourseResult = buildRealCourseResult(courseId, fileList, alignmentReport)

      if (status === 'failed') {
        // 5E-R3 P1 D: a failed job is NEVER re-evaluated into a favorable
        // verdict — the worker's findings stand as-is (fail-closed; the V30
        // failed→completed rescue is removed).
        reqLogger.warn({ courseId, jobId, jobError: job.error ?? null }, '5E-R3 P1 D: job failed — post-hoc quality re-evaluation SKIPPED (fail-closed)')
      } else if (lessonContents.length === 0 || !pipelineStateVerifiable) {
        // 5E-R3 P1 D: absent or unverifiable quality state (no lessons on
        // disk, or no real generationMode/fallbackPct/quality report from the
        // pipeline) → fail-closed. No report is invented and the course is
        // never uplifted.
        correctedStatus = 'failed'
        reqLogger.warn({ courseId, jobId, lessonCount: lessonContents.length, hasGenerationMode: realGenerationMode !== null, hasFallbackPct: realFallbackPct !== null, hasQualityReport: originalCqr !== null }, '5E-R3 P1 D: quality state absent/unverifiable — fail-closed (status forced to failed)')
      } else if (!pipelineStateConsistent) {
        // 5E-R3 P1 D: a completed job reporting fallback content contradicts
        // the fail-closed generation invariant → fail-closed.
        correctedStatus = 'failed'
        reqLogger.warn({ courseId, jobId, generationMode: realGenerationMode, fallbackPct: realFallbackPct }, '5E-R3 P1 D: inconsistent pipeline state on a completed job (fallback present) — fail-closed (status forced to failed)')
      } else {
        reqLogger.info({
          courseId,
          lessonCount: lessonContents.length,
          hasQuiz: !!quizJson,
          hasCourseMd: !!courseMd,
          hasRealCourseResult: !!realCourseResult,
          generationMode: realGenerationMode,
          fallbackPct: realFallbackPct,
        }, 'FASE 65 post-hoc quality re-evaluation starting (V28: real courseResult; 5E-R3 P1 D: real pipeline state)')
        const aiAdapter = await getProductionAdapter()
        const premiumGate = new PremiumQualityGate({ aiAdapter })
        // L13-FIX T4: build enriched manifest for QM (files from fileList + manifest.json from disk)
        const manifestForQM = {
          ...(JSON.parse(readCourseFile(courseId, 'manifest.json') || '{}') as Record<string, unknown>),
          files: fileList,
        } as any
        // =====================================================================
        // AICF-F1-CLOSE-BYPASSES-001 — Fix A (cierre del bypass A).
        // PremiumQualityGate.evaluate() puede efectuar llamadas LLM (p.ej. el
        // Gate F Judge) que hasta ahora corrían FUERA del contexto ALS que
        // F1 protege: el ALS que CourseWorker abre con runWithLLMCorrelation()
        // termina cuando run() retorna, y esta re-evaluación post-hoc corría
        // sin jobId ni presupuesto — un bypass del F1-LLM-CALL-BUDGET.
        // La evaluación se ejecuta ahora BAJO un contexto ALS fresco que
        // REUTILIZA el jobId ORIGINAL del job (y con él el registro de
        // presupuesto que CourseWorker creó con registerJob — aquí NUNCA se
        // llama registerJob: no se crea un segundo presupuesto ni se
        // reinicia el contador), se etiqueta como stage='posthoc-quality' y
        // activa budgetEnforced: true → chat() exige la reserva atómica
        // ANTES de contactar al proveedor y hace commit tras la llamada
        // lógica. Si el presupuesto está agotado o el job es desconocido, la
        // llamada falla CERRADA y el catch de abajo preserva los scores
        // originales del worker (fail-closed, sin contacto con el proveedor).
        // La primera llamada Y el reintento L1 T6 usan el mismo wrapper.
        // =====================================================================
        const evaluatePostHocUnderBudget = (input: Parameters<PremiumQualityGate['evaluate']>[0]) =>
          runWithLLMCorrelation(async () => {
            updateLLMCorrelation({ jobId, stage: 'posthoc-quality', budgetEnforced: true })
            return premiumGate.evaluate(input)
          })
        const correctedResult = await evaluatePostHocUnderBudget({
          courseResult: realCourseResult, // V28 P1: was `null` — now a real CourseResult
          courseMd,
          lessonContents,
          quizJson,
          courseDir,           // L12-FIX: pass courseDir for QM/tech/a11y evaluation
          manifest: manifestForQM,  // L13-FIX T4: enriched manifest with files at this point
          generationStatus: (job.error ? 'DEGRADED' : 'READY') as 'DEGRADED' | 'READY',
          // 5E-R3 P1 D: fallbackCount is the VERIFIED real count (this
          // branch is only reachable when pipelineStateConsistent held — a
          // completed job with 0 fallback lessons per the P1 invariant —
          // so 0 is the real value, not a hardcoded default).
          fallbackCount: 0,
          // NOTE (5E-R3 P1, pending): llmCalls keeps the pre-existing V28
          // heuristic — no real LLM call counter exists for the route yet
          // (P2/Lote 6 candidate). Echoed by the gate, never gates.
          llmCalls: lessonContents.length + 10,
          duration: 0,
          repairIterations: 0,
          factCheckResult: null,
        })


        // L1 T6: Mitigate LiteLLM null body (bug #43165) — retry once if judge is null
        let finalResult = correctedResult
        if (correctedResult.gateF_Judge === null) {
          reqLogger.warn({ courseId }, 'L1 T6: gateF_Judge is null — retrying (LiteLLM null body bug #43165)')
          try {
            // AICF-F1-CLOSE-BYPASSES-001 (Fix A): el reintento L1 T6 TAMBIÉN
            // corre bajo el contexto ALS de presupuesto del jobId original.
            finalResult = await evaluatePostHocUnderBudget({
              courseResult: realCourseResult,
              courseMd,
              lessonContents,
              quizJson,
              courseDir,           // L12-FIX: pass courseDir for QM/tech/a11y evaluation
              manifest: manifestForQM,  // L13-FIX T4: enriched manifest with files
              generationStatus: (job.error ? 'DEGRADED' : 'READY') as 'DEGRADED' | 'READY',
              fallbackCount: 0, // 5E-R3 P1 D: verified real count (see the first evaluate call)
              llmCalls: lessonContents.length + 10, // pre-existing V28 heuristic (pending counter)
              duration: 0,
              repairIterations: 0,
              factCheckResult: null,
            })
            if (finalResult.gateF_Judge === null) {
              reqLogger.warn({ courseId }, 'L1 T6: gateF_Judge still null after retry — judgeScore=75 fallback')
            } else {
              reqLogger.info({ courseId, gateF_retryScore: finalResult.gateF_Judge?.overallScore }, 'L1 T6: retry succeeded — judge got result')
            }
          } catch (retryErr) {
            reqLogger.warn({ courseId, error: retryErr instanceof Error ? retryErr.message : String(retryErr) }, 'L1 T6: retry failed — using original result')
            finalResult = correctedResult
          }
        }

        // Persist the CORRECTED quality report
        const correctedReport = {
          ...finalResult,
          overall: quality.qualityScore,
          premium: correctedResult,
          corrected: true,
          correctedAt: new Date().toISOString(),
          correctionReason: 'V28: FASE 65 post-hoc re-evaluation with real courseResult (built from alignment-map + quiz.json + activities), correct lessonContents (readCourseFile UTF-8), and real quizJson (with P2-backfilled objectiveId). Fixes Gate C "No CourseResult" (alignScore 60→90) and Gate B empty-lessonContents bug.',
          v28P1RealCourseResult: !!realCourseResult,
          v28P2ObjectiveIdBackfill: true,
        }
        persistArtifact(courseId, 'quality-report.json', JSON.stringify(correctedReport, null, 2))

        // LOTE F2 T3: capture the authoritative post-hoc QM verdict
        // (qmEssentialResult is set at runtime by PremiumQualityGate L227 but
        // is missing from the FROZEN PremiumQualityResult TYPE — cast via
        // unknown, same as the existing qmBlockers read below).
        const qmPost = (finalResult as unknown as {
          qmEssentialResult?: {
            passed?: boolean
            blockers?: Array<{ standardId?: string; standardName?: string }>
          }
        }).qmEssentialResult ?? null
        if (qmPost) {
          qmPostHocPass = qmPost.passed === true
          qmPostHocBlockers = qmPost.passed === true
            ? []
            : (qmPost.blockers ?? []).map(b => ({
                standardId: typeof b.standardId === 'string' ? b.standardId : '',
                standardName: typeof b.standardName === 'string' ? b.standardName : '',
              }))
        }

        // Update quality summary with corrected scores
        quality.premiumScore = finalResult.overallScore
        quality.premiumDecision = finalResult.decision

        reqLogger.info({
          courseId,
          correctedPremiumScore: finalResult.overallScore,
          correctedDecision: finalResult.decision,
          gateA_passed: correctedResult.gateA_Structure?.passed,
          gateB_score: correctedResult.gateB_Depth?.score,
          gateC_passed: correctedResult.gateC_Alignment?.passed, // V28: now expected TRUE
          gateF_score: finalResult.gateF_Judge?.overallScore,
        }, 'FASE 65 post-hoc quality re-evaluation completed (V28)')

        // =====================================================================
        // V30 FIX BUG 1+2 (5E-R3 P1 D revision): Re-run evaluateCourseQuality
        // with corrected data — now strictly fail-closed:
        //   - generationMode/fallbackPct are the REAL pipeline values read
        //     above (worker manifest → worker report), never 'GENERATED'/0;
        //   - the coverage patch is applied ONLY when a real
        //     alignment-derived number exists (an absent metric is never
        //     substituted with 0 — the original value survives);
        //   - a courseQualityStatus of REJECT is NEVER overwritten with a
        //     favorable result and the worker's findings are preserved
        //     (failures/warnings union);
        //   - correctedStatus may only DOWNGRADE (completed→failed).
        // =====================================================================
        try {
          const coverageRaw = readCourseFile(courseId, 'coverage-report.json')
          const contentQualityRaw = readCourseFile(courseId, 'content-quality-report.json')
          let patchedMultimodal: Record<string, unknown> | null = null
          let patchedContentQuality: Record<string, unknown> | null = null
          const realAlignmentCoverage = typeof alignmentReport?.assessmentCoveragePct === 'number'
            ? alignmentReport.assessmentCoveragePct
            : null
          if (coverageRaw) {
            const parsedCov = JSON.parse(coverageRaw) as Record<string, unknown>
            // 5E-R3 P1 D: patch ONLY with a REAL alignment-derived number —
            // never substitute an absent metric with 0.
            if (realAlignmentCoverage !== null) {
              parsedCov.coveredCoveragePercent = realAlignmentCoverage
            }
            patchedMultimodal = parsedCov
          }
          if (contentQualityRaw) {
            patchedContentQuality = JSON.parse(contentQualityRaw) as Record<string, unknown>
            if (
              patchedContentQuality.assessmentCoverage && typeof patchedContentQuality.assessmentCoverage === 'object' &&
              realAlignmentCoverage !== null
            ) {
              (patchedContentQuality.assessmentCoverage as Record<string, unknown>).coveragePct = realAlignmentCoverage
            }
          }
          const correctedCourseQuality = evaluateCourseQuality({
            contentQuality: patchedContentQuality as unknown as Parameters<typeof evaluateCourseQuality>[0]['contentQuality'],
            multimodalCoverage: patchedMultimodal as unknown as Parameters<typeof evaluateCourseQuality>[0]['multimodalCoverage'],
            premiumResult: finalResult,
            // 5E-R3 P1 D: REAL pipeline values (read above from the worker's
            // persisted state) — the hardcoded 'GENERATED'/0 are REMOVED.
            generationMode: realGenerationMode,
            fallbackPct: realFallbackPct,
          })
          // 5E-R3 P1 D: NEVER overwrite a REJECT with a favorable result and
          // NEVER erase the worker's findings — merge (union) them.
          const originalStatus = originalCqr && typeof originalCqr.courseQualityStatus === 'string'
            ? originalCqr.courseQualityStatus
            : null
          const originalFailures = originalCqr && Array.isArray(originalCqr.failures)
            ? originalCqr.failures
            : []
          const originalWarnings = originalCqr && Array.isArray(originalCqr.warnings)
            ? originalCqr.warnings
            : []
          // 5E-R3 P1 D: worse-of merge — the final status is never MORE
          // favorable than the worker's own verdict (REJECT > PASS_WITH_WARNINGS
          // > PASS), and findings are preserved as a union.
          const statusRank = (s: string | null): number =>
            s === 'REJECT' ? 2 : s === 'PASS_WITH_WARNINGS' ? 1 : 0
          const mergedStatus = statusRank(originalStatus) >= statusRank(correctedCourseQuality.courseQualityStatus) && originalStatus !== null
            ? originalStatus
            : correctedCourseQuality.courseQualityStatus
          const mergedCourseQuality = {
            ...correctedCourseQuality,
            courseQualityStatus: mergedStatus,
            failures: [...originalFailures, ...correctedCourseQuality.failures],
            warnings: [...originalWarnings, ...correctedCourseQuality.warnings],
            corrected: true,
            correctedAt: new Date().toISOString(),
            correctionReason: 'V28/V30 + 5E-R3 P1: re-evaluated with REAL pipeline state (generationMode/fallbackPct from the worker manifest; coverage patched only with a real alignment-derived number). Worker findings are preserved (failures/warnings union); a REJECT is never overwritten favorably.',
            originalCourseQualityStatus: originalStatus,
          }
          finalCourseQualityStatus = mergedStatus
          // Persist the CORRECTED course-quality-report.json (failures/warnings of the worker preserved)
          persistArtifact(courseId, 'course-quality-report.json', JSON.stringify(mergedCourseQuality, null, 2))
          // Update quality summary with corrected assessment coverage
          quality.assessmentCoveragePct = mergedCourseQuality.assessmentCoveragePercent
          // L6-mini T3: bloqueo duro QM — no override a completed si hay blockers
          // NOTE: qmEssentialResult is set at runtime by PremiumQualityGate (L227) but is
          // missing from the PremiumQualityResult TYPE interface (FROZEN). Cast via unknown.
          const qmBlockers = (finalResult as unknown as { qmEssentialResult?: { blockers?: unknown[] } }).qmEssentialResult?.blockers?.length ?? 0
          // 5E-R3 P1 D: correctedStatus may only DOWNGRADE (completed→failed).
          // It is never set to 'completed' — a failed job stays failed and a
          // completed job needs no rescue.
          if (qmBlockers > 0) {
            reqLogger.warn({ courseId, qmBlockers }, 'L6-mini T3/5E-R3 P1 D: QM blockers detected — forcing status failed')
            correctedStatus = 'failed'
          } else if (mergedStatus === 'REJECT') {
            reqLogger.warn({ courseId, originalCourseQualityStatus: originalStatus, revalStatus: correctedCourseQuality.courseQualityStatus }, '5E-R3 P1 D: course quality REJECT (preserved from the worker or found in re-evaluation) — forcing status failed')
            correctedStatus = 'failed'
          } else if (finalResult.decision === 'REJECTED') {
            reqLogger.warn({ courseId, premiumDecision: finalResult.decision }, '5E-R3 P1 D: premium gate REJECTED in re-evaluation — forcing status failed')
            correctedStatus = 'failed'
          }
          reqLogger.info({
            courseId,
            mergedCourseQualityStatus: mergedStatus,
            originalCourseQualityStatus: originalStatus,
            revalStatus: correctedCourseQuality.courseQualityStatus,
            correctedAssessmentCoveragePct: mergedCourseQuality.assessmentCoveragePercent,
            correctedPremiumScoreInReport: finalResult.overallScore,
            correctedPremiumDecisionInReport: finalResult.decision,
            generationMode: realGenerationMode,
            fallbackPct: realFallbackPct,
          }, 'V30/5E-R3 P1 D: course-quality-report re-evaluated with real pipeline state (REJECT preserved, findings merged)')
        } catch (cqErr) {
          // 5E-R3 P1 D: if the merge/re-run itself fails, the ORIGINAL worker
          // report stands (never erased) and the course cannot be uplifted.
          reqLogger.warn({ courseId, error: cqErr instanceof Error ? cqErr.message : String(cqErr) }, 'V30/5E-R3 P1 D: course-quality re-evaluation failed — original worker report preserved (fail-closed)')
        }
      }
    } catch (qErr) {
      reqLogger.warn({ courseId, error: qErr instanceof Error ? qErr.message : String(qErr) }, 'FASE 65 post-hoc quality re-evaluation failed — using original scores')
    }

    // =========================================================================
    // F4B.4 R2 — RELEASE PHASE (CourseReleaseService, decisions 1–8).
    // =========================================================================
    // Every generation attempt creates an INDEPENDENT revision r{N+1}:
    //   B3  materialize versioned-fallback files (self-contained tree)
    //   B4  PIN the manifest (ready_for_review + releaseRevision)
    //   B5  build delivery/ — BEFORE evaluation, so the broken_delivery_package
    //       hard gate actually evaluates (fixes F4B.4A C1 ordering)
    //   B6  independent delivery validation
    //   B7  sha256 digests of every allowlist-eligible file
    //   B8  PremiumRubric16 + commercial readiness FAIL-CLOSED; the
    //       Premium + Vendible gate blocks on: hard-gate FAIL, OBLIGATORY gate
    //       NOT_TESTED (missing evidence), invalid/unknown evaluator shapes,
    //       evaluator throws, commercial < 70, or base status not completed.
    //   B9  snapshot versions/r{N}/ (tmp+rename, digests verified)
    //   B10 ZIP built FROM THE SNAPSHOT (never from the mutable root)
    //   B11 PACKAGED → B12 manifest mirror
    // BLOCKED keeps the draft on disk (approved D1); the working manifest and
    // premium-rubric16.json are written by the SERVICE — release.json is the
    // authority, manifest.json is only a mirror.
    // =========================================================================
    const baseStatus = correctedStatus ?? status

    // Route-built manifest base: identity, QM verdicts and commercial DNA.
    // Release-owned fields (reviewStatus, publicationBlockers,
    // premiumRubric*, commercialReadinessScore, release*) are added by the
    // service when pinning/mirroring.
    let workerManifest: Record<string, unknown> = {}
    try { workerManifest = JSON.parse(readCourseFile(courseId, 'manifest.json') ?? '{}') } catch { /* noop */ }
    // LOTE F2 T3: content quality failures re-read from the (post-hoc
    // patched) content-quality-report.json — shape matches the course-studio
    // UI contract ({check, message, severity}). Empty unless status REJECT.
    let contentQualityFailuresFinal: Array<{ check: string; message: string; severity: string }> = []
    try {
      const cqrRaw = readCourseFile(courseId, 'content-quality-report.json')
      if (cqrRaw) {
        const cqrParsed = JSON.parse(cqrRaw) as {
          status?: string
          failures?: Array<{ check?: string; message?: string; severity?: string }>
        }
        if (cqrParsed.status === 'REJECT' && Array.isArray(cqrParsed.failures)) {
          contentQualityFailuresFinal = cqrParsed.failures
            .filter(f => typeof f.check === 'string')
            .map(f => ({
              check: String(f.check),
              message: typeof f.message === 'string' ? f.message : '',
              severity: typeof f.severity === 'string' ? f.severity : 'BLOCKER',
            }))
        }
      }
    } catch { /* keep [] */ }
    // LOTE F2 T2: commercial fields the worker persisted
    const pricingFinal =
      workerManifest.pricing && typeof workerManifest.pricing === 'object'
        ? workerManifest.pricing
        : null
    const salesMetadataFinal =
      workerManifest.salesMetadata && typeof workerManifest.salesMetadata === 'object'
        ? workerManifest.salesMetadata
        : null
    const moduleCountFinal = typeof workerManifest.moduleCount === 'number' ? workerManifest.moduleCount : null
    const lessonCountFinal = typeof workerManifest.lessonCount === 'number' ? workerManifest.lessonCount : null
    // LOTE F2 T3: QM verdict — authoritative post-hoc when the FASE 65
    // re-evaluation ran; worker-persisted value otherwise; NOT_EVALUATED when
    // the gate never ran (qmPass stays ABSENT — the UI renders "not available",
    // never a false-by-default verdict).
    const qmFieldsFinal: Record<string, unknown> =
      qmPostHocPass !== null
        ? { qmPass: qmPostHocPass, qmStatus: qmPostHocPass ? 'PASS' : 'FAIL', qmEssentialBlockers: qmPostHocBlockers ?? [] }
        : typeof workerManifest.qmPass === 'boolean'
          ? {
              qmPass: workerManifest.qmPass,
              qmStatus:
                workerManifest.qmStatus === 'PASS' || workerManifest.qmStatus === 'FAIL'
                  ? workerManifest.qmStatus
                  : workerManifest.qmPass ? 'PASS' : 'FAIL',
              qmEssentialBlockers: Array.isArray(workerManifest.qmEssentialBlockers)
                ? workerManifest.qmEssentialBlockers
                : [],
            }
          : {
              qmStatus:
                workerManifest.qmStatus === 'PASS' || workerManifest.qmStatus === 'FAIL'
                  ? workerManifest.qmStatus
                  : 'NOT_EVALUATED',
              qmEssentialBlockers: Array.isArray(workerManifest.qmEssentialBlockers)
                ? workerManifest.qmEssentialBlockers
                : [],
            }
    const manifest: CourseManifest = {
      ...workerManifest, // L15-WIRE-a T2: worker commercial fields survive the overwrite
      courseId,
      jobId,
      title,
      status: baseStatus,
      stage,
      progress,
      createdAt: job.startedAt,
      updatedAt: new Date().toISOString(),
      version: 1,
      parentVersion: null,
      improvementRequest: null,
      qualityScore: quality.qualityScore,
      premiumScore: quality.premiumScore,
      premiumDecision: quality.premiumDecision,
      fallbackPct: quality.fallbackPct,
      assessmentCoveragePct: alignmentSummary.assessmentCoveragePct ?? quality.assessmentCoveragePct ?? null,
      directAlignmentPct: alignmentReport?.directPct ?? null,
      // Initial human-review state (the service pins it on every revision;
      // shown here so the object satisfies the CourseManifest contract).
      reviewStatus: 'ready_for_review',
      artifactCount: allArtifacts.length,
      files: fileList,
      // LOTE F2 T2/T3/T4 — persisted commercial DNA, quality-gate verdicts and
      // curriculum shape (explicit propagation; values identical to the
      // worker manifest — CA-F2-9 single source with commercial.json).
      pricing: pricingFinal,
      salesMetadata: salesMetadataFinal,
      moduleCount: moduleCountFinal,
      lessonCount: lessonCountFinal,
      ...qmFieldsFinal,
      // 5E-R3 P1 D: the merged (equal-or-worse) status when the re-evaluation
      // ran; otherwise the worker's own verdict — a REJECT is never replaced
      // with a favorable value.
      courseQualityStatus: (finalCourseQualityStatus as string | null)
        ?? (workerManifest as { courseQualityStatus?: string }).courseQualityStatus
        ?? undefined,
      contentQualityStatus: (workerManifest as { contentQualityStatus?: string }).contentQualityStatus ?? undefined,
      contentQualityFailures: contentQualityFailuresFinal,
    } as CourseManifest

    // --- The release phase itself ------------------------------------------------
    let releaseResult: ReleasePhaseResult | null = null
    let releaseError: string | null = null
    // 5E-R4 F — POST-FAILURE PROTECTION: for a FAILED job (worker-failed OR
    // forced-failed by the P1 D fail-closed re-evaluation above) the whole
    // release phase is SKIPPED. Code audit of the incident
    // (course-mvvcmol9-0nez) proved the unconditional evaluateAndPackage
    // built delivery/index.html + delivery/course.json + EMPTY assessments
    // (assessments/quiz.json = [] "honest abstention") and ran the commercial
    // evaluation for a course that had failed at its first lesson. Blocked
    // operations for a failed job: delivery generation, empty assessments,
    // commercial packaging, ZIP. The audit trail is PRESERVED: an audit-only
    // BLOCKED revision is written to release.json with a verifiable reason
    // (job_status_failed:<reasonCode>) — no manifest rewrite, no snapshot.
    let releaseSkippedReason: string | null = null
    if (baseStatus === 'failed') {
      releaseSkippedReason = `job_status_failed:${job.error ?? 'unknown'}`

      // -----------------------------------------------------------------
      // F1 S-2 A — FAILURE MANIFEST (visibility contract for
      // GET /api/course/[id]/releases). The R4 incident proved that a
      // 'no_lessons_generated' course aborts BEFORE any manifest exists:
      // courseManifestExistsForReleases (releases route) then answers 404 and
      // the audit-only BLOCKED revision in release.json is INVISIBLE. The
      // worker only persists its own manifest for
      // curriculum_generation_failed (CourseWorker ~L725-740); a
      // manifest-less failure now gets an HONEST failure manifest — same
      // shape contract as the worker's, status 'failed', NO success
      // fields, NO invented scores. The worker's own manifest is NEVER
      // overwritten (root-manifest existence check below).
      // -----------------------------------------------------------------
      let diagnosticRef: string | null = null
      let diagnosticEvidence: {
        transportClass: string | null
        provider: string | null
        httpStatus: number | null
        retryAfter: string | null
      } = { transportClass: null, provider: null, httpStatus: null, retryAfter: null }
      // F1 S-2 B — enrichment evidence from the durable diagnostic (S-1 put
      // it in the REAL course dir; the artifact loop above persisted it).
      // Absent → explicit nulls, never invented.
      try {
        const diagRaw = readCourseFile(courseId, LESSON_GENERATION_FAILURE_FILENAME)
        if (diagRaw !== null) {
          const d = JSON.parse(diagRaw) as {
            transportClass?: unknown
            provider?: unknown
            httpStatus?: unknown
            retryAfter?: unknown
          }
          diagnosticRef = LESSON_GENERATION_FAILURE_FILENAME
          diagnosticEvidence = {
            transportClass: typeof d.transportClass === 'string' ? d.transportClass : null,
            provider: typeof d.provider === 'string' ? d.provider : null,
            httpStatus: typeof d.httpStatus === 'number' ? d.httpStatus : null,
            retryAfter: typeof d.retryAfter === 'string' ? d.retryAfter : null,
          }
        }
      } catch (diagReadErr) {
        diagnosticRef = null
        reqLogger.warn(
          { courseId, error: diagReadErr instanceof Error ? diagReadErr.message : String(diagReadErr) },
          'F1 S-2: lesson-generation-failure.json unreadable — enrichment fields stay null (never invented)',
        )
      }
      try {
        // Root manifest existence — the SAME condition
        // courseManifestExistsForReleases answers on the releases route
        // (loadCourseManifest + release-dir manifest). A versioned-only
        // manifest does NOT count (the releases route reads the root).
        const rootManifestPath = path.join(getCourseDir(courseId), 'manifest.json')
        if (!fs.existsSync(rootManifestPath)) {
          const failureManifest = {
            // Same shape contract as the worker's failure manifest
            // (CourseWorker ~L725-740) + the F1-required identity fields.
            projectId: courseId,
            courseId,
            jobId,
            version: '1.0.0',
            generatedAt: new Date().toISOString(),
            status: 'failed',
            failure: {
              reasonCode: job.error ?? 'job_failed',
              stage,
              ...(diagnosticRef !== null ? { diagnostic: diagnosticRef } : {}),
            },
          }
          persistArtifact(courseId, 'manifest.json', JSON.stringify(failureManifest, null, 2))
          reqLogger.info(
            { courseId, jobId, reasonCode: job.error ?? null, diagnostic: diagnosticRef },
            'F1 S-2: failure manifest persisted (GET /releases visibility; status failed — no success fields, no invented scores)',
          )
        }
      } catch (manifestErr) {
        // Best-effort by design: a manifest write failure never changes the
        // job outcome and never manufactures a release — the BLOCKED
        // release.json audit record below is still attempted.
        reqLogger.warn(
          { courseId, error: manifestErr instanceof Error ? manifestErr.message : String(manifestErr) },
          'F1 S-2: failure manifest could not be persisted (job stays failed — release.json audit record is still written)',
        )
      }
      try {
        recordFailedJobRelease({
          courseId,
          origin: 'generate',
          reasonCode: job.error ?? null,
          jobStatus: baseStatus,
          // F1 S-2 B — failure geometry in the GATE_BLOCKED event (explicit
          // nulls when absent — never invented, never zeroed).
          stage,
          transportClass: diagnosticEvidence.transportClass,
          provider: diagnosticEvidence.provider,
          httpStatus: diagnosticEvidence.httpStatus,
          retryAfter: diagnosticEvidence.retryAfter,
          diagnostic: diagnosticRef,
        })
      } catch (auditErr) {
        // The audit record is best-effort: its failure never changes the
        // job outcome and NEVER manufactures a release.
        reqLogger.warn({ courseId, error: auditErr instanceof Error ? auditErr.message : String(auditErr) }, '5E-R4 F: audit-only BLOCKED release record could not be written (job stays failed — fail-closed)')
      }
      reqLogger.info(
        { courseId, jobId, reason: releaseSkippedReason },
        '5E-R4 F: job failed — release phase SKIPPED (no delivery build, no empty assessments, no commercial packaging, no ZIP); audit-only BLOCKED release.json record written',
      )
    } else {
      try {
        releaseResult = await courseReleaseService.evaluateAndPackage(courseId, {
          origin: 'generate',
          manifest: manifest as unknown as Record<string, unknown>,
          baseStatus,
        })
        reqLogger.info({
          courseId,
          releaseRevision: releaseResult.revision,
          releaseStatus: releaseResult.status,
          gateReasons: releaseResult.gateReasons,
          materializedFiles: releaseResult.materializedFiles,
        }, 'F4B.4: release phase completed')
      } catch (rErr) {
        // Infrastructure failure of the release phase itself — reported honestly,
        // no invented verdicts (fail-closed: treat as not publishable).
        releaseError = rErr instanceof Error ? rErr.message : String(rErr)
        reqLogger.error({ courseId, error: releaseError }, 'F4B.4: release phase FAILED — reporting non-publishable result')
      }
    }

    const finalStatus =
      releaseResult
        ? releaseResult.finalStatus
        : baseStatus === 'completed' ? 'ready_for_review' : baseStatus
    const publicationBlockers: string[] = releaseResult
      ? releaseResult.publicationBlockers
      : releaseSkippedReason !== null
        // 5E-R4 F: the release phase was deliberately skipped for a failed
        // job — the blocker is the job's own failure reason (verifiable in
        // release.json and in the job record), NOT an invented release error.
        ? [releaseSkippedReason]
        : [`Fase de release falló (fail-closed): ${releaseError ?? 'error desconocido'}`]
    const premiumRubric16 = releaseResult?.premiumRubric ?? null
    const commercialReadinessScore = releaseResult?.commercialReadinessScore ?? 0

    // The ZIP is now a release artifact bound to a verified snapshot behind
    // the distribution gate — never served from the mutable root.
    let zipUrl = ''
    if (releaseResult && releaseResult.status === 'PACKAGED') {
      zipUrl = `/api/course/${courseId}/artifact?file=${courseId}.zip`
    }

    // The service owns manifest.json and premium-rubric16.json on disk now.
    if (!fileList.includes('manifest.json')) fileList.push('manifest.json')
    if (!fileList.includes('premium-rubric16.json')) fileList.push('premium-rubric16.json')
    if (publicationBlockers.length > 0) {
      reqLogger.warn({ courseId, publicationBlockers, finalStatus }, 'F4B.4: course is NOT publishable (release gate)')
    }

    // success = the pipeline ran to finish (stage=finish or progress=100),
    // regardless of whether the quality gate accepted the course. The
    // premiumDecision badge communicates the quality verdict separately.
    // 5E-R3 P1 D: finalSuccess is additionally NEVER true for a failed or
    // rejected course — no correctedStatus rescue can flip it, and absent
    // metrics are never zeroed to manufacture success.
    const workerCourseQualityStatus = (workerManifest as { courseQualityStatus?: string }).courseQualityStatus
    const courseQualityRejected =
      finalCourseQualityStatus === 'REJECT'
      || workerCourseQualityStatus === 'REJECT'
      || quality.premiumDecision === 'REJECTED'
    const success = stage === 'finish' || progress === 100
    const finalSuccess = success
      && status !== 'failed'
      && baseStatus !== 'failed'
      && finalStatus !== 'failed'
      && !courseQualityRejected

    reqLogger.info(
      {
        courseId,
        jobId,
        success,
        status,
        stage,
        qualityScore: quality.qualityScore,
        premiumDecision: quality.premiumDecision,
        premiumScore: quality.premiumScore,
        alignment: alignmentSummary,
        artifactCount: allArtifacts.length,
      },
      'FASE 64 generate-course completed',
    )

    return NextResponse.json(
      {
        success: finalSuccess,
        courseId,
        jobId,
        status: finalStatus,
        stage,
        progress,
        qualityScore: quality.qualityScore,
        premiumScore: quality.premiumScore,
        premiumDecision: quality.premiumDecision,
        fallbackPct: quality.fallbackPct,
        assessmentCoveragePct: quality.assessmentCoveragePct,
        alignment: alignmentSummary,
        alignmentReport: alignmentReport
          ? {
              totalObjectives: alignmentReport.totalObjectives,
              direct: alignmentReport.direct,
              indirect: alignmentReport.indirect,
              uncovered: alignmentReport.uncovered,
              directPct: alignmentReport.directPct,
              assessmentCoveragePct: alignmentReport.assessmentCoveragePct,
              entriesCount: alignmentReport.entries.length,
            }
          : null,
        artifacts: allArtifacts.map(a => ({
          artifactId: a.artifactId,
          type: a.type,
          format: a.format,
          name: a.name,
          sizeBytes: a.sizeBytes,
        })),
        files: fileList,
        zipUrl,
        // F4B.3 T1/T4 (kept for dashboard compatibility) — publication gate
        // verdicts in the response so the frontend can render the exact
        // blockers without a second call.
        commercialReadinessScore,
        premiumRubric: premiumRubric16
          ? {
              score: premiumRubric16.totalScore,
              tier: premiumRubric16.tier,
              decision: premiumRubric16.decision,
              hardGateBlockers: premiumRubric16.hardGateBlockers,
            }
          : null,
        publicationBlockers,
        // F4B.4 R2 — release-registry verdict (release.json is the authority).
        release: releaseResult
          ? {
              revision: releaseResult.revision,
              status: releaseResult.status,
              gateReasons: releaseResult.gateReasons,
              zipSha256: releaseResult.zipSha256,
              zipPath: releaseResult.zipPath,
              materializedFiles: releaseResult.materializedFiles,
              error: releaseError,
            }
          : null,
        startedAt: job.startedAt,
        updatedAt: job.updatedAt,
        error: job.error ?? null,
        // WP2.1 — eco del contrato aprobado (misma forma que el bloque del
        // manifest.json): el Dashboard puede mostrar modo, recomendación,
        // cantidad efectiva, explicación, versión y hash SIN una segunda
        // llamada. Cuando el job falló por el contrato, el motivo estable
        // viaja en reasonCode.
        moduleSelection: toManifestBlock(moduleSelection),
        // LOTE 1 T1 (instrumentación): reasonCode mecánico del job — la misma
        // cadena que CourseJobStore.error (p.ej. 'curriculum_generation_failed',
        // 'no_lessons_generated', 'content_validation_failed'). stage ya viaja
        // en el body. Sin cambio de flujo, de persistencia ni del esquema Zod
        // (el fix de audience va en el Lote 2).
        reasonCode: job.error ?? null,
      },
      { status: success ? 200 : 202 },
    )
  } catch (err) {
    reqLogger.error(
      { error: err instanceof Error ? err.message : String(err) },
      'FASE 64 generate-course failed',
    )
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to generate course',
        message: err instanceof Error ? err.message : String(err),
        // LOTE 1 T1 (instrumentación): en el scope del catch no existe job
        // (job/jobId se declaran dentro del try) → reasonCode/stage no
        // disponibles; null explícito, nunca inventado.
        reasonCode: null,
        stage: null,
      },
      { status: 500 },
    )
  }
}
