// =============================================================================
// AICF V3 — FASE 25B-1 — Interaction Taxonomy + Planner tests
// =============================================================================
// 15+ tests covering:
//   1.  All 22 types defined with required fields
//   2.  Type id is canonical (lowercase_with_underscores)
//   3.  Each type has assessable flag correctly set
//   4.  Planner is deterministic (same input → same output)
//   5.  Every interaction has objectiveId (no orphan interactions)
//   6.  Lessons with 0 objectives → 0 interactions
//   7.  HIGH interactivity → more variety than STANDARD
//   8.  EXPERT interactivity → includes scenario_decision/case_study/simulation
//   9.  Only ONE capstone per course
//   10. Only ONE final_assessment per course
//   11. Technical courseType → includes guided_exercise or simulation
//   12. Business courseType → includes case_study or scenario_decision
//   13. hasCapstone=false → 0 capstone interactions
//   14. No Math.random / no LLM imports
//   15. ContentGenerator.ts hash unchanged
// =============================================================================

import { describe, test, expect } from 'bun:test'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'

import {
  INTERACTION_TAXONOMY,
  INTERACTION_TYPE_IDS,
  getInteractionTypeDef,
  isAssessable,
  isCanonicalInteractionId,
  type InteractionType,
  type InteractionTypeDefinition,
} from '../InteractionTaxonomy'

import {
  planInteractions,
  type InteractionPlannerInput,
  type PlannerModule,
  type PlannerObjective,
} from '../InteractionPlanner'

// -----------------------------------------------------------------------------
// Paths
// ----------------------------------------------------------------------------

const TAXONOMY_PATH = path.join(
  import.meta.dir,
  '..',
  'InteractionTaxonomy.ts'
)
const PLANNER_PATH = path.join(
  import.meta.dir,
  '..',
  'InteractionPlanner.ts'
)
const COURSE_DIR = path.join(import.meta.dir, '..', '..')
const CG_PATH = path.join(COURSE_DIR, 'ContentGenerator.ts')

// -----------------------------------------------------------------------------
// Fixtures
// ----------------------------------------------------------------------------

function makeStructure(opts: {
  moduleCount?: number
  lessonsPerModule?: number
  objectivesPerLesson?: number
  courseType?: string
  level?: 'beginner' | 'intermediate' | 'advanced' | 'expert'
  interactivityLevel?: 'AUTO' | 'STANDARD' | 'HIGH' | 'EXPERT'
  hasCapstone?: boolean
  hasFinalAssessment?: boolean
  hasDiagnostic?: boolean
  includeEmptyLesson?: boolean
  courseId?: string
}): InteractionPlannerInput {
  const moduleCount = opts.moduleCount ?? 3
  const lessonsPerModule = opts.lessonsPerModule ?? 4
  const objectivesPerLesson = opts.objectivesPerLesson ?? 3
  const courseId = opts.courseId ?? 'course-test'

  const modules: PlannerModule[] = []
  for (let m = 0; m < moduleCount; m++) {
    const lessons = []
    for (let l = 0; l < lessonsPerModule; l++) {
      // If includeEmptyLesson, make the middle lesson of middle module empty
      const isEmptyEmpty =
        opts.includeEmptyLesson &&
        m === Math.floor(moduleCount / 2) &&
        l === Math.floor(lessonsPerModule / 2)

      const objectives: PlannerObjective[] = isEmptyEmpty
        ? []
        : Array.from({ length: objectivesPerLesson }, (_, o) => ({
            objectiveId: `obj-m${m}l${l}o${o}`,
            bloom: 'remember',
          }))
      lessons.push({
        lessonId: `lesson-m${m}l${l}`,
        lessonIndex: l,
        objectives,
      })
    }
    modules.push({
      moduleId: `module-${m}`,
      moduleIndex: m,
      lessons,
    })
  }

  return {
    courseId,
    courseType: opts.courseType ?? 'general',
    level: opts.level ?? 'intermediate',
    interactivityLevel: opts.interactivityLevel ?? 'STANDARD',
    hasCapstone: opts.hasCapstone ?? false,
    hasFinalAssessment: opts.hasFinalAssessment ?? false,
    hasDiagnostic: opts.hasDiagnostic ?? false,
    modules,
  }
}

