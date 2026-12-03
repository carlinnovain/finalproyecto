// =============================================================================
// AICF V3 — FASE 25B-1 — Course Blueprint Engine tests
// =============================================================================
// 11+ tests verifying:
//   1. Determinism (same inputs → same blueprint, deep equal)
//   2. Different levels produce different structures
//   3. Beginner → more modules, smaller lessons
//   4. Advanced → fewer modules, deeper lessons
//   5. capstone=YES forces true; capstone=NO forces false; AUTO decides
//   6. CUSTOM constraints respected when provided
//   7. CUSTOM constraints that harm quality produce warnings in knownRisks
//   8. customConstraints.totalDurationMinutes distributes time correctly
//   9. interactivityLevel=EXPERT produces more interactions per module than STANDARD
//   10. No Math.random / no LLM calls (static + runtime check)
//   11. ContentGenerator.ts hash unchanged
//   12. blueprintId is deterministic
//   13. generatedAt is fixed sentinel
// =============================================================================

import { describe, test, expect } from 'bun:test'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'

import {
  generateCourseBlueprint,
  computeBlueprintId,
  type BlueprintInputs,
} from '../CourseBlueprintEngine'

// -----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

const SOURCE_PATH = path.join(import.meta.dir, '..', 'CourseBlueprintEngine.ts')
const COURSE_DIR = path.join(import.meta.dir, '..', '..')
const CG_PATH = path.join(COURSE_DIR, 'ContentGenerator.ts')

function baseInputs(overrides: Partial<BlueprintInputs> = {}): BlueprintInputs {
  return {
    topic: 'Introduction to Data Engineering',
    audience: 'aspiring data engineers',
    level: 'intermediate',
    language: 'es',
    country: 'pe',
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// Test 1 — Determinism
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Determinism', () => {
  test('same inputs → same blueprint (deep equal)', () => {
    const inputs = baseInputs()
    const a = generateCourseBlueprint(inputs)
    const b = generateCourseBlueprint(inputs)
    expect(a).toEqual(b)
    // Also explicit deep equality on key fields
    expect(a.blueprintId).toBe(b.blueprintId)
    expect(a.generatedAt).toBe(b.generatedAt)
    expect(a.recommendedStructure).toEqual(b.recommendedStructure)
  })

  test('generatedAt is the fixed sentinel (deterministic)', () => {
    const bp = generateCourseBlueprint(baseInputs())
    expect(bp.generatedAt).toBe('2026-09-30T00:00:00.000Z')
  })

  test('blueprintId is deterministic (same inputs → same id)', () => {
    const inputs = baseInputs()
    expect(computeBlueprintId(inputs)).toBe(computeBlueprintId(inputs))
  })

  test('blueprintId differs across different inputs', () => {
    const a = computeBlueprintId(baseInputs({ level: 'beginner' }))
    const b = computeBlueprintId(baseInputs({ level: 'expert' }))
    expect(a).not.toBe(b)
  })
})

// -----------------------------------------------------------------------------
// Test 2 — Different levels produce different structures
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Level variation', () => {
  test('different levels produce different module counts', () => {
    const beg = generateCourseBlueprint(baseInputs({ level: 'beginner' }))
    const inter = generateCourseBlueprint(baseInputs({ level: 'intermediate' }))
    const adv = generateCourseBlueprint(baseInputs({ level: 'advanced' }))
    const exp = generateCourseBlueprint(baseInputs({ level: 'expert' }))
    const counts = new Set([
      beg.recommendedStructure.modules,
      inter.recommendedStructure.modules,
      adv.recommendedStructure.modules,
      exp.recommendedStructure.modules,
    ])
    // At least 2 different counts across the 4 levels
    expect(counts.size).toBeGreaterThanOrEqual(2)
  })

  // Test 3 — Beginner → more modules, smaller lessons
  test('beginner → more modules than advanced; smaller lessons than advanced', () => {
    const beg = generateCourseBlueprint(baseInputs({ level: 'beginner' }))
    const adv = generateCourseBlueprint(baseInputs({ level: 'advanced' }))
    expect(beg.recommendedStructure.modules).toBeGreaterThan(
      adv.recommendedStructure.modules
    )
    expect(beg.recommendedStructure.lessonsPerModule).toBeLessThan(
      adv.recommendedStructure.lessonsPerModule
    )
  })

  // Test 4 — Advanced → fewer modules, deeper lessons
  test('advanced → fewer modules than beginner; deeper lessons than beginner', () => {
    const adv = generateCourseBlueprint(baseInputs({ level: 'advanced' }))
    const beg = generateCourseBlueprint(baseInputs({ level: 'beginner' }))
    expect(adv.recommendedStructure.modules).toBeLessThan(
      beg.recommendedStructure.modules
    )
    expect(adv.recommendedStructure.lessonsPerModule).toBeGreaterThan(
      beg.recommendedStructure.lessonsPerModule
    )
  })
})

