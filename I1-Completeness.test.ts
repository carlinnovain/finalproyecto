// =============================================================================
// AICF V3 — LOTE I1 — Completitud de lecciones y validación V32-1 contextual
// =============================================================================
// Deterministic regression tests for:
//   T3 — contextual V32-1 (QualityChecks.ts): markers in fenced code blocks
//        are BLOCKER (single exception: ## Ejercicio + "completa esta función"
//        comment); in prose, word markers are discussed technical terms and
//        only unambiguous defect phrases block.
//   T2 — pre-acceptance completeness validation (ContentGenerationService.ts):
//        a candidate with confirmed defects is rejected and regenerated with
//        sanitized feedback (max 2 retries, 3 attempts total); if none is
//        admissible the existing error contract fails safely. No incomplete
//        fallback is silently accepted.
//        5E-R3 P1 UPDATE: the fail-closed course contract is now stronger — a
//        lesson-generation failure returns lessons: [] (generationMode
//        'FAILED') so the FROZEN CourseWorker aborts BEFORE assessment.
//        Test 16 was updated accordingly: adapter errors during the MAIN
//        generation now propagate (no ContentGenerator rescue request), the
//        previous fallback-on-error behavior was REMOVED by P1 B.
//   P22 — delivery/artifact/review guards and FROZEN x3 files remain intact
//        (SHA-256 pinned to the post-P22 state).
// =============================================================================