// -----------------------------------------------------------------------------
// Test 1 — All 22 types defined with required fields
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy — 22 canonical types', () => {
  test('INTERACTION_TAXONOMY has exactly 22 types', () => {
    expect(INTERACTION_TAXONOMY.length).toBe(22)
  })

  test('INTERACTION_TYPE_IDS has 22 ids', () => {
    expect(INTERACTION_TYPE_IDS.length).toBe(22)
  })

  test('all 22 ids are unique', () => {
    const ids = INTERACTION_TAXONOMY.map((t) => t.id)
    expect(new Set(ids).size).toBe(22)
  })

  test('each type has all required fields populated', () => {
    for (const def of INTERACTION_TAXONOMY) {
      expect(typeof def.id).toBe('string')
      expect(def.id.length).toBeGreaterThan(0)
      expect(typeof def.label).toBe('string')
      expect(def.label.length).toBeGreaterThan(0)
      expect(typeof def.description).toBe('string')
      expect(def.description.length).toBeGreaterThan(0)
      expect([
        'remember',
        'understand',
        'apply',
        'analyze',
        'evaluate',
        'create',
      ]).toContain(def.cognitiveLevel)
      expect(typeof def.assessable).toBe('boolean')
      expect(typeof def.requiresOptions).toBe('boolean')
      expect(typeof def.requiresRubric).toBe('boolean')
      expect(['immediate', 'deferred', 'none']).toContain(def.feedbackType)
      expect([
        'recall',
        'understand',
        'apply',
        'analyze',
        'evaluate',
        'create',
      ]).toContain(def.typicalDifficulty)
    }
  })

  test('all 22 expected canonical ids are present', () => {
    const expected: InteractionType[] = [
      'knowledge_check',
      'multiple_choice',
      'multiple_select',
      'true_false',
      'matching',
      'ordering',
      'drag_drop',
      'flashcards',
      'hotspots',
      'tabs_accordions',
      'interactive_diagrams',
      'scenario_decision',
      'branching_scenario',
      'case_study',
      'simulation',
      'guided_exercise',
      'reflection_prompt',
      'short_answer',
      'rubric_assignment',
      'practical_challenge',
      'capstone',
      'final_assessment',
    ]
    const ids = new Set(INTERACTION_TYPE_IDS)
    for (const id of expected) {
      expect(ids.has(id)).toBe(true)
    }
  })
})

