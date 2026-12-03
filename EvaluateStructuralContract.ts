// =============================================================================
// AICF V3 — FASE 30.4 EVALUATE Structural Contract
// =============================================================================
// Deterministic validator that checks whether a SHORT_ANSWER task genuinely
// requires evaluation (not just recognition). This is NOT a Bloom classifier;
// it is a structural contract validator that detects anti-patterns.
//
// The validator checks for:
// 1. Stimulus presence (scenario, context, data)
// 2. Explicit criteria (what to evaluate against)
// 3. Alternatives (multiple plausible options)
// 4. Trade-off (tension between criteria)
// 5. Justification requirement (why, not just what)
//
// Anti-patterns detected:
// - "Which is best?" without context → recognition
// - "What is X?" → recall
// - Decorative stimulus (can be answered without it) → not load-bearing
// - No criteria → vague judgment
// - No alternatives → no real evaluation
// =============================================================================

export interface EvaluateValidationResult {
  valid: boolean
  errors: string[]
  checks: {
    hasStimulus: boolean
    hasCriteria: boolean
    hasAlternatives: boolean
    hasTradeoff: boolean
    requiresJustification: boolean
    stimulusLoadBearing: boolean
  }
}

// Patterns that indicate recognition/recall disguised as evaluation
const RECOGNITION_PATTERNS = [
  /\bwhich\s+(is|are)\s+(best|correct|most)\b/i,
  /\bwhich\s+\w+\s+(is|are)\s+(generally\s+)?(considered|the)\s+(best|correct|most)\b/i,
  /\bwhat\s+is\s+the\s+(best|correct|most)\b/i,
  /\bdefine\s+\w+/i,
  /\blist\s+\w+/i,
  /\bname\s+\w+/i,
  /\bidentify\s+the\s+\w+\s+that\b/i,
]

// Patterns that indicate genuine evaluation stimulus
const STIMULUS_PATTERNS = [
  /\bgiven\s+(a|an|the|scenario|context|situation|case|the\s+following)\b/i,
  /\byou\s+are\s+(a|an|the|working|tasked)\b/i,
  /\ba\s+(team|company|developer|organization|system|startup|project)\s+(has|needs|must|faces|is|with|considering)\b/i,
  /\bconsider\s+(the\s+following|this\s+scenario|a)\b/i,
  /\bsuppose\s+(you|that|the)\b/i,
  /\bimagine\s+(you|that|a)\b/i,
  /\bscenario[:\s]/i,
  // FIX es-PE (E2E 2026-12-02, mandato 08 §7 — defecto real): el contrato
  // EVALUATE solo reconocía marcadores en inglés, de modo que TODA tarea
  // de evaluación en español (locale insignia del producto) fallaba con
  // "No stimulus/criteria/alternatives detected" pese a tenerlos. Se
  // añaden los equivalentes españoles sin tocar los existentes.
  /\b(dado|dada|dados|dadas)\s+(el|la|los|las|este|esta|un|una)?\s*(siguiente\s+)?(escenario|contexto|situaci[oó]n|caso)/i,
  /\bsup[oó]n\s+(que|t[uú])\b/i,
  /\bimagina\s+(que|t[uú]|una|un)\b/i,
  /\b(un|una)\s+(empresa|fintech|equipo|startup|compa[nñ][ií]a|billetera|banco|cooperativa|entidad)\s+(presenta|tiene|debe|necesita|enfrenta|est[aá]|recibe|implementa|solicita|propone|reporta)\b/i,
  /\bescenario[:\s]/i,
]

// Patterns that indicate criteria
const CRITERIA_PATTERNS = [
  /\bcriteria?\s*(are|is|:|include|of)\b/i,
  /\busing\s+(criteria?|principles?|standards?|guidelines?)\b/i,
  /\bbased\s+on\s+(criteria?|principles?|standards?|requirements?)\b/i,
  /\baccording\s+to\s+(criteria?|principles?|standards?)\b/i,
  /\bevaluate\s+against\b/i,
  /\bconsider\s+(cost|performance|security|reliability|scalability|maintainability|usability|efficiency|productivity|complexity)\b/i,
  // FIX es-PE: equivalentes españoles (criterios/principios/estándares)
  /\bcriterios?\s*(son|es|:|incluyen|de)\b/i,
  /\bcon\s+(los\s+)?(criterios?|principios?|est[aá]ndares?|pautas?|pruebas?)\b/i,
  /\b(seg[uú]n|aplicando|usando)\s+(los\s+)?(criterios?|principios?|est[aá]ndares?|pruebas?)\b/i,
  /\bconsidera\s+(el\s+)?(costo|rendimiento|seguridad|fiabilidad|escalabilidad|mantenibilidad|usabilidad|eficiencia|complejidad)\b/i,
]

// Patterns that indicate alternatives
const ALTERNATIVE_PATTERNS = [
  /\bcompare\s+.*\s+(and|vs|versus|with)\b/i,
  /\bbetween\s+\w+\s+and\b/i,
  /\balternative\s+(options?|approaches?|solutions?|strategies?)\b/i,
  /\boption\s+[A-D]\b/i,
  /\bapproach\s+\d\b/i,
  /\bboth\s+options\b/i,
  /\beach\s+(option|approach|strategy)\b/i,
  /\bversus\b/i,
  /\bmonolithic\s+.*\s+microservices?\b/i,
  // FIX es-PE: equivalentes españoles (comparar/entre/alternativas/opción A)
  /\bcompara\b.*\b(y|con|contra|frente\s+a)\b/i,
  /\bentre\s+\w+\s+y\b/i,
  /\balternativas?\b/i,
  /\bopci[oó]n\s+[A-D]\b/i,
  /\b(cada|ambas?|dos)\s+(opci[oó]n|enfoque|estrategia|alternativa)s?\b/i,
]