// -----------------------------------------------------------------------------
// Test 5 — capstone YES/NO/AUTO
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Capstone decision', () => {
  test('capstone=YES forces hasCapstone=true', () => {
    const bp = generateCourseBlueprint(
      baseInputs({ level: 'beginner', capstone: 'YES' })
    )
    expect(bp.recommendedStructure.hasCapstone).toBe(true)
  })

  test('capstone=NO forces hasCapstone=false', () => {
    const bp = generateCourseBlueprint(
      baseInputs({ level: 'expert', capstone: 'NO' })
    )
    expect(bp.recommendedStructure.hasCapstone).toBe(false)
  })

  test('capstone=AUTO → false for beginner+low-complexity', () => {
    // Simple topic at beginner level → AUTO should NOT enable capstone
    const bp = generateCourseBlueprint(
      baseInputs({
        topic: 'intro',
        level: 'beginner',
        capstone: 'AUTO',
        interactivityLevel: 'STANDARD',
      })
    )
    expect(bp.recommendedStructure.hasCapstone).toBe(false)
  })

  test('capstone=AUTO → true for advanced+high-complexity+high-interactivity', () => {
    // High-complexity topic at advanced level with HIGH interactivity →
    // AUTO should enable capstone
    const bp = generateCourseBlueprint(
      baseInputs({
        topic: 'Distributed Systems Architecture and Microservices Security',
        level: 'advanced',
        capstone: 'AUTO',
        interactivityLevel: 'HIGH',
        targetSkill: 'design distributed systems',
        industry: 'enterprise software',
      })
    )
    expect(bp.recommendedStructure.hasCapstone).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 6 — CUSTOM constraints respected
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — CUSTOM constraints', () => {
  test('customConstraints.minModules + maxModules respected', () => {
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'intermediate',
        moduleStrategy: 'CUSTOM',
        customConstraints: { minModules: 2, maxModules: 3 },
      })
    )
    expect(bp.recommendedStructure.modules).toBeGreaterThanOrEqual(2)
    expect(bp.recommendedStructure.modules).toBeLessThanOrEqual(3)
  })

  test('customConstraints.lessonsPerModule respected', () => {
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'intermediate',
        lessonStrategy: 'CUSTOM',
        customConstraints: { lessonsPerModule: 4 },
      })
    )
    expect(bp.recommendedStructure.lessonsPerModule).toBe(4)
  })
})