// -----------------------------------------------------------------------------
// Test 2 — Type id is canonical (lowercase_with_underscores)
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy — canonical id format', () => {
  test('every id matches lowercase_with_underscores regex', () => {
    const re = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/
    for (const def of INTERACTION_TAXONOMY) {
      expect(re.test(def.id)).toBe(true)
    }
  })

  test('isCanonicalInteractionId returns true for all 22 ids', () => {
    for (const id of INTERACTION_TYPE_IDS) {
      expect(isCanonicalInteractionId(id)).toBe(true)
    }
  })

  test('isCanonicalInteractionId returns false for invalid ids', () => {
    expect(isCanonicalInteractionId('MultipleChoice')).toBe(false)
    expect(isCanonicalInteractionId('multiple-choice')).toBe(false)
    expect(isCanonicalInteractionId('multipleChoice')).toBe(false)
    expect(isCanonicalInteractionId('bogus_type')).toBe(false)
    expect(isCanonicalInteractionId('')).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Test 3 — assessable flags
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy — assessable flags (no greenwashing)', () => {
  test('knowledge_check is NOT assessable', () => {
    expect(isAssessable('knowledge_check')).toBe(false)
  })

  test('reflection_prompt is NOT assessable', () => {
    expect(isAssessable('reflection_prompt')).toBe(false)
  })

  test('flashcards is NOT assessable', () => {
    expect(isAssessable('flashcards')).toBe(false)
  })

  test('tabs_accordions is NOT assessable (exploration)', () => {
    expect(isAssessable('tabs_accordions')).toBe(false)
  })

  test('guided_exercise is NOT assessable (formative)', () => {
    expect(isAssessable('guided_exercise')).toBe(false)
  })

  test('short_answer is NOT assessable (no rubric)', () => {
    expect(isAssessable('short_answer')).toBe(false)
  })

  test('multiple_choice, multiple_select, true_false ARE assessable', () => {
    expect(isAssessable('multiple_choice')).toBe(true)
    expect(isAssessable('multiple_select')).toBe(true)
    expect(isAssessable('true_false')).toBe(true)
  })

  test('capstone, rubric_assignment, practical_challenge, final_assessment ARE assessable', () => {
    expect(isAssessable('capstone')).toBe(true)
    expect(isAssessable('rubric_assignment')).toBe(true)
    expect(isAssessable('practical_challenge')).toBe(true)
    expect(isAssessable('final_assessment')).toBe(true)
  })

  test('scenario_decision, branching_scenario, case_study, simulation ARE assessable', () => {
    expect(isAssessable('scenario_decision')).toBe(true)
    expect(isAssessable('branching_scenario')).toBe(true)
    expect(isAssessable('case_study')).toBe(true)
    expect(isAssessable('simulation')).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 4 — Planner is deterministic
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Determinism', () => {
  test('same input → same output (deep equal)', () => {
    const input = makeStructure({})
    const a = planInteractions(input)
    const b = planInteractions(input)
    expect(a).toEqual(b)
  })

  test('different courseId → different interactionIds', () => {
    const a = planInteractions(makeStructure({ courseId: 'course-A' }))
    const b = planInteractions(makeStructure({ courseId: 'course-B' }))
    expect(a[0].interactionId).not.toBe(b[0].interactionId)
  })
})

// -----------------------------------------------------------------------------
// Test 5 — Every interaction has objectiveId
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Objective alignment (no orphans)', () => {
  test('every interaction has a non-empty objectiveId', () => {
    const plan = planInteractions(makeStructure({}))
    expect(plan.length).toBeGreaterThan(0)
    for (const ix of plan) {
      expect(typeof ix.objectiveId).toBe('string')
      expect(ix.objectiveId.length).toBeGreaterThan(0)
    }
  })

  test('every interaction.objectiveId is one of the provided objectiveIds', () => {
    const input = makeStructure({})
    const validIds = new Set<string>()
    for (const mod of input.modules) {
      for (const lesson of mod.lessons) {
        for (const obj of lesson.objectives) {
          validIds.add(obj.objectiveId)
        }
      }
    }
    const plan = planInteractions(input)
    for (const ix of plan) {
      expect(validIds.has(ix.objectiveId)).toBe(true)
    }
  })
})

// -----------------------------------------------------------------------------
// Test 6 — Lessons with 0 objectives → 0 interactions
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Honest abstention', () => {
  test('lesson with 0 objectives produces 0 interactions for that lesson', () => {
    const input = makeStructure({ includeEmptyLesson: true })
    // Find the empty lesson id
    let emptyLessonId: string | null = null
    for (const mod of input.modules) {
      for (const lesson of mod.lessons) {
        if (lesson.objectives.length === 0) {
          emptyLessonId = lesson.lessonId
          break
        }
      }
      if (emptyLessonId) break
    }
    expect(emptyLessonId).not.toBeNull()
    const plan = planInteractions(input)
    const interactionsForEmpty = plan.filter(
      (ix) => ix.lessonId === emptyLessonId
    )
    expect(interactionsForEmpty.length).toBe(0)
  })

  test('all-empty course → 0 interactions (abstention)', () => {
    const input = makeStructure({ objectivesPerLesson: 0 })
    const plan = planInteractions(input)
    expect(plan.length).toBe(0)
  })
})

