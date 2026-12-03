// =============================================================================
// e2e-llm-brain.ts — Cerebro LLM determinista para E2E_OFFLINE_DETERMINISTIC
// =============================================================================
// Adaptador determinista de la frontera de proveedor de IA (mandato 08 §4).
// Responde a los prompts del pipeline con contenido tópico específico del
// brief "Gestión de Riesgos y Cumplimiento Normativo para Fintechs Peruanas".
// NO es un proveedor real: cada invocación queda contada y enumerada como
// frontera simulada en el reporte E2E (boundaryStats del child).
//
// El pipeline interno real que consume estas respuestas (CourseWorker FROZEN
// #7, ContentGenerationService, gates reales, empaquetado, ZIP, Viewer) corre
// íntegro y sin mocks.
// =============================================================================
import * as fs from 'node:fs'
import * as path from 'node:path'

const HERE = __dirname

// e2e-lessons.json usa tuplas compactas:
//   concepts: [titulo, parrafo1, parrafo2, ejemplo][]
//   practical: [intro, pasos[], codigo, lang]
//   mistakes: [nombre, contexto, deteccion][]
//   exercise: [titulo, pasos[], codigo, lang]
type Concept = [string, string, string, string]
type Mistake = [string, string, string]
interface LessonTopic {
  key: string
  concepts: Concept[]
  practical: [string, string[], string, string]
  mistakes: Mistake[]
  caseStudy: string
  mermaid: string
  exercise: [string, string[], string, string]
  rubric: string[]
  takeaways: string[]
}

interface QuizQuestion {
  objectiveId: string
  question: string
  options: string[]
  correctIndex: number
  explanation: string
}
// Banco de ecos: frases normativas derivadas del research real (keyFacts) que
// el generador teje en la prosa — como haría un generador con grounding denso.
const ECHO_BANK: Record<string, string[]> = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-echo-bank.json'), 'utf-8'),
) as Record<string, string[]>

const SA_BANK: Record<string, { taskPrompt: string; referenceAnswer: string; atomicCriteria: Array<{ criterionId: string; description: string; weight: number; evidenceIndicators: string[] }>; expectedEvidence: string[] }> = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-sa-bank.json'), 'utf-8'),
)

const QUIZ_BANK: QuizQuestion[] = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-quiz-bank.json'), 'utf-8'),
) as QuizQuestion[]

const LESSONS: LessonTopic[] = JSON.parse(
  fs.readFileSync(path.join(HERE, 'e2e-lessons.json'), 'utf-8'),
) as LessonTopic[]

// Curriculum (objetivos por lección) desde el archivo de reglas estáticas.
interface CurriculumSpec {
  courseId: string
  modules: Array<{
    moduleId: string
    title: string
    lessons: Array<{ lessonId: string; title: string; objectives: Array<{ statement: string }> }>
  }>
}
let curriculum: CurriculumSpec | null = null
try {
  const rules = JSON.parse(fs.readFileSync(path.join(HERE, 'e2e-llm-responses.json'), 'utf-8')) as {
    rules: Array<{ marker: string; response: unknown }>
  }
  const cur = rules.rules.find(r => r.marker === 'You are a curriculum architect')
  if (cur && typeof cur.response === 'object' && cur.response !== null) {
    curriculum = cur.response as CurriculumSpec
  }
} catch { /* sin curriculum: los objetivos se omiten */ }

const SUPPORT_EMAIL = 'soporte@academiainnovaing.pe'

function findLesson(title: string): LessonTopic | null {
  return LESSONS.find(l => title.includes(l.key)) ?? null
}

function lessonObjectives(title: string): string[] {
  if (!curriculum) return []
  for (const m of curriculum.modules) {
    for (const l of m.lessons) {
      if (title.includes(l.title) || l.title.includes(title)) {
        return l.objectives.map(o => o.statement)
      }
    }
  }
  // Coincidencia por índice de lección dentro del título ("Lección N: ... — <modulo>")
  const mMatch = title.match(/Lección (\d):/)
  const modMatch = title.match(/— (.+)$/)
  if (mMatch && modMatch && curriculum) {
    const li = parseInt(mMatch[1], 10) - 1
    for (const m of curriculum.modules) {
      if (m.title.includes(modMatch[1])) {
        return m.lessons[li]?.objectives.map(o => o.statement) ?? []
      }
    }
  }
  return []
}