// -----------------------------------------------------------------------------
// Test 7 — CUSTOM constraints that harm quality produce warnings
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — CUSTOM warnings (no greenwashing)', () => {
  test('lessonsPerModule > 8 → warning', () => {
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'beginner',
        lessonStrategy: 'CUSTOM',
        customConstraints: { lessonsPerModule: 10 },
      })
    )
    expect(bp.knownRisks.length).toBeGreaterThan(0)
    expect(
      bp.knownRisks.some((r) =>
        r.includes('exceeds pedagogical upper bound')
      )
    ).toBe(true)
  })

  test('lessonsPerModule < 2 → warning', () => {
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'intermediate',
        lessonStrategy: 'CUSTOM',
        customConstraints: { lessonsPerModule: 1 },
      })
    )
    expect(
      bp.knownRisks.some((r) =>
        r.includes('below pedagogical minimum')
      )
    ).toBe(true)
  })

  test('maxModules below pedagogical lower bound → warning', () => {
    // For advanced level, lower bound is 3. maxModules=2 should warn.
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'advanced',
        moduleStrategy: 'CUSTOM',
        customConstraints: { maxModules: 2 },
      })
    )
    expect(
      bp.knownRisks.some((r) =>
        r.includes('below pedagogical lower bound')
      )
    ).toBe(true)
  })

  test('minModules above pedagogical upper bound → warning', () => {
    // For beginner level, upper bound is 6. minModules=10 should warn.
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'beginner',
        moduleStrategy: 'CUSTOM',
        customConstraints: { minModules: 10 },
      })
    )
    expect(
      bp.knownRisks.some((r) =>
        r.includes('exceeds pedagogical upper bound')
      )
    ).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 8 — totalDurationMinutes distributes time correctly
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Total duration distribution', () => {
  test('customConstraints.totalDurationMinutes honored (within rounding)', () => {
    const target = 300
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'intermediate',
        customConstraints: { totalDurationMinutes: target },
      })
    )
    // Engine scales all time components to fit target. Tolerance ±5 min for
    // rounding (each component is Math.round'd separately).
    expect(Math.abs(bp.recommendedStructure.totalTimeMinutes - target)).toBeLessThanOrEqual(5)
  })

  test('time breakdown sums to totalTimeMinutes', () => {
    const bp = generateCourseBlueprint(
      baseInputs({ level: 'advanced' })
    )
    const s = bp.recommendedStructure
    expect(
      s.estimatedLearnerTimeMinutes +
        s.practiceTimeMinutes +
        s.assessmentTimeMinutes
    ).toBe(s.totalTimeMinutes)
  })

  test('totalDurationMinutes too small → warning', () => {
    // 5 min target → far below pedagogical minimum
    const bp = generateCourseBlueprint(
      baseInputs({
        level: 'intermediate',
        customConstraints: { totalDurationMinutes: 5 },
      })
    )
    expect(
      bp.knownRisks.some((r) =>
        r.includes('below pedagogical minimum')
      )
    ).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 9 — interactivityLevel=EXPERT produces more interactions per module
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Interactivity ladder', () => {
  test('EXPERT → more interactionsPerModule than STANDARD', () => {
    const std = generateCourseBlueprint(
      baseInputs({ level: 'advanced', interactivityLevel: 'STANDARD' })
    )
    const exp = generateCourseBlueprint(
      baseInputs({ level: 'advanced', interactivityLevel: 'EXPERT' })
    )
    expect(exp.recommendedStructure.interactionsPerModule).toBeGreaterThan(
      std.recommendedStructure.interactionsPerModule
    )
  })

  test('HIGH → more interactionsPerModule than STANDARD', () => {
    const std = generateCourseBlueprint(
      baseInputs({ level: 'advanced', interactivityLevel: 'STANDARD' })
    )
    const high = generateCourseBlueprint(
      baseInputs({ level: 'advanced', interactivityLevel: 'HIGH' })
    )
    expect(high.recommendedStructure.interactionsPerModule).toBeGreaterThan(
      std.recommendedStructure.interactionsPerModule
    )
  })
})