// -----------------------------------------------------------------------------
// Test 7 — HIGH interactivity → more variety than STANDARD
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Interactivity ladder', () => {
  test('HIGH interactivity produces more distinct types than STANDARD', () => {
    const standardPlan = planInteractions(
      makeStructure({
        interactivityLevel: 'STANDARD',
        moduleCount: 5,
        lessonsPerModule: 4,
      })
    )
    const highPlan = planInteractions(
      makeStructure({
        interactivityLevel: 'HIGH',
        moduleCount: 5,
        lessonsPerModule: 4,
      })
    )
    const stdTypes = new Set(standardPlan.map((ix) => ix.type))
    const highTypes = new Set(highPlan.map((ix) => ix.type))
    expect(highTypes.size).toBeGreaterThan(stdTypes.size)
  })

  test('HIGH interactivity produces more total interactions than STANDARD', () => {
    const stdPlan = planInteractions(
      makeStructure({
        interactivityLevel: 'STANDARD',
        moduleCount: 5,
        lessonsPerModule: 4,
      })
    )
    const highPlan = planInteractions(
      makeStructure({
        interactivityLevel: 'HIGH',
        moduleCount: 5,
        lessonsPerModule: 4,
      })
    )
    expect(highPlan.length).toBeGreaterThan(stdPlan.length)
  })
})

// -----------------------------------------------------------------------------
// Test 8 — EXPERT interactivity → includes scenario_decision/case_study/sim
// ----------------------------------------------------------------------------

describe('InteractionPlanner — EXPERT signature', () => {
  test('EXPERT interactivity includes scenario_decision or case_study or simulation', () => {
    const plan = planInteractions(
      makeStructure({
        interactivityLevel: 'EXPERT',
        level: 'advanced',
      })
    )
    const targetTypes: InteractionType[] = [
      'scenario_decision',
      'case_study',
      'simulation',
    ]
    const present = plan.some((ix) =>
      targetTypes.includes(ix.type as InteractionType)
    )
    expect(present).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 9 — Only ONE capstone per course
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Capstone singleton', () => {
  test('hasCapstone=true → exactly 1 capstone interaction', () => {
    const plan = planInteractions(
      makeStructure({ hasCapstone: true })
    )
    const capstones = plan.filter((ix) => ix.type === 'capstone')
    expect(capstones.length).toBe(1)
  })

  test('hasCapstone=true with EXPERT+advanced → still exactly 1 capstone', () => {
    const plan = planInteractions(
      makeStructure({
        hasCapstone: true,
        interactivityLevel: 'EXPERT',
        level: 'advanced',
        moduleCount: 5,
        lessonsPerModule: 4,
      })
    )
    const capstones = plan.filter((ix) => ix.type === 'capstone')
    expect(capstones.length).toBe(1)
  })
})

// -----------------------------------------------------------------------------
// Test 10 — Only ONE final_assessment per course
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Final assessment singleton', () => {
  test('hasFinalAssessment=true → exactly 1 final_assessment', () => {
    const plan = planInteractions(
      makeStructure({ hasFinalAssessment: true })
    )
    const finals = plan.filter((ix) => ix.type === 'final_assessment')
    expect(finals.length).toBe(1)
  })

  test('capstone + final_assessment both true → 1 of each', () => {
    const plan = planInteractions(
      makeStructure({
        hasCapstone: true,
        hasFinalAssessment: true,
      })
    )
    expect(plan.filter((ix) => ix.type === 'capstone').length).toBe(1)
    expect(plan.filter((ix) => ix.type === 'final_assessment').length).toBe(1)
  })
})

// -----------------------------------------------------------------------------
// Test 11 — Technical courseType → guided_exercise or simulation
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Course-type awareness', () => {
  test('technical courseType → includes guided_exercise or simulation', () => {
    const plan = planInteractions(
      makeStructure({ courseType: 'technical' })
    )
    const present = plan.some(
      (ix) =>
        ix.type === 'guided_exercise' || ix.type === 'simulation'
    )
    expect(present).toBe(true)
  })

  test('business courseType → includes case_study or scenario_decision', () => {
    const plan = planInteractions(
      makeStructure({ courseType: 'business' })
    )
    const present = plan.some(
      (ix) =>
        ix.type === 'case_study' || ix.type === 'scenario_decision'
    )
    expect(present).toBe(true)
  })

  test('humanities courseType → includes reflection_prompt or short_answer', () => {
    const plan = planInteractions(
      makeStructure({ courseType: 'humanities' })
    )
    const present = plan.some(
      (ix) =>
        ix.type === 'reflection_prompt' || ix.type === 'short_answer'
    )
    expect(present).toBe(true)
  })
})