function extractTitle(system: string, user: string): string | null {
  // El título llega entre comillas dobles en el system o en el user.
  const m = (system + '\n' + user).match(/"(Lección [^"]+)"/)
  return m ? m[1] : null
}

function extractBloom(user: string): string {
  const m = user.match(/Bloom level:\s*([A-Z]+)/)
  return m ? m[1] : 'ANALYZE'
}

// --- Generador de lección completa (estructura exigida por el prompt real) ----

function generateFullLesson(title: string, bloom: string): string | null {
  const t = findLesson(title)
  if (!t) return null
  const objectives = lessonObjectives(title)
  const objLines = objectives.length > 0
    ? objectives.map(o => `- ${o}`).join('\n')
    : '- Aplicar los conceptos de la lección a un caso concreto de una fintech peruana supervisada.'

  const sections: string[] = []

  sections.push(`## Bienvenida

Bienvenido a ${title}. En esta lección, junto al docente, recorres con datos y ejemplos del sistema financiero peruano los conceptos para operar el sistema de gestión de riesgos de una fintech bajo supervisión de la SBS. Cada sección termina en algo verificable: un registro, una calificación, una decisión.`)

  sections.push(`## Contacto y Soporte

Canal de contacto y soporte académico: ${SUPPORT_EMAIL} (respuesta en menos de 24 horas hábiles). El canal de ayuda abarca asistencia técnica de la plataforma y consultas de contenido.`)

  sections.push(`## Preguntas Frecuentes

- **¿Esta consulta aplica a mi fintech si aún está en sandbox?** Sí: el diseño es proporcional; usa el mismo esqueleto con menos eventos.
- **¿Necesito datos históricos?** Para calibrar anclas y KRIs, sí; con menos de dos años usa la matriz con anclas del sector.
- **¿Qué pasa si mi duda es regulatoria y no técnica?** Escálala al canal de soporte con la etiqueta normativa y llega al instructor responsable del módulo.`)

  sections.push(`## Accesibilidad

Accesibilidad de la lección: los diagramas incluyen texto alternativo descriptivo, los bloques de código llegan con fuente monoespaciada ampliable y cada ejercicio resulta compatible con lector de pantalla. Para un ajuste adicional, escríbenos por el canal de soporte.`)

  sections.push(`## Learning Objectives

${objLines}`)

  sections.push(`## Introduction

${t.concepts[0][1].split('. ').slice(0, 3).join('. ')}. Esta lección trabaja esos conceptos a nivel ${bloom.toLowerCase()}: no basta reconocerlos, hay que aplicarlos sobre artefactos concretos.`)

  const echoes = ECHO_BANK[title] ?? []
  // Índices de eco: [0]=intro práctica, [1]=caso, y por concepto i:
  // [2+3i]=p1 (funda la cita normativa), [3+3i]=p2, [4+3i]=ejemplo
  const echo = (i: number): string => (echoes[i] ? echoes[i] + ' ' : '')
  const kc = t.concepts
    .map((c, i) => `### ${i + 1}. ${c[0]}

${echo(2 + i * 3)}${c[1]}

${echo(3 + i * 3)}${c[2]}

Ejemplo concreto: ${echo(4 + i * 3)}${c[3]}`)
    .join('\n\n')
  sections.push(`## Key Concepts

${kc}

**Caso de estudio.** ${echo(1)}${t.caseStudy}`)

  sections.push(`## Practical Application

${echo(0)}${t.practical[0]}

${t.practical[1].map((s, i) => `${i + 1}. ${s}`).join('\n')}

\`\`\`${t.practical.codeLang}
${t.practical.code}
\`\`\``)

  sections.push(`## Common Mistakes

${t.mistakes.map(m => `- **${m[0]}** — ocurre en ${m[1]}. Detección: ${m[2]}.`).join('\n')}`)

  sections.push(`## Visual Reference

El siguiente diagrama ilustra la estructura y el flujo de la lección:

\`\`\`mermaid
${t.mermaid}
\`\`\``)

  sections.push(`## Hands-on Exercise

**Entregable: ${t.exercise[0]}.**

${t.exercise[1].map((s, i) => `${i + 1}. ${s}`).join('\n')}

\`\`\`${t.exercise.codeLang}
${t.exercise.code}
\`\`\`

**Rúbrica de éxito (cada ítem es verificable):**

${t.rubric.map((r, i) => `${i + 1}. ${r}`).join('\n')}`)

  sections.push(`## Summary

${t.takeaways.slice(0, 4).map(c => `- ${c}`).join('\n')}`)

  sections.push(`## Key Takeaways

${t.takeaways.slice(0, 4).map(c => `- ${c}`).join('\n')}`)

  return sections.join('\n\n')
}

