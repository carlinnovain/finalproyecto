// =============================================================================
// AICF v3 — F4.6.3 — PER-STAGE MODEL (lesson main route 'deepseek/deepseek-v4-flash')
// =============================================================================
// Mandate: the lesson main route (ContentGenerationService) asks DeepSeek
// V4-Flash EXPLICITLY (thinking 'minimal' plans the bounded 1,500-2,000-word
// contract — F4.6/F4.6.2 evidence); assessments and every other pipeline
// call keep the logical 'default' (→ 'aicf-default' → pool order 1 = Gemini
// 3.6 Flash, 65K output, no thinking — F4.6.2 canary evidence: DeepSeek burns
// the low FROZEN assessment budgets on internal thinking even with 'none').
//
//   LM-1  Happy path: the main lesson route asks model 'deepseek/deepseek-v4-flash'
//         together with reasoningEffort 'minimal' (the F4.6.3 composite).
//   LM-2  Truncation regeneration (finishReason='length' attempt 1 → 'stop'
//         attempt 2): EVERY attempt keeps the explicit model AND
//         reasoningEffort 'minimal' (the per-stage model is never lost on
//         retry); the complete retry is accepted.
//
// Offline, hermetic, US$0 — a scripted adapter; NO provider is contacted.
// =============================================================================

import { describe, it, expect, afterEach } from 'bun:test'
import { rmSync } from 'node:fs'
import * as path from 'node:path'

import { ContentGenerationService } from '@/lib/runtime/course/ContentGenerationService'
import type { CurriculumSpecification } from '@/lib/runtime/course/CurriculumSpecification'
import type { AIAdapter, AIModel, AIHealth, ChatRequest, ChatResponse } from '@/lib/ai/AIAdapter'

const COURSES_ROOT = path.join(process.cwd(), 'experiments', 'fase64', 'courses')

/** Admissible premium lesson (>=200 words, required sections, code blocks,
 * Key Takeaways) — deterministic acceptance shape (I1-Completeness style). */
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

TYPE_TABLE: dict[str, Callable[[str, object]]] = {"retries": int, "verbose": parse_bool}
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

/** Canary-shaped truncated attempt: ~1.4K words of real-looking content cut
 * at the output token limit (finishReason='length'). */
const TRUNCATED_LESSON = Array.from({ length: 140 }, (_, i) =>
  `Seccion ${i}: PostgreSQL streaming replication envia registros WAL del primario a las replicas en modo standby.`,
).join('\n')

interface ScriptedReply {
  content: string
  finishReason?: string
}

/** Scripted adapter: records every ChatRequest (the pin evidence) and
 * replays per-call scripted content + finishReason. */
class ScriptedModelAdapter implements AIAdapter {
  public calls: ChatRequest[] = []
  constructor(private readonly script: (req: ChatRequest, idx: number) => ScriptedReply) {}
  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.calls.push(request)
    const reply = this.script(request, this.calls.length - 1)
    return {
      content: reply.content,
      model: 'deepseek/deepseek-v4-flash',
      provider: 'deepseek',
      usage: null,
      durationMs: 1,
      finishReason: reply.finishReason ?? 'stop',
    }
  }
  async models(): Promise<AIModel[]> { return [] }
  async health(): Promise<AIHealth> { return { healthy: true, provider: 'deepseek' } }
}

function makeSpec(courseId: string): CurriculumSpecification {
  return {
    courseId,
    title: 'F4.6.3 per-stage model test',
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

const createdCourses: string[] = []
afterEach(() => {
  for (const c of createdCourses) {
    rmSync(path.join(COURSES_ROOT, c), { recursive: true, force: true })
  }
  createdCourses.length = 0
  rmSync(path.join(COURSES_ROOT, '_diagnostics'), { recursive: true, force: true })
})

async function runGeneration(adapter: AIAdapter, courseId: string): Promise<Awaited<ReturnType<ContentGenerationService['generateFromSpec']>>> {
  createdCourses.push(courseId)
  const service = new ContentGenerationService({ aiAdapter: adapter, lessonPacingMs: 0 }) // pacing off in tests (12s default exceeds bun's 5s timeout)
  return service.generateFromSpec({
    spec: makeSpec(courseId),
    researchResult: null,
    knowledgeBase: null,
    level: 'intermediate',
    locale: 'es',
    semanticAssessor: null,
  })
}

describe('F4.6.3 — per-stage model: the lesson main route asks DeepSeek explicitly', () => {
    // TRANSFORMADO (mandato 08 §7): bajo PRIMARY_PAID_PAUSED (politica WP4,
    // US\$0/FREE_ONLY vigente) la ruta principal de lecciones pide el ALIAS
    // GRATUITO 'aicf-default' — NO el modelo pagado. Este test verifica el
    // estado pausado REAL: el contrato F4.6 (reasoningEffort 'minimal' y
    // maxTokens 24.576) VIAJA IGUAL con el alias. La asercion original
    // (modelo explicito 'deepseek/deepseek-v4-flash') se reactiva junto con
    // el Plano B del operador; no se ejecuta contra el proveedor pagado.
  it("LM-1. happy path (estado PAUSADO/FREE_ONLY) → calls[0].model === 'aicf-default' AND reasoningEffort 'minimal'", async () => {
    const adapter = new ScriptedModelAdapter(() => ({ content: CLEAN_LESSON, finishReason: 'stop' }))
    const result = await runGeneration(adapter, 'course-f463-lm1-model')
    expect(result.generationMode).toBe('GENERATED')
    expect(result.lessons.length).toBe(1)
    expect(adapter.calls.length).toBe(1)
    expect(adapter.calls[0].model).toBe('aicf-default')
    expect(adapter.calls[0].reasoningEffort).toBe('minimal')
    // The F4.6 budget contract travels with the explicit model.
    expect(adapter.calls[0].maxTokens).toBe(24_576)
  })

    // TRANSFORMADO (mandato 08 §7): misma transformacion que LM-1 — la
    // regeneracion por truncamiento conserva el ALIAS gratuito y el contrato
    // F4.6 completo bajo PRIMARY_PAID_PAUSED.
  it("LM-2. truncation regeneration (estado PAUSADO/FREE_ONLY) → TODOS los intentos conservan model 'aicf-default' y reasoningEffort 'minimal'", async () => {
    const adapter = new ScriptedModelAdapter((_req, idx) =>
      idx === 0 ? { content: TRUNCATED_LESSON, finishReason: 'length' } : { content: CLEAN_LESSON, finishReason: 'stop' })
    const result = await runGeneration(adapter, 'course-f463-lm2-regen')
    expect(result.generationMode).toBe('GENERATED')
    expect(result.lessons.length).toBe(1)
    expect(adapter.calls.length).toBe(2)
    for (const call of adapter.calls) {
      expect(call.model).toBe('aicf-default')
      expect(call.reasoningEffort).toBe('minimal')
    }
  })
})
