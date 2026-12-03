// =============================================================================
// ShortAnswerStudentJourney.test.ts — FASE C (mandato 08 §5, Gate C)
// =============================================================================
// Test PADRE del recorrido del estudiante de respuesta corta. Ejecuta el
// child aislado (stub de fetch del LLM del juez) y verifica el veredicto:
//   respuesta → envío autenticado (directa + BFF) → ShortAnswerJudge REAL →
//   resultado/feedback → persistencia → visualización restaurable.
// =============================================================================
import { describe, it, expect } from 'bun:test'
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'

const CHILD = path.join(__dirname, 'ShortAnswerStudentJourney.child.ts')

interface Verdict {
  passed: number
  failed: number
  results: Record<string, string>
  crash?: string
}

describe('FASE C (Gate C) — Recorrido SHORT_ANSWER del estudiante con Judge real', () => {
  it('respuesta → envío autenticado → Judge → feedback → persistencia → visualización (34 comprobaciones)', () => {
    const proc = spawnSync('bun', [CHILD], {
      cwd: process.cwd(),
      encoding: 'utf-8',
      timeout: 120_000,
      env: { ...process.env, NODE_ENV: 'test' },
    })
    const marker = proc.stdout.lastIndexOf('__VERDICT__')
    expect(marker).toBeGreaterThanOrEqual(0)
    const verdict: Verdict = JSON.parse(proc.stdout.slice(marker + '__VERDICT__'.length).split('\n')[0])

    expect(verdict.crash).toBeUndefined()
    expect(verdict.failed).toBe(0)
    expect(verdict.passed).toBeGreaterThanOrEqual(34)

    // Requisitos nominales del mandato §5 presentes en el veredicto:
    for (const required of [
      'ruta: 200 respuesta correcta',
      'ruta: parcial passed=false',
      'ruta: incorrecta score=0',
      'ruta: 422 respuesta vacía',
      'ruta: 422 excede límite 4000',
      'ruta: 502 fallo del juez',
      'persistencia: attempts incrementado (doble envío)',
      'player: restauracion de veredicto previo',
      'player: MCQ intacto (quiz-view + submit)',
    ]) {
      expect(verdict.results[required]).toBe('PASS')
    }
  }, 150_000)
})