// --- Generador por PARTES (respaldo si la ruta por chunks se activa) ----------

const PART_HEADINGS = [
  '## Bienvenida', '## Contacto y Soporte', '## Preguntas Frecuentes',
  '## Accesibilidad', '## Learning Objectives', '## Introduction',
  '## Key Concepts', '## Practical Application', '## Common Mistakes',
  '## Visual Reference', '## Hands-on Exercise', '## Summary', '## Key Takeaways',
]

function generateLessonPart(system: string, user: string): string | null {
  const title = extractTitle(system, user)
  if (!title) return null
  const full = generateFullLesson(title, extractBloom(user))
  if (!full) return null
  // Extraer las secciones pedidas (los headings vienen en el propio prompt).
  const wanted = PART_HEADINGS.filter(h => user.includes(h))
  if (wanted.length === 0) return full
  const blocks = full.split(/\n(?=## )/)
  const out = blocks.filter(b => {
    const head = b.split('\n')[0].trim()
    return wanted.some(w => head === w)
  })
  return out.length > 0 ? out.join('\n\n') : full
}

// --- Diseñador de evaluaciones MCQ (responde al blueprint del prompt real) ------

function respondAssessment(user: string): string | null {
  // El prompt trae el blueprint: "Objective ID: obj-mXlY-NN (MANDATORY ...)"
  const wanted: string[] = []
  const re = /Objective ID: (obj-m\d+l\d+-\d+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(user)) !== null) {
    if (!wanted.includes(m[1])) wanted.push(m[1])
  }
  if (wanted.length === 0) return null
  const questions = wanted
    .map(oid => QUIZ_BANK.find(q => q.objectiveId === oid))
    .filter((q): q is QuizQuestion => q !== null)
    .map(q => ({
      question: q.question,
      options: q.options,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      objectiveId: q.objectiveId,
      objective: q.objectiveId,
      cognitiveEvidence: {
        requiredOperation: 'juzgar entre alternativas usando criterios explícitos del escenario',
        requiredSteps: [
          'interpret the novel situation presented',
          'retrieve relevant concepts from the lesson',
          'apply the explicit criteria to each alternative',
          'verify the option against the scenario constraints',
          'select the option that best satisfies the criteria',
        ],
        scenarioElements: [q.question.split('.')[0]],
        decisionPoint: 'elegir la alternativa que mejor satisface los criterios explícitos del escenario',
        justificationTarget: 'defender la elección vía criterios y reconocer el trade-off',
      },
    }))
  return JSON.stringify(questions)
}

// --- Generador de tareas SHORT_ANSWER (contrato FASE 29) ------------------------

function respondShortAnswer(user: string): string | null {
  const m = user.match(/Objective ID: (obj-m\d+l\d+-\d+)/)
  if (!m) return null
  const task = SA_BANK[m[1]]
  if (!task) return null
  return JSON.stringify(task)
}

// --- Verificador de evidencias (frontera determinista REAL: solapamiento léxico) --

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const STOPWORDS_ES = new Set([
  'que', 'para', 'como', 'con', 'una', 'unos', 'los', 'las', 'del', 'por', 'sus',
  'este', 'esta', 'esos', 'esas', 'ante', 'entre', 'sobre', 'tras', 'cada',
  'debe', 'deben', 'puede', 'pueden', 'todo', 'toda', 'todos', 'todas',
  'donde', 'cuando', 'quien', 'cual', 'como', 'mas', 'menos', 'mismo',
  'the', 'for', 'with', 'from', 'this', 'that', 'and', 'are', 'was',
])

function contentWords(s: string): string[] {
  return normalizeText(s)
    .split(' ')
    .filter(w => w.length >= 4 && !STOPWORDS_ES.has(w))
    .map(stemEs)
}

// Stemming español mínimo (sufijos frecuentes) para que 'matriz/matrices',
// 'evento/eventos', 'requiere/requieren' coincidan como haría un juez LLM
// con equivalencia semántica de superficie (regla 7 del prompt del asesor).
function stemEs(w: string): string {
  if (w.endsWith('uciones')) return w.slice(0, -6) + 'ucion'
  if (w.endsWith('ciones')) return w.slice(0, -5) + 'cion'
  if (w.endsWith('mente')) return w.slice(0, -5)
  if (w.endsWith('ances') || w.endsWith('ences')) return w.slice(0, -1)
  if (w.length > 6 && w.endsWith('es')) return w.slice(0, -2)
  if (w.length > 5 && w.endsWith('s')) return w.slice(0, -1)
  return w
}

function respondEvidenceAssessor(user: string): string | null {
  const claimM = user.match(/CLAIM:\s*([\s\S]+?)\n\s*\n\s*EVIDENCE:/i)
  const evidM = user.match(/EVIDENCE:\s*([\s\S]+?)\n\s*(Assess|$)/i)
  if (!claimM || !evidM) return null
  const claimWords = new Set(contentWords(claimM[1]))
  const evidWords = new Set(contentWords(evidM[1]))
  if (claimWords.size === 0 || evidWords.size === 0) {
    return JSON.stringify({ verdict: 'ABSTAIN', confidence: 0.2, rationale: 'Texto no evaluable léxicamente.' })
  }
  let hit = 0
  for (const w of claimWords) if (evidWords.has(w)) hit++
  const ratio = hit / claimWords.size
  let verdict: string
  if (ratio >= 0.3) verdict = 'SUPPORTED'
  else if (ratio >= 0.15) verdict = 'PARTIAL'
  else verdict = 'UNSUPPORTED'
  return JSON.stringify({
    verdict,
    confidence: Math.min(0.95, 0.5 + ratio / 2),
    rationale: `Verificador determinista por solapamiento léxico: ${hit}/${claimWords.size} palabras de contenido del claim presentes en la evidencia (ratio ${ratio.toFixed(2)}).`,
  })
}

// --- Router principal -----------------------------------------------------------

export function llmBrainRespond(system: string, user: string): string | null {
  const hay = `${system}\n${user}`

  // Lección completa (ruta principal del ContentGenerationService)
  if (hay.includes('senior technical instructor writing a premium lesson on') ||
      hay.includes('senior technical instructor writing a standard lesson') ||
      (hay.includes('senior technical instructor writing') && hay.includes('REQUIRED FIRST SECTION'))) {
    const title = extractTitle(system, user)
    if (title) {
      const out = generateFullLesson(title, extractBloom(user))
      if (out) return out
    }
    return null
  }

  // Diseñador de evaluaciones MCQ (blueprint con Objective IDs)
  if (hay.includes('premium assessment designer')) {
    const out = respondAssessment(user)
    if (out) return out
    return null
  }

  // Generador de tareas SHORT_ANSWER
  if (hay.includes('short-answer assessment author')) {
    const out = respondShortAnswer(user)
    if (out) return out
    return null
  }

  // Verificador de evidencias (grounding V32-6)
  if (hay.includes('evidence verification assessor')) {
    return respondEvidenceAssessor(user)
  }

  // Lección por partes (ruta por chunks WP5)
  if (hay.includes('senior technical instructor writing PART of a premium lesson')) {
    return generateLessonPart(system, user)
  }

  return null
}
