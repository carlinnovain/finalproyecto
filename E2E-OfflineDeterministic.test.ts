// =============================================================================
// E2E-OfflineDeterministic.test.ts — AICF V5.2 (mandato 08, Fase B — Gate B)
// =============================================================================
// Test PADRE de E2E_OFFLINE_DETERMINISTIC: ejecuta el child aislado (el stub
// de fetch y el respondedor determinista son globales al proceso) y verifica
// el veredicto. El child recorre la RUTA REAL de generación:
//
//   POST /api/generate-course (route real, en proceso, con GenerationAuthGuard
//   y FreeOnlyRoutingGuard reales) → CourseWorker REAL (FROZEN #7, sin mocks)
//   → research → curriculum → 12 lecciones → 36 MCQ + 15 SHORT_ANSWER →
//   gates reales → HTML delivery → ZIP → extracción fuera del proyecto →
//   Viewer sobre los bytes empaquetados.
//
// Fronteras externas simuladas (adaptadores deterministas, CERO red):
//   LLM (LiteLLMAdapter real + loopback stub), Tavily (/search + /extract),
//   Kroki (SVG determinista), proveedores de imágenes (404 → fallback SVG
//   local). Todas enumeradas en EVIDENCE.json del child.
//
// El child limpia el curso del almacén tras capturar la evidencia en tmpdir.
// =============================================================================
import { describe, it, expect } from 'bun:test'
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'

const CHILD = path.join(__dirname, 'e2e', 'E2E-OfflineDeterministic.child.ts')

interface Verdict {
  ok: boolean
  label: string
  httpStatus: number
  courseId?: string
  jobId?: string
  status?: string
  qualityScore?: number | null
  premiumScore?: number | null
  premiumDecision?: string | null
  commercialReadinessScore?: number | null
  release?: { revision?: number; status?: string; zipSha256?: string; zipPath?: string } | null
  extraction?: Record<string, unknown>
  viewer?: Record<string, unknown>
  boundaryStats?: Record<string, unknown>
  elapsedMs?: number
  errorTail?: string
}

describe('E2E_OFFLINE_DETERMINISTIC — Fase B (mandato 08): curso Premium completo por el pipeline interno real', () => {
  it('genera un curso Premium completo, empaqueta ZIP, extrae fuera del proyecto y abre el Viewer sobre los bytes reales', () => {
    const proc = spawnSync('bun', [CHILD], {
      cwd: process.cwd(),
      encoding: 'utf-8',
      timeout: 360_000,
      env: { ...process.env, NODE_ENV: 'test' },
    })
    const marker = proc.stdout.lastIndexOf('__VERDICT__')
    expect(marker).toBeGreaterThanOrEqual(0)
    const verdict: Verdict = JSON.parse(proc.stdout.slice(marker + '__VERDICT__'.length).split('\n')[0])

    // --- Contrato del pipeline real (nada simulado salvo fronteras externas) ---
    expect(verdict.ok).toBe(true)
    expect(verdict.label).toBe('E2E_OFFLINE_DETERMINISTIC')
    expect(verdict.httpStatus).toBe(200)
    expect(verdict.status).toBe('completed')
    expect(verdict.courseId).toMatch(/^course-/)
    expect(verdict.jobId).toMatch(/^job-/)

    // --- Gates reales, sin umbrales rebajados ---
    expect(verdict.premiumDecision).toBe('PREMIUM_READY')
    expect(verdict.premiumScore ?? 0).toBeGreaterThanOrEqual(90)
    expect(verdict.commercialReadinessScore ?? 0).toBeGreaterThanOrEqual(70)

    // --- Empaquetado ZIP real ---
    expect(verdict.release?.status).toBe('PACKAGED')
    expect(verdict.release?.zipSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(verdict.release?.revision).toBe(1)

    // --- Extracción limpia fuera del proyecto ---
    expect(verdict.extraction?.ok).toBe(true)
    expect(verdict.extraction?.zipSha256MatchesRelease).toBe(true)
    expect(verdict.extraction?.absoluteRefs).toBe(0)
    expect((verdict.extraction?.missingAssets as string[]) ?? []).toHaveLength(0)

    // --- Viewer sobre los bytes realmente empaquetados ---
    expect(verdict.viewer?.ok).toBe(true)
    expect(verdict.viewer?.bytesMatch).toBe(true)

    // --- Fronteras simuladas contadas y sin fugas de red ---
    const bs = verdict.boundaryStats ?? {}
    expect(bs.llmCalls).toBeGreaterThan(0)
    expect(bs.llmUnmatched).toBe(0)
    expect(bs.blockedExternal).toBe(0)
  }, 400_000)
})