// -----------------------------------------------------------------------------
// Test 13 — hasCapstone=false → 0 capstone interactions
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Capstone absence', () => {
  test('hasCapstone=false → 0 capstone interactions', () => {
    const plan = planInteractions(
      makeStructure({ hasCapstone: false })
    )
    const capstones = plan.filter((ix) => ix.type === 'capstone')
    expect(capstones.length).toBe(0)
  })
})

// -----------------------------------------------------------------------------
// Test — Per-lesson count 2-6 (rule 7)
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Per-lesson count', () => {
  test('beginner+STANDARD → at most 6 per lesson', () => {
    const input = makeStructure({
      level: 'beginner',
      interactivityLevel: 'STANDARD',
    })
    const plan = planInteractions(input)
    // Group by lessonId, count, ensure ≤ 6 per lesson (excluding diagnostic)
    const byLesson = new Map<string, number>()
    for (const ix of plan) {
      if (ix.interactionId.endsWith('-diagnostic')) continue
      if (ix.interactionId.endsWith('-capstone')) continue
      if (ix.interactionId.endsWith('-final')) continue
      byLesson.set(ix.lessonId, (byLesson.get(ix.lessonId) || 0) + 1)
    }
    for (const [, count] of byLesson) {
      expect(count).toBeLessThanOrEqual(6)
      expect(count).toBeGreaterThanOrEqual(2)
    }
  })

  test('expert+EXPERT → at most 6 per lesson (cap)', () => {
    const input = makeStructure({
      level: 'expert',
      interactivityLevel: 'EXPERT',
    })
    const plan = planInteractions(input)
    const byLesson = new Map<string, number>()
    for (const ix of plan) {
      if (ix.interactionId.endsWith('-diagnostic')) continue
      if (ix.interactionId.endsWith('-capstone')) continue
      if (ix.interactionId.endsWith('-final')) continue
      byLesson.set(ix.lessonId, (byLesson.get(ix.lessonId) || 0) + 1)
    }
    for (const [, count] of byLesson) {
      expect(count).toBeLessThanOrEqual(6)
    }
  })

  test('total per lesson never exceeds 10 (rule 7 ceiling)', () => {
    // Even with high lessonsPerModule and EXPERT, no lesson > 10
    const input = makeStructure({
      level: 'expert',
      interactivityLevel: 'EXPERT',
      lessonsPerModule: 6,
      moduleCount: 4,
    })
    const plan = planInteractions(input)
    const byLesson = new Map<string, number>()
    for (const ix of plan) {
      byLesson.set(ix.lessonId, (byLesson.get(ix.lessonId) || 0) + 1)
    }
    for (const [, count] of byLesson) {
      expect(count).toBeLessThanOrEqual(10)
    }
  })
})

// -----------------------------------------------------------------------------
// Test — Scoring only for assessable types
// ----------------------------------------------------------------------------

describe('InteractionPlanner — Scoring policy (no greenwashing)', () => {
  test('non-assessable types have no scoring', () => {
    const plan = planInteractions(
      makeStructure({
        courseType: 'humanities',
        interactivityLevel: 'HIGH',
        hasCapstone: true,
        hasFinalAssessment: true,
        hasDiagnostic: true,
      })
    )
    // Every interaction.type's assessable flag matches presence of scoring
    for (const ix of plan) {
      const def = getInteractionTypeDef(ix.type)
      if (def.assessable) {
        expect(ix.scoring).toBeDefined()
        expect(typeof ix.scoring?.maxPoints).toBe('number')
      } else {
        expect(ix.scoring).toBeUndefined()
      }
    }
  })
})