// -----------------------------------------------------------------------------
// Test 10 — No Math.random / no LLM calls
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Purity (no greenwashing)', () => {
  // Strip comments before checking for forbidden patterns. This lets the
  // source file legitimately mention "No Math.random" in its docstring
  // while still detecting actual forbidden code.
  function stripComments(src: string): string {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
      .replace(/^\s*\/\/.*$/gm, '') // line comments
  }

  test('source file does not call Math.random / Date.now / new Date() or import z-ai-web-dev-sdk / @/lib/ai / AIFactory', () => {
    const source = stripComments(fs.readFileSync(SOURCE_PATH, 'utf8'))
    expect(source).not.toMatch(/\bMath\.random\s*\(/)
    expect(source).not.toMatch(/\bDate\.now\s*\(/)
    expect(source).not.toMatch(/\bnew\s+Date\s*\(/)
    expect(source).not.toMatch(/from\s+['"][^'"]*z-ai-web-dev-sdk/)
    expect(source).not.toMatch(/from\s+['"]@\/lib\/ai/)
    expect(source).not.toMatch(/from\s+['"][^'"]*AIFactory/)
  })

  test('runtime: Math.random is not called during generation', () => {
    const original = Math.random
    let called = false
    Math.random = () => {
      called = true
      return 0.5
    }
    try {
      generateCourseBlueprint(baseInputs())
      generateCourseBlueprint(baseInputs({ level: 'expert', capstone: 'YES' }))
      generateCourseBlueprint(
        baseInputs({
          customConstraints: { minModules: 2, maxModules: 4 },
        })
      )
    } finally {
      Math.random = original
    }
    expect(called).toBe(false)
  })

  test('runtime: Date.now is not called during generation', () => {
    const original = Date.now
    let called = false
    Date.now = () => {
      called = true
      return 0
    }
    try {
      generateCourseBlueprint(baseInputs())
    } finally {
      Date.now = original
    }
    expect(called).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Test 11 — ContentGenerator.ts hash unchanged
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Protected file integrity', () => {
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
  test('ContentGenerator.ts hash is ff3f8af6d731701631da5b4ab6691279', () => {
    const buf = fs.readFileSync(CG_PATH)
    const hash = createHash('md5').update(buf).digest('hex')
    expect(hash).toBe('ff3f8af6d731701631da5b4ab6691279')
  })
})

// -----------------------------------------------------------------------------
// Test 12 — Output sanity (extra coverage)
// ----------------------------------------------------------------------------

describe('CourseBlueprintEngine — Output sanity', () => {
  test('blueprint has reasoning array (non-empty)', () => {
    const bp = generateCourseBlueprint(baseInputs())
    expect(Array.isArray(bp.reasoning)).toBe(true)
    expect(bp.reasoning.length).toBeGreaterThan(0)
  })

  test('blueprint has competencies array (non-empty)', () => {
    const bp = generateCourseBlueprint(baseInputs())
    expect(Array.isArray(bp.competencies)).toBe(true)
    expect(bp.competencies.length).toBeGreaterThan(0)
  })

  test('outcome references topic and audience', () => {
    const bp = generateCourseBlueprint(
      baseInputs({ topic: 'XYZ', audience: 'engineers' })
    )
    expect(bp.outcome).toContain('XYZ')
    expect(bp.outcome).toContain('engineers')
  })

  test('priceRangeHint has currency and three numeric tiers', () => {
    const bp = generateCourseBlueprint(baseInputs({ country: 'pe' }))
    expect(bp.priceRangeHint.currency).toBe('PEN')
    expect(typeof bp.priceRangeHint.low).toBe('number')
    expect(typeof bp.priceRangeHint.target).toBe('number')
    expect(typeof bp.priceRangeHint.premium).toBe('number')
    expect(bp.priceRangeHint.low).toBeLessThanOrEqual(bp.priceRangeHint.target)
    expect(bp.priceRangeHint.target).toBeLessThanOrEqual(
      bp.priceRangeHint.premium
    )
  })

  test('premiumTarget is one of the 5 canonical values', () => {
    const bp = generateCourseBlueprint(baseInputs())
    const valid = [
      'NOT_READY',
      'DEVELOPMENT_REVIEW',
      'QUALITY_REVIEW',
      'PREMIUM_CANDIDATE',
      'PREMIUM_HIGH_CONFIDENCE',
    ]
    expect(valid).toContain(bp.premiumTarget)
  })

  test('totalLessons = modules × lessonsPerModule', () => {
    const bp = generateCourseBlueprint(baseInputs())
    const s = bp.recommendedStructure
    expect(s.totalLessons).toBe(s.modules * s.lessonsPerModule)
  })

  test('totalInteractions = modules × interactionsPerModule', () => {
    const bp = generateCourseBlueprint(baseInputs())
    const s = bp.recommendedStructure
    expect(s.totalInteractions).toBe(s.modules * s.interactionsPerModule)
  })
})