// Patterns that indicate trade-off
const TRADEOFF_PATTERNS = [
  /\btrade-?offs?\b/i,
  /\bversus\b/i,
  /\bat\s+the\s+(expense|cost)\s+of\b/i,
  /\bwhile\s+\w+\s+(but|however|trade)\b/i,
  /\bsacrifice\s+\w+\s+for\b/i,
  /\bbalance\s+between\b/i,
  /\btension\s+between\b/i,
  /\bcost.*benefit\b/i,
  /\bpros?\s+and\s+cons?\b/i,
  /\bbetween\s+\w+\s+and\s+\w+/i,
  // FIX es-PE: equivalentes españoles (frente a/a costa de/equilibrio)
  /\btrade-?off\b/i,
  /\bfrente\s+a\b/i,
  /\ba\s+costa\s+de\b/i,
  /\bsacrifica\w*\s+\w+\s+por\b/i,
  /\bequilibrio\s+entre\b/i,
  /\btensi[oó]n\s+entre\b/i,
  /\bcosto.*beneficio\b/i,
  /\bventajas?\s+y\s+(desventajas?|contras?)\b/i,
]

// Patterns that indicate justification requirement
const JUSTIFICATION_PATTERNS = [
  /\bwhy\b/i,
  /\bjustify\b/i,
  /\bexplain\s+(why|your|the)\b/i,
  /\breasoning\b/i,
  /\brationale\b/i,
  /\bdefense\b/i,
  /\bsupport\s+your\b/i,
  // FIX es-PE: equivalentes españoles (por qué/justifica/explica tu)
  /\bpor\s+qu[eé]\b/i,
  /\bjustifica\b/i,
  /\bexplica\s+(por\s+qu[eé]|tu|el|la|las?|los?)\b/i,
  /\brazonamiento\b/i,
  /\bfundamenta\b/i,
  /\bsustenta\s+(tu|el|la)?\b/i,
]

/**
 * Validate whether a task prompt genuinely requires EVALUATE-level cognition.
 * This is a heuristic validator — it detects obvious anti-patterns but cannot
 * perfectly classify cognitive level. It is intentionally conservative:
 * false negatives (rejecting genuine evaluation) are acceptable to prevent
 * false positives (accepting recognition as evaluation).
 */
export function validateEvaluateStructuralContract(
  taskPrompt: string,
  atomicCriteria: Array<{ description: string; evidenceIndicators: string[] }>,
): EvaluateValidationResult {
  const errors: string[] = []
  const prompt = taskPrompt || ''
  const promptLower = prompt.toLowerCase()

  const checks = {
    hasStimulus: false,
    hasCriteria: false,
    hasAlternatives: false,
    hasTradeoff: false,
    requiresJustification: false,
    stimulusLoadBearing: false,
  }

  // 1. Check for recognition anti-patterns FIRST
  // If the prompt matches a recognition pattern, it fails immediately
  for (const pattern of RECOGNITION_PATTERNS) {
    if (pattern.test(prompt)) {
      errors.push(`Recognition anti-pattern detected: prompt matches "${pattern.source}" — this is recall, not evaluation`)
    }
  }

  // 2. Check for stimulus
  checks.hasStimulus = STIMULUS_PATTERNS.some(p => p.test(prompt))
  if (!checks.hasStimulus) {
    errors.push('No stimulus/scenario detected — evaluation requires a context to evaluate against')
  }

  // 3. Check for criteria
  checks.hasCriteria = CRITERIA_PATTERNS.some(p => p.test(prompt))
  // Also check if criteria appear in atomicCriteria descriptions
  if (!checks.hasCriteria && atomicCriteria.length > 0) {
    checks.hasCriteria = atomicCriteria.some(c =>
      CRITERIA_PATTERNS.some(p => p.test(c.description))
    )
  }
  if (!checks.hasCriteria) {
    errors.push('No explicit criteria detected — evaluation requires criteria to judge against')
  }

  // 4. Check for alternatives
  checks.hasAlternatives = ALTERNATIVE_PATTERNS.some(p => p.test(prompt))
  if (!checks.hasAlternatives) {
    errors.push('No alternatives detected — evaluation requires comparing multiple plausible options')
  }

  // 5. Check for trade-off
  checks.hasTradeoff = TRADEOFF_PATTERNS.some(p => p.test(prompt))
  if (!checks.hasTradeoff) {
    errors.push('No trade-off detected — evaluation requires tension between criteria')
  }

  // 6. Check for justification requirement
  checks.requiresJustification = JUSTIFICATION_PATTERNS.some(p => p.test(prompt))
  if (!checks.requiresJustification) {
    errors.push('No justification requirement detected — evaluation requires explaining WHY')
  }

  // 7. Check stimulus load-bearing (heuristic)
  // If the prompt is very short (< 100 chars) and has no scenario, stimulus is likely decorative
  checks.stimulusLoadBearing = checks.hasStimulus && prompt.length > 80
  if (checks.hasStimulus && !checks.stimulusLoadBearing) {
    errors.push('Stimulus may be decorative (prompt too short) — removing the stimulus should change the answer')
  }

  // Valid only if ALL checks pass AND no recognition anti-patterns
  const valid = errors.length === 0

  return { valid, errors, checks }
}