// -----------------------------------------------------------------------------
// Test 14 — No Math.random / no LLM imports
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy + Planner — Purity (no greenwashing)', () => {
  // Strip comments before checking for forbidden patterns. This lets the
  // source file legitimately mention "No Math.random" in its docstring
  // while still detecting actual forbidden code.
  function stripComments(src: string): string {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
      .replace(/^\s*\/\/.*$/gm, '') // line comments
  }

  test('InteractionTaxonomy.ts has no Math.random / Date.now / z-ai-web-dev-sdk / @/lib/ai calls', () => {
    const src = stripComments(fs.readFileSync(TAXONOMY_PATH, 'utf8'))
    expect(src).not.toMatch(/\bMath\.random\s*\(/)
    expect(src).not.toMatch(/\bDate\.now\s*\(/)
    expect(src).not.toMatch(/\bnew\s+Date\s*\(/)
    expect(src).not.toMatch(/from\s+['"][^'"]*z-ai-web-dev-sdk/)
    expect(src).not.toMatch(/from\s+['"]@\/lib\/ai/)
    expect(src).not.toMatch(/from\s+['"][^'"]*AIFactory/)
  })

  test('InteractionPlanner.ts has no Math.random / Date.now / z-ai-web-dev-sdk / @/lib/ai calls', () => {
    const src = stripComments(fs.readFileSync(PLANNER_PATH, 'utf8'))
    expect(src).not.toMatch(/\bMath\.random\s*\(/)
    expect(src).not.toMatch(/\bDate\.now\s*\(/)
    expect(src).not.toMatch(/\bnew\s+Date\s*\(/)
    expect(src).not.toMatch(/from\s+['"][^'"]*z-ai-web-dev-sdk/)
    expect(src).not.toMatch(/from\s+['"]@\/lib\/ai/)
    expect(src).not.toMatch(/from\s+['"][^'"]*AIFactory/)
  })

  test('runtime: planInteractions does not call Math.random', () => {
    const original = Math.random
    let called = false
    Math.random = () => {
      called = true
      return 0.5
    }
    try {
      planInteractions(makeStructure({ hasCapstone: true, hasFinalAssessment: true }))
    } finally {
      Math.random = original
    }
    expect(called).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Test 15 — ContentGenerator.ts hash unchanged
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy + Planner — Protected file integrity', () => {
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
  test('ContentGenerator.ts hash is ff3f8af6d731701631da5b4ab6691279', () => {
    const buf = fs.readFileSync(CG_PATH)
    const hash = createHash('md5').update(buf).digest('hex')
    expect(hash).toBe('ff3f8af6d731701631da5b4ab6691279')
  })
})

// -----------------------------------------------------------------------------
// Extra — Type def access helper
// ----------------------------------------------------------------------------

describe('InteractionTaxonomy — Access helpers', () => {
  test('getInteractionTypeDef returns full definition for each type', () => {
    for (const id of INTERACTION_TYPE_IDS) {
      const def = getInteractionTypeDef(id)
      expect(def.id).toBe(id)
      expect(def.label).toBeDefined()
    }
  })

  test('getInteractionTypeDef returns the same object reference for repeat calls', () => {
    const a = getInteractionTypeDef('multiple_choice')
    const b = getInteractionTypeDef('multiple_choice')
    expect(a).toBe(b)
  })

  test('requiresRubric true only for rubric_assignment, practical_challenge, capstone', () => {
    const rubricTypes = INTERACTION_TAXONOMY.filter((t) => t.requiresRubric)
    const ids = rubricTypes.map((t) => t.id).sort()
    expect(ids).toEqual(['capstone', 'practical_challenge', 'rubric_assignment'])
  })

  test('requiresOptions true for choice-based types', () => {
    const def: InteractionTypeDefinition = getInteractionTypeDef('multiple_choice')
    expect(def.requiresOptions).toBe(true)
    const def2 = getInteractionTypeDef('reflection_prompt')
    expect(def2.requiresOptions).toBe(false)
  })
})