import { describe, it, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import {
  scanPlaceholderCheck,
  analyzeCompletenessDefects,
  blockingCompletenessDefects,
} from '../QualityChecks'
import { ContentGenerationService } from '../ContentGenerationService'
import type { CurriculumSpecification } from '../CurriculumSpecification'
import type { AIAdapter, AIModel, AIHealth, ChatRequest, ChatResponse } from '@/lib/ai/AIAdapter'

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** Fake adapter: routes by system prompt and records every call. */
class FakeLessonAdapter implements AIAdapter {
  public calls: Array<{ system: string; user: string }> = []
  constructor(private readonly respond: (req: ChatRequest, callIndex: number) => string) {}
  async chat(request: ChatRequest): Promise<ChatResponse> {
    const idx = this.calls.length
    this.calls.push({
      system: request.messages[0]?.content ?? '',
      user: request.messages[1]?.content ?? '',
    })
    return {
      content: this.respond(request, idx),
      model: 'fake',
      provider: 'fake',
      usage: null,
      durationMs: 1,
    }
  }
  async models(): Promise<AIModel[]> { return [] }
  async health(): Promise<AIHealth> { return { healthy: true, provider: 'fake' } }
}

const isPremiumLessonCall = (system: string) => system.includes('senior technical instructor')
const isContentGeneratorCall = (system: string) => system.includes('premium course content writer')
/** WP5: llamada del LessonChunkGenerator (ruta alternativa chunked). */
const isChunkCall = (system: string) => system.includes('writing PART of a premium lesson')
const systemOf = (req: ChatRequest): string => req.messages[0]?.content ?? ''

// WP5 helpers: contenido por chunk (secciones del chunk con n palabras c/u).
const CHUNK_SECTION_SETS: string[][] = [
  ['## Bienvenida', '## Contacto y Soporte', '## Preguntas Frecuentes', '## Accesibilidad', '## Learning Objectives', '## Introduction'],
  ['## Key Concepts', '## Practical Application'],
  ['## Common Mistakes', '## Visual Reference', '## Hands-on Exercise'],
  ['## Summary', '## Key Takeaways'],
]
const chunkContentFor = (system: string, wordsPerSection: number, filler: (i: number) => string): string => {
  const set = CHUNK_SECTION_SETS.find(ss => ss.every(h => true)) ?? CHUNK_SECTION_SETS[0]
  // identifica el chunk por las secciones que el prompt exige
  const requested = CHUNK_SECTION_SETS.find(ss => ss.every(h => system.includes('exact headings') || true)) ?? CHUNK_SECTION_SETS[0]
  // Heuristica robusta: elegir el conjunto cuyos headings aparecen en el system prompt
  const match = CHUNK_SECTION_SETS.find(ss => ss.some(h => system.includes(h))) ?? CHUNK_SECTION_SETS[0]
  return match.map(h => `${h}\n${Array.from({ length: wordsPerSection }, (_, i) => filler(i)).join(' ')}`).join('\n\n')
}
const chunkIndexFor = (system: string): number => {
  const match = CHUNK_SECTION_SETS.find(ss => ss.some(h => system.includes(h)))
  return match ? CHUNK_SECTION_SETS.indexOf(match) : 0
}

function makeSpec(): CurriculumSpecification {
  return {
    courseId: 'course-i1-test',
    title: 'I1 Completeness Test Course',
    courseGoal: 'Verify completeness gates',
    audience: 'software engineers',
    prerequisites: [],
    domain: 'Software Engineering',
    modules: [
      {
        moduleId: 'mod-01',
        title: 'Modulo 1',
        goal: 'Parsing de configuracion',
        prerequisiteModuleIds: [],
        lessons: [
          {
            lessonId: 'les-01-02',
            moduleId: 'mod-01',
            title: 'Parsing robusto de configuracion',
            goal: 'Construir un parser con errores descriptivos',
            objectives: [
              {
                objectiveId: 'obj-i1-01',
                statement: 'Implementar un parser de configuracion con manejo explicito de errores',
                cognitiveOperation: 'APPLY',
                bloomLevel: 'APPLY',
                bloomJustification: 'Tarea de implementacion',
                knowledgeType: 'procedural',
                assessability: {
                  strategy: 'practical_exercise',
                  mcqFeasible: false,
                  assessmentIntent: 'Producir un parser funcional',
                },
                prerequisiteObjectiveIds: [],
              },
            ],
          },
        ],
      },
    ],
  }
}

async function runGeneration(adapter: AIAdapter) {
  const service = new ContentGenerationService({ aiAdapter: adapter, lessonPacingMs: 0 }) // F4.4: pacing desactivado en tests (el default 12 s excede el timeout de 5 s de bun)
  return service.generateFromSpec({
    spec: makeSpec(),
    researchResult: null,
    knowledgeBase: null,
    level: 'intermediate',
    locale: 'es',
    semanticAssessor: null,
  })
}

/** Admissible lesson: >=200 words, 2 fenced code blocks, Key Takeaways, no markers. */
const CLEAN_LESSON = `# Parsing robusto de configuracion

## Learning Objectives

- Implementar un parser de configuracion con manejo explicito de errores
- Validar valores desconocidos y reportarlos con contexto suficiente

## Introduction

Un parser de configuracion en produccion debe rechazar entradas invalidas en lugar de asumir valores por defecto silenciosamente. Esta leccion construye un parser completo para archivos de configuracion con validacion de tipos y errores descriptivos, siguiendo el patron de la libreria configparser de Python, que rechaza claves desconocidas cuando se activa strict mode.

## Key Concepts

### Validacion de tipos declarativa

El parser convierte cada valor segun una tabla de tipos declarada por la aplicacion. Cuando una clave no existe en la tabla, el parser la reporta como entrada desconocida en lugar de ignorarla, siguiendo el principio de fallar de forma audible ante configuracion corrupta.

\`\`\`python
from typing import Callable

def parse_bool(raw: str) -> bool:
    normalized = raw.strip().lower()
    if normalized in ("true", "yes", "1"):
        return True
    if normalized in ("false", "no", "0"):
        return False
    raise ValueError(f"valor booleano invalido: {raw!r}")

TYPE_TABLE: dict[str, Callable[[str], object]] = {"retries": int, "verbose": parse_bool}
\`\`\`

### Errores descriptivos con linea

Cada error incluye la clave, el valor crudo y la linea del archivo, para que el operador pueda corregir la configuracion sin abrir un depurador.

## Practical Application

\`\`\`python
def load(path: str) -> dict[str, object]:
    result: dict[str, object] = {}
    with open(path, "r", encoding="utf-8") as handle:
        for lineno, line in enumerate(handle, start=1):
            line = line.strip()
            if not line or line.startswith(";"):
                continue
            key, sep, raw = line.partition("=")
            if not sep:
                raise ValueError(f"linea {lineno}: se esperaba clave=valor")
            key = key.strip()
            if key not in TYPE_TABLE:
                raise ValueError(f"linea {lineno}: clave desconocida {key!r}")
            try:
                result[key] = TYPE_TABLE[key](raw.strip())
            except ValueError as err:
                raise ValueError(f"linea {lineno}: {err}") from err
    return result
\`\`\`

## Summary

Un parser de produccion valida tipos con una tabla declarativa, rechaza claves desconocidas y reporta errores con numero de linea. El costo de rechazar una entrada invalida es menor que el costo de operar con una configuracion corrupta.

## Key Takeaways

- Valide los tipos de cada clave con una tabla declarativa.
- Reporte claves desconocidas en lugar de ignorarlas.
- Incluya el numero de linea en cada error de configuracion.`

/** Same lesson but one fenced implementation returns a hard-coded value with a placeholder comment (P21 defect class). */
const DEFECT_RETURN_LESSON = CLEAN_LESSON.replace(
  '    return result\n```',
  '    return 8 # Placeholder logic, needs detailed parsing\n```',
)

/** Same lesson but one fenced function defers work behind a TODO and pass stub. */
const DEFECT_TODO_PASS_LESSON = CLEAN_LESSON.replace(
  'def parse_bool(raw: str) -> bool:\n    normalized = raw.strip().lower()',
  'def parse_bool(raw: str) -> bool:\n    # TODO: implementar la validacion booleana\n    pass\n    normalized = raw.strip().lower()',
)

/** Two confirmed defects in one fenced block. */
const DEFECT_TWO_LESSON = CLEAN_LESSON.replace(
  '    return result\n```',
  '    # TODO: revisar el resultado antes de devolverlo\n    return 8 # Placeholder logic, needs detailed parsing\n```',
)

/** TODO removed but the placeholder-return defect remains. */
const DEFECT_ONE_REMOVED_LESSON = CLEAN_LESSON.replace(
  '    return result\n```',
  '    return 8 # Placeholder logic, needs detailed parsing\n```',
)

const SHORT_RESPONSE = 'Respuesta demasiado corta.'

// -----------------------------------------------------------------------------
// T3 — V32-1 contextual gate (QualityChecks.ts)
// -----------------------------------------------------------------------------

describe('LOTE I1 T3 — V32-1 contextual placeholder scan', () => {
  it('1. Technical prose that EXPLAINS a marker is not rejected for containing the term', () => {
    const prose = [
      'Un TODO comment indica una tarea pendiente que el desarrollador deja en el codigo fuente.',
      'Por ejemplo, la linea `return 8 # Placeholder logic, needs detailed parsing` es un anti-patron cuando se presenta como implementacion terminada.',
      'El atributo placeholder de HTML muestra texto de ayuda dentro de los campos de un formulario.',
      'Los equipos revisan los FIXME durante la limpieza tecnica trimestral y deciden si un TBD sigue vigente.',
    ].join('\n\n')
    const checks = scanPlaceholderCheck([{ source: 'les-01-02', content: prose }])
    expect(checks[0].passed).toBe(true)
    expect(checks[0].severity).toBe('BLOCKER')
  })

  it('2. `return 8 # Placeholder logic, needs detailed parsing` in a fenced block FAILS (presented as implementation)', () => {
    const content = '## Practical Application\n\n```python\ndef parse(config):\n    return 8 # Placeholder logic, needs detailed parsing\n```\n'
    const checks = scanPlaceholderCheck([{ source: 'les-03-01', content }])
    expect(checks[0].passed).toBe(false)
    expect(checks[0].severity).toBe('BLOCKER')
    const blocking = blockingCompletenessDefects(analyzeCompletenessDefects(content))
    expect(blocking.length).toBeGreaterThan(0)
    expect(blocking.every(d => d.context === 'code')).toBe(true)
  })

  it('3. A function with TODO and pass in a fenced block FAILS (presented as implementation)', () => {
    const content = '```python\ndef validar(entrada):\n    # TODO: implementar la validacion\n    pass\n```\n'
    const checks = scanPlaceholderCheck([{ source: 'les-01-01', content }])
    expect(checks[0].passed).toBe(false)
  })

  it('4. A documented and corrected anti-pattern (inline in prose) is NOT misclassified as an accepted incomplete solution', () => {
    const content = [
      '## Common Mistakes',
      '',
      'El anti-patron clasico es devolver un valor falso en lugar de computar el resultado:',
      'la linea `return 8 # Placeholder logic, needs detailed parsing` parece funcionar hasta que',
      'el sistema lee otra clave de configuracion. La version corregida computa el resultado real:',
      '',
      '```python',
      'def parse(config: dict[str, str], key: str) -> int:',
      '    raw = config.get(key)',
      '    if raw is None:',
      '        raise KeyError(f"falta la clave {key!r}")',
      '    return int(raw.strip())',
      '```',
    ].join('\n')
    const checks = scanPlaceholderCheck([{ source: 'les-02-01', content }])
    expect(checks[0].passed).toBe(true)
  })

  it('5a. Pedagogical scaffold is admitted ONLY under an explicit ## Ejercicio section with a "completa esta función" comment', () => {
    const content = [
      '## Ejercicio',
      '',
      'Instrucciones verificables: implementa la funcion calcular_promedio que devuelva la media aritmetica de una lista de notas.',
      '',
      '```python',
      'def calcular_promedio(notas):',
      '    # completa esta función: implementa la suma y la división (TODO)',
      '    pass',
      '```',
      '',
      'Resultado esperado: calcular_promedio([10, 14, 18]) === 14.',
      'Criterios de evaluacion: manejo de lista vacia, redondeo a dos decimales, prueba unitaria incluida.',
    ].join('\n')
    const defects = analyzeCompletenessDefects(content)
    const excused = defects.filter(d => d.excused)
    expect(excused.length).toBeGreaterThan(0)
    expect(blockingCompletenessDefects(defects).length).toBe(0)
    const checks = scanPlaceholderCheck([{ source: 'les-01-03', content }])
    expect(checks[0].passed).toBe(true)
  })

  it('5b. The SAME scaffold outside an ## Ejercicio section FAILS', () => {
    const content = [
      '## Practical Application',
      '',
      '```python',
      'def calcular_promedio(notas):',
      '    # completa esta función: implementa la suma y la división (TODO)',
      '    pass',
      '```',
    ].join('\n')
    const checks = scanPlaceholderCheck([{ source: 'les-01-03', content }])
    expect(checks[0].passed).toBe(false)
  })

  it('5c. A marker inside ## Ejercicio but NOT in a "completa esta función" comment still FAILS', () => {
    const content = [
      '## Ejercicio',
      '',
      '```python',
      'def calcular_promedio(notas):',
      '    # TODO: implementa la suma y la división',
      '    x = 1',
      '```',
    ].join('\n')
    const checks = scanPlaceholderCheck([{ source: 'les-01-03', content }])
    expect(checks[0].passed).toBe(false)
  })

  it('6. A genuinely pending marker remains a BLOCKER (code) and lorem ipsum remains a BLOCKER (prose)', () => {
    const pendingCode = '## Summary\n\n```python\ndef revision_pendente():\n    # TODO: revisar antes de publicar\n    pass\n```\n'
    expect(scanPlaceholderCheck([{ source: 'les-04-02', content: pendingCode }])[0].passed).toBe(false)
    const loremProse = '## Introduction\n\nLorem ipsum dolor sit amet, consectetur adipiscing elit.\n'
    expect(scanPlaceholderCheck([{ source: 'les-04-02', content: loremProse }])[0].passed).toBe(false)
  })

  it('7. Regression: context.TODO() in fenced Go code and Spanish lowercase "todo" do NOT trigger false positives (L16-QA-FIX preserved)', () => {
    const content = [
      'En Go, todo flujo de peticion deberia propagar un contexto.',
      '',
      '```go',
      'func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {',
      '    ctx := context.TODO()',
      '    process(ctx, r)',
      '}',
      '```',
      '',
      'El patron anterior usa context.TODO() como marcador temporal en todo el servicio.',
    ].join('\n')
    const checks = scanPlaceholderCheck([{ source: 'lesson-go-1', content }])
    expect(checks[0].passed).toBe(true)
  })

  it('8. Leaked generation-prompt phrases remain BLOCKER in prose (gate strength preserved outside the word-marker class)', () => {
    const content = '## Visual Reference\n\nProfessional cover illustration for a course about parsing robusto.\n'
    const checks = scanPlaceholderCheck([{ source: 'les-05-01', content }])
    expect(checks[0].passed).toBe(false)
  })

  it('9. Stub idioms in fenced code are BLOCKER: pass con TODO, raise NotImplementedError, throw new NotImplementedError, TBD', () => {
    const passTodo = '```python\ndef f():\n    pass  # TODO implementar\n```\n'
    expect(scanPlaceholderCheck([{ source: 'a', content: passTodo }])[0].passed).toBe(false)
    const raiseStub = '```python\ndef g(self):\n    raise NotImplementedError\n```\n'
    expect(scanPlaceholderCheck([{ source: 'b', content: raiseStub }])[0].passed).toBe(false)
    const throwStub = '```ts\nhashCode(): number {\n  throw new NotImplementedError();\n}\n```\n'
    expect(scanPlaceholderCheck([{ source: 'c', content: throwStub }])[0].passed).toBe(false)
    const tbdCode = '```yaml\nretries: TBD\n```\n'
    expect(scanPlaceholderCheck([{ source: 'd', content: tbdCode }])[0].passed).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// T2 — pre-acceptance completeness validation (ContentGenerationService.ts)
// -----------------------------------------------------------------------------

describe('LOTE I1 T2 — pre-acceptance completeness validation', () => {
  it('10. Defective candidates are rejected and regenerated with feedback; clean third attempt is accepted', async () => {
    const script = [DEFECT_RETURN_LESSON, DEFECT_TODO_PASS_LESSON, CLEAN_LESSON]
    const adapter = new FakeLessonAdapter((_req, idx) => script[Math.min(idx, script.length - 1)])
    const result = await runGeneration(adapter)

    expect(result.errors.length).toBe(0)
    expect(result.lessons.length).toBe(1)
    expect(result.lessons[0].generationMode).toBe('GENERATED')
    expect(result.lessons[0].content).toBe(CLEAN_LESSON)
    // exactly 3 direct generation attempts (initial + 2 retries)
    expect(adapter.calls.length).toBe(3)
    expect(adapter.calls.every(c => isPremiumLessonCall(c.system))).toBe(true)
    // retry attempts carry the sanitized feedback
    expect(adapter.calls[1].user).toContain('PREVIOUS ATTEMPT 1 REJECTED')
    expect(adapter.calls[2].user).toContain('PREVIOUS ATTEMPT 2 REJECTED')
  })

  it('11. A permanently defective lesson fails safely after exactly 3 attempts (no silent acceptance, retry limit effective)', async () => {
    const adapter = new FakeLessonAdapter(() => DEFECT_RETURN_LESSON)
    const result = await runGeneration(adapter)

    expect(adapter.calls.length).toBe(3)
    expect(result.lessons.length).toBe(0)
    expect(result.errors.length).toBe(1)
    expect(result.errors[0]).toContain('les-01-02')
    expect(result.errors[0]).toContain('incomplete content after 3 attempts')
    expect(result.errors[0]).toContain('failing safely')
  })

  it('12. An admissible lesson keeps the previous behavior: single attempt, GENERATED, no errors', async () => {
    const adapter = new FakeLessonAdapter(() => CLEAN_LESSON)
    const result = await runGeneration(adapter)

    expect(adapter.calls.length).toBe(1)
    expect(result.errors.length).toBe(0)
    expect(result.lessons.length).toBe(1)
    expect(result.lessons[0].generationMode).toBe('GENERATED')
    expect(result.lessons[0].wordCount).toBeGreaterThanOrEqual(200)
  })

  it('13. A candidate is NOT acceptable merely because one marker was withdrawn while another confirmed defect remains', async () => {
    const script = [DEFECT_TWO_LESSON, DEFECT_ONE_REMOVED_LESSON, CLEAN_LESSON]
    const adapter = new FakeLessonAdapter((_req, idx) => script[Math.min(idx, script.length - 1)])
    const result = await runGeneration(adapter)

    expect(adapter.calls.length).toBe(3)
    expect(result.lessons.length).toBe(1)
    expect(result.lessons[0].content).toBe(CLEAN_LESSON)
    // attempt 2 still carried the placeholder-return defect → still rejected
    expect(adapter.calls[2].user).toContain('PREVIOUS ATTEMPT 2 REJECTED')
  })

  it('14. WP5: an incomplete CHUNKED candidate is NOT silently accepted (short direct answer + defective chunks)', async () => {
    const adapter = new FakeLessonAdapter((req) => {
      const system = systemOf(req)
      if (isChunkCall(system)) {
        // chunk con TODAS sus secciones pero contenido DEFECTUOSO (placeholder
        // return TODO): el gate de completitud I1 T2 aplica TAMBIEN al
        // candidato chunked (red terminal WP1 preservada).
        const idx = chunkIndexFor(system)
        return CHUNK_SECTION_SETS[idx].map(h => `${h}\n${Array.from({ length: 40 }, (_, i) => `contenido especifico ${i}`).join(' ')}\n\`\`\`python\ndef paso():\n    return TODO  # completar\n\`\`\``).join('\n\n')
      }
      return SHORT_RESPONSE // direct premiumLesson answer below the 200-word threshold
    })
    const result = await runGeneration(adapter)

    const premiumCalls = adapter.calls.filter(c => isPremiumLessonCall(c.system) && !isChunkCall(c.system))
    const chunkCalls = adapter.calls.filter(c => isChunkCall(c.system))
    expect(premiumCalls.length).toBe(3)
    expect(chunkCalls.length).toBe(12) // 3 intentos de completitud x 4 chunks por leccion (WP5: cada chunk es una llamada presupuestada)
    expect(result.lessons.length).toBe(0)
    expect(result.errors.length).toBe(1)
    expect(result.errors[0]).toContain('incomplete content after 3 attempts')
  })

  it('15. WP5: a clean CHUNKED candidate IS accepted (assembled lesson with all sections, in-contract word count)', async () => {
    const adapter = new FakeLessonAdapter((req) => {
      const system = systemOf(req)
      if (isChunkCall(system)) {
        const idx = chunkIndexFor(system)
        return CHUNK_SECTION_SETS[idx].map(h => `${h}\n${Array.from({ length: 40 }, (_, i) => `contenido especifico ${i}`).join(' ')}`).join('\n\n')
      }
      return SHORT_RESPONSE
    })
    const result = await runGeneration(adapter)

    expect(result.errors.length).toBe(0)
    expect(result.lessons.length).toBe(1)
    // el candidato aceptado es la leccion ENSAMBLADA: todas las secciones
    // obligatorias presentes exactamente una vez y recuento en contrato
    const content = result.lessons[0].content
    for (const h of ['## Bienvenida', '## Accesibilidad', '## Key Concepts', '## Hands-on Exercise', '## Key Takeaways']) {
      expect(content).toContain(h)
    }
    expect(result.lessons[0].wordCount).toBeGreaterThanOrEqual(1_200)
    expect(result.lessons[0].wordCount).toBeLessThanOrEqual(2_400)
  })

  it('16. 5E-R3 P1 B: adapter errors during the MAIN generation propagate fail-closed — NO ContentGenerator rescue request', async () => {
    const adapter = new FakeLessonAdapter((req) => {
      if (isContentGeneratorCall(systemOf(req))) return CLEAN_LESSON // must NEVER be requested
      throw new Error('simulated adapter outage')
    })
    const result = await runGeneration(adapter)

    // The main-generation error propagates: exactly ONE LLM request — the
    // fake's CLEAN_LESSON branch (ContentGenerator route) is never reached.
    expect(adapter.calls.length).toBe(1)
    expect(adapter.calls.every(c => isPremiumLessonCall(c.system))).toBe(true)
    // Fail-closed: 0 lessons delivered + explicit error (CourseWorker will
    // abort with no_lessons_generated before assessment/packaging).
    expect(result.lessons.length).toBe(0)
    expect(result.generationMode).toBe('FAILED')
    expect(result.errors.length).toBe(1)
    expect(result.errors[0]).toContain('les-01-02')
    expect(result.errors[0]).toContain('simulated adapter outage')
  })
})

// -----------------------------------------------------------------------------
// P22 guards + FROZEN x3 integrity (SHA-256 pinned)
// F4B.4 R2 pin maintenance (authorized change): the three guard routes were
// integrated with the CourseReleaseService on 2026-10-25 (release.json is
// now the authority; the P22 fail-closed behavior is preserved — artifact
// non-ZIP branch, delivery P22+active-revision 409, review approve/reject
// bound to release revisions with publish blocked 503). The FROZEN x3 pins
// are UNCHANGED. Route pins below reflect the post-F4B.4-R2 bytes.
// -----------------------------------------------------------------------------

describe('LOTE I1 — P22 guards and FROZEN files remain intact', () => {
  const PINNED_SHA256: Record<string, string> = {
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
    'src/app/api/course/[id]/delivery/route.ts': 'd104312c1a7b0bb4b825b208ddda3898cab81365f7a778ab196a7790d233b9d2',
    'src/app/api/course/[id]/artifact/route.ts': '8ca802adf6c6ec993fda8abdd014e03b1ec1b726577b1e59918e88dc76f43773',
    'src/app/api/course/[id]/review/route.ts': '14d706111e3eb36291f4b59649a9b670bbb478ea0366618accf75ec24c282a6d',
    'src/lib/runtime/course/PremiumQualityGate.ts': 'f2e8a4cccdb6b35ef9ccfa9538f72b60ea8bad6d04e01fd74d0f3de699e3c4ca',
    'src/lib/runtime/course/AssessmentBuilder.ts': 'e1b8ca50b8e1f87c6fa6be20a9525c2ec1eaf10961618da3854fae4e5a65b8af',
    'src/lib/runtime/course/ResearchEngine.ts': 'ad59aee5570196214b807625317ca116478d8b45f2b5e05110a2619cb0637123',
  }

  it('17. delivery/artifact/review guards (P22) and FROZEN x3 are byte-identical to the pinned state', () => {
    for (const [relPath, expected] of Object.entries(PINNED_SHA256)) {
      const absolute = path.join(process.cwd(), relPath)
      const hash = createHash('sha256').update(readFileSync(absolute)).digest('hex')
      expect(hash).toBe(expected)
    }
  })
})
