// =============================================================================
// AICF V3 — FASE 25B-2 — HTML5 Learner Package Builder
// =============================================================================
// Builds a self-contained HTML5 learner package from a course on disk.
// The package is a single directory with a manifest + HTML + JSON + assets.
// It is FILE-OPENABLE (no server required) and looks like a modern
// educational app (sidebar nav + main pane + progress bar), not converted
// markdown.
//
// CRITICAL RULES (NO GREENWASHING):
//   1. ADDITIVE ONLY — does NOT modify any existing source file.
//   2. No ContentGenerator.ts touch.
//   3. No Z.ai / LLM calls.
//   4. No external HTTP — all asset references are RELATIVE paths.
//   5. HTML must be valid: DOCTYPE, lang attribute, viewport meta.
//   6. Asset references must resolve (broken links = FAIL).
//   7. inputUnchanged: builder hashes source BEFORE and AFTER build; the
//      two must match (builder does not touch source).
//   8. Localization: locale.json includes country, locale, currency code,
//      currency symbol. Honest USD fallback for unknown country.
//   9. Accessibility metadata: lang, viewport, alt-text-present,
//      keyboard-nav-present.
//  10. Honest abstention: when no interactions/objectives are present,
//      interactions/interactions.json contains {"interactions": []}.
// =============================================================================

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'

import {
  getCourseDir,
  loadCourseManifest,
  listCourseFiles,
  readCourseFile,
  type CourseManifest,
} from '../FilesystemCourseStore'
import { getCountryByCode, type CountryEntry } from '../../locale/CountryCatalog'
import {
  validateDeliveryPackage,
  type DeliveryValidationResult,
} from './DeliveryPackageValidator'
import {
  buildCourseInfo,
  COURSE_INFO_FILENAME,
} from './CourseInfoBuilder'

// -----------------------------------------------------------------------------
// Public types
// ----------------------------------------------------------------------------

export interface DeliveryManifest {
  schemaVersion: string
  courseId: string
  courseTitle: string
  files: string[]
  generatedAt: string
  sourceHashBefore: string
  sourceHashAfter: string
  inputUnchanged: boolean
  builderVersion: string
}

export interface HTML5LearnerPackage {
  packagePath: string // absolute path to delivery/ folder
  manifest: DeliveryManifest
  files: string[]
  validation: DeliveryValidationResult
  generatedAt: string
  inputUnchanged: boolean
}

// -----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

const SCHEMA_VERSION = '1.0.0'
const BUILDER_VERSION = 'FASE-25B-2'
const DELIVERY_DIRNAME = 'delivery'
const FIXED_GENERATED_AT = '2026-09-30T00:00:00.000Z' // determinism

// Asset file extensions to copy into delivery/assets/.
// Includes images, SVGs, tabular assets, and source-side diagram formats
// (Mermaid, BPMN, drawio, PlantUML). Data JSON and report files are NOT
// copied — they are either consumed by the builder (course.json, quiz.json,
// short-answer-tasks.json, alignment-map.json) or are course meta-files
// not intended for the learner.
const ASSET_EXTENSIONS = new Set([
  // Images
  '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
  // Tabular / data assets
  '.csv',
  // Source-side diagram formats (kept for learner reference)
  '.mermaid', '.bpmn', '.drawio', '.plantuml',
])

// Lesson markdown file naming convention
const LESSON_FILE_RE = /^lesson-(\d+)\.md$/

// Country-name → ISO alpha-2 lowercase code (for the course.json
// metadata.country which holds a full country name like "United States").
// Honest USD fallback for unknown country.
const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  // Original 9 catalog countries
  peru: 'pe', 'méxico': 'mx', mexico: 'mx', argentina: 'ar', chile: 'cl',
  colombia: 'co', brasil: 'br', brazil: 'br', 'españa': 'es', espana: 'es',
  spain: 'es', 'estados unidos': 'us', 'united states': 'us',
  'estados unidos de america': 'us', 'united states of america': 'us',
  global: 'global',
  // Extended catalog countries
  canada: 'ca', 'canadá': 'ca',
  'united kingdom': 'gb', 'reino unido': 'gb',
  germany: 'de', deutschland: 'de', alemania: 'de',
  france: 'fr', francia: 'fr',
  italy: 'it', italia: 'it',
  portugal: 'pt',
  netherlands: 'nl', 'países bajos': 'nl', nederland: 'nl',
  belgium: 'be', 'bélgica': 'be', 'belgië': 'be',
  switzerland: 'ch', schweiz: 'ch', suiza: 'ch',
  ireland: 'ie', irlanda: 'ie',
  sweden: 'se', sverige: 'se', suecia: 'se',
  poland: 'pl', polska: 'pl', polonia: 'pl',
  austria: 'at', 'österreich': 'at',
  denmark: 'dk', danmark: 'dk', dinamarca: 'dk',
  norway: 'no', norge: 'no', noruega: 'no',
  finland: 'fi', suomi: 'fi', finlandia: 'fi',
  'czech republic': 'cz', 'česko': 'cz', 'república checa': 'cz',
  greece: 'gr', 'ελλάδα': 'gr', grecia: 'gr',
  japan: 'jp', '日本': 'jp', 'japón': 'jp',
  'south korea': 'kr', 'corea del sur': 'kr', '대한민국': 'kr',
  india: 'in', 'भारत': 'in',
  china: 'cn', '中国': 'cn',
  singapore: 'sg',
  indonesia: 'id',
  thailand: 'th', 'ประเทศไทย': 'th', tailandia: 'th',
  vietnam: 'vn', 'việt nam': 'vn',
  philippines: 'ph', pilipinas: 'ph', filipinas: 'ph',
  malaysia: 'my',
  'hong kong': 'hk', '香港': 'hk',
  taiwan: 'tw', '臺灣': 'tw',
  australia: 'au',
  'new zealand': 'nz',
  'south africa': 'za', 'áfrica del sur': 'za',
  nigeria: 'ng',
  egypt: 'eg', 'مصر': 'eg', egipto: 'eg',
  kenya: 'ke',
  morocco: 'ma', maroc: 'ma', marruecos: 'ma',
  ghana: 'gh',
  'united arab emirates': 'ae', uae: 'ae', 'emiratos árabes unidos': 'ae',
  'saudi arabia': 'sa', 'arabia saudita': 'sa', 'السعودية': 'sa',
  israel: 'il', 'ישראל': 'il',
  venezuela: 've',
  paraguay: 'py',
  uruguay: 'uy',
  'costa rica': 'cr',
}

// -----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

// F4B T3: shared WCAG AA course styles — single source of truth for the
// visual language of the generated learner artifacts. Consumed by this
// builder (index.html + lesson-N.html) AND by the InteractivePresentation-
// Engine (slides) — "el paquete learner y los slides usan los mismos
// estilos". Contrast ratios verified with the WCAG 2.1 relative-luminance
// formula (probe + PROOF.sha256 in the delivery ZIP):
//   fg     #1a202c on bg    #ffffff ... 14.98:1  (AA normal text ≥ 4.5:1)
//   muted  #4a5568 on bg    #ffffff ...  7.56:1  (AA normal text)
//   accent #2c7a7b on bg    #ffffff ...  5.02:1  (AA normal text / focus ≥ 3:1)
//   accentFg #ffffff on accent #2c7a7b ... 5.02:1  (AA normal text, buttons)
//   preFg  #f7fafc on preBg #1a202c ... 14.50:1  (AA normal text, code blocks)

export interface CourseStyleTokens {
  colors: {
    bg: string
    bgAlt: string
    fg: string
    muted: string
    border: string
    accent: string
    accentFg: string
    codeBg: string
    preBg: string
    preFg: string
    focusRing: string
  }
  typography: {
    bodyFont: string
    monoFont: string
    baseSize: string
    lineHeight: number
  }
  spacing: {
    pagePadding: string
    sectionGap: string
  }
  focus: {
    outlineWidth: string
    outlineOffset: string
  }
}

/** The shared, WCAG AA-verified design tokens for every learner artifact. */
export const COURSE_STYLES: CourseStyleTokens = {
  colors: {
    bg: '#ffffff',
    bgAlt: '#f7fafc',
    fg: '#1a202c',
    muted: '#4a5568',
    border: '#e2e8f0',
    accent: '#2c7a7b',
    accentFg: '#ffffff',
    codeBg: '#edf2f7',
    preBg: '#1a202c',
    preFg: '#f7fafc',
    focusRing: '#2c7a7b',
  },
  typography: {
    bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    monoFont: 'ui-monospace, "SF Mono", "Courier New", monospace',
    baseSize: '1rem',
    lineHeight: 1.6,
  },
  spacing: {
    pagePadding: '1.5rem',
    sectionGap: '1rem',
  },
  focus: {
    outlineWidth: '3px',
    outlineOffset: '2px',
  },
}

/**
 * F4B T3 — the shared WCAG AA CSS base. Emitted verbatim into every learner
 * artifact (lesson-N.html, index.html) and into the interactive presentation
 * (slides). Provides:
 *   - the design tokens as CSS custom properties (--aicf-*),
 *   - a visible keyboard focus indicator (:focus-visible) on every
 *     interactive element,
 *   - a prefers-reduced-motion guard covering every animation/transition,
 *   - responsive images and the .sr-only helper.
 */
export function buildWcagAaCss(): string {
  const c = COURSE_STYLES.colors
  const f = COURSE_STYLES.focus
  return [
    '    /* F4B T3 — shared WCAG AA base (learner package + slides) */',
    '    :root {',
    `      --aicf-bg: ${c.bg};`,
    `      --aicf-bg-alt: ${c.bgAlt};`,
    `      --aicf-fg: ${c.fg};`,
    `      --aicf-muted: ${c.muted};`,
    `      --aicf-border: ${c.border};`,
    `      --aicf-accent: ${c.accent};`,
    `      --aicf-accent-fg: ${c.accentFg};`,
    `      --aicf-code-bg: ${c.codeBg};`,
    `      --aicf-pre-bg: ${c.preBg};`,
    `      --aicf-pre-fg: ${c.preFg};`,
    `      --aicf-focus-ring: ${c.focusRing};`,
    '    }',
    '    a:focus-visible, button:focus-visible, [tabindex]:focus-visible,',
    '    input:focus-visible, select:focus-visible, textarea:focus-visible, summary:focus-visible {',
    `      outline: ${f.outlineWidth} solid var(--aicf-focus-ring);`,
    `      outline-offset: ${f.outlineOffset};`,
    '    }',
    '    img { max-width: 100%; height: auto; }',
    '    .sr-only {',
    '      position: absolute; width: 1px; height: 1px;',
    '      padding: 0; margin: -1px; overflow: hidden;',
    '      clip: rect(0,0,0,0); white-space: nowrap; border: 0;',
    '    }',
    '    @media (prefers-reduced-motion: reduce) {',
    '      *, *::before, *::after {',
    '        animation-duration: 0.01ms !important;',
    '        animation-iteration-count: 1 !important;',
    '        transition-duration: 0.01ms !important;',
    '        scroll-behavior: auto !important;',
    '      }',
    '    }',
  ].join('\n')
}

export function buildHTML5LearnerPackage(
  courseId: string
): HTML5LearnerPackage {
  const courseDir = getCourseDir(courseId)

  // ----------------------------------------------------------------------
  // Phase 1: Hash source BEFORE build
  // ----------------------------------------------------------------------
  const sourceHashBefore = hashSourceState(courseDir)

  // ----------------------------------------------------------------------
  // Phase 2: Load source artifacts
  // ----------------------------------------------------------------------
  const manifest = loadCourseManifest(courseId)
  if (!manifest) {
    throw new Error(
      `HTML5LearnerPackageBuilder: course manifest not found for courseId=${courseId}`
    )
  }

  // Course canonical data (has metadata.title, metadata.country,
  // metadata.locale, content markdown)
  const courseJson = readJsonFromDisk<CourseCanonical>(
    path.join(courseDir, 'course.json')
  ) ?? {
    content: '',
    metadata: {
      title: manifest.title,
      locale: 'en',
      country: 'Global',
    },
  }

  // Lesson files (lesson-N.md)
  const lessonFiles = listLessonFiles(courseId)

  // Asset files
  const assetFiles = listAssetFiles(courseId)

  // Quiz + short-answer tasks
  const quizRaw = readCourseFile(courseId, 'quiz.json')
  const shortAnswerRaw = readCourseFile(courseId, 'short-answer-tasks.json')

  // Alignment map (optional)
  const alignmentRaw = readCourseFile(courseId, 'alignment-map.json')
  const alignment = alignmentRaw
    ? safeJsonParse<AlignmentSummary>(alignmentRaw)
    : null

  // ----------------------------------------------------------------------
  // Phase 3: Resolve country/locale/currency
  // ----------------------------------------------------------------------
  const countryName = String(courseJson.metadata?.country ?? 'Global')
  const countryCode = resolveCountryCode(countryName, courseJson.metadata?.locale)
  const countryEntry = getCountryByCode(countryCode) ?? null
  const localeData = buildLocaleData(countryName, countryCode, countryEntry, courseJson.metadata?.locale)

  // ----------------------------------------------------------------------
  // Phase 4: Prepare delivery directory
  // ----------------------------------------------------------------------
  const deliveryDir = path.join(courseDir, DELIVERY_DIRNAME)
  // Clean any prior delivery/ folder for a fresh build
  if (fs.existsSync(deliveryDir)) {
    fs.rmSync(deliveryDir, { recursive: true, force: true })
  }
  fs.mkdirSync(deliveryDir, { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'lessons'), { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'interactions'), { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'assessments'), { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'localization'), { recursive: true })
  fs.mkdirSync(path.join(deliveryDir, 'metadata'), { recursive: true })

  const producedFiles: string[] = []
  // F4B.8: real lesson titles (first H1 of each lesson markdown) for the
  // canonical course-info sheet. Extracted from source — never invented.
  const lessonTitles = new Map<number, string>()
  // F4B.9: converted lesson articles inlined into index.html so the SPA is
  // self-contained (file://-safe, sandbox-preview-safe, no fetch required).
  const lessonsInline: Record<string, string> = {}

  // ----------------------------------------------------------------------
  // Phase 5: Write course.json (canonical data, copied verbatim)
  // ----------------------------------------------------------------------
  const courseJsonOut = {
    content: String(courseJson.content ?? ''),
    metadata: {
      title: String(courseJson.metadata?.title ?? manifest.title),
      locale: String(courseJson.metadata?.locale ?? 'en'),
      country: String(courseJson.metadata?.country ?? 'Global'),
    },
    courseId,
    courseTitle: manifest.title,
    lessonCount: lessonFiles.length,
    assetCount: assetFiles.length,
    hasQuiz: quizRaw !== null,
    hasShortAnswer: shortAnswerRaw !== null,
    alignment: alignment
      ? {
          totalObjectives: alignment.totalObjectives ?? 0,
          direct: alignment.direct ?? 0,
          indirect: alignment.indirect ?? 0,
          uncovered: alignment.uncovered ?? 0,
          directPct: alignment.directPct ?? 0,
          assessmentCoveragePct: alignment.assessmentCoveragePct ?? 0,
        }
      : null,
  }
  const courseJsonPath = path.join(deliveryDir, 'course.json')
  fs.writeFileSync(courseJsonPath, JSON.stringify(courseJsonOut, null, 2))
  producedFiles.push('course.json')

  // ----------------------------------------------------------------------
  // Phase 6: Convert + write lesson HTML files
  // ----------------------------------------------------------------------
  for (const { index, sourceName } of lessonFiles) {
    const md = readCourseFile(courseId, sourceName) ?? ''
    const html = convertMarkdownToHtml(md, index)
    const outName = `lesson-${index}.html`
    fs.writeFileSync(path.join(deliveryDir, 'lessons', outName), html)
    producedFiles.push(`lessons/${outName}`)
    // F4B.8 — real lesson title (first H1 heading of the markdown source).
    const headingMatch = /^#\s+(.+)$/m.exec(md)
    if (headingMatch) lessonTitles.set(index, headingMatch[1].trim())
    // F4B.9 — capture the converted <article> for the inline lesson store.
    const articleMatch = /<article[\s\S]*?<\/article>/i.exec(html)
    if (articleMatch) lessonsInline[String(index)] = articleMatch[0]

    // L2: Scan for asset images (assets/hero-*.png, assets/diagram-*.svg) and
    // include them in the delivery package. This replaces the previous behavior
    // where imagePrompt text was copied as visible content (N2 defect).
    const assetsDir = path.join(courseDir, 'assets')
    if (fs.existsSync(assetsDir)) {
      const assetFiles = fs.readdirSync(assetsDir).filter(f => f.match(/\.(png|svg|jpg|webp)$/i))
      for (const assetFile of assetFiles) {
        const srcPath = path.join(assetsDir, assetFile)
        const dstPath = path.join(deliveryDir, 'assets', assetFile)
        fs.mkdirSync(path.dirname(dstPath), { recursive: true })
        fs.copyFileSync(srcPath, dstPath)
        producedFiles.push(`assets/${assetFile}`)
      }
    }
  }

  // ----------------------------------------------------------------------
  // Phase 7: Copy asset files
  // ----------------------------------------------------------------------
  for (const assetName of assetFiles) {
    const src = path.join(courseDir, assetName)
    const dst = path.join(deliveryDir, 'assets', assetName)
    fs.copyFileSync(src, dst)
    producedFiles.push(`assets/${assetName}`)
  }

  // ----------------------------------------------------------------------
  // Phase 8: Write interactions.json (honest abstention)
  // ----------------------------------------------------------------------
  // We do not generate interactions from source artifacts; we honestly
  // abstain when no objective-derived interactions are available. The
  // validator accepts an empty array as honest abstention.
  const interactionsOut = { interactions: [] }
  fs.writeFileSync(
    path.join(deliveryDir, 'interactions', 'interactions.json'),
    JSON.stringify(interactionsOut, null, 2)
  )
  producedFiles.push('interactions/interactions.json')

  // ----------------------------------------------------------------------
  // Phase 9: Copy assessment files
  // ----------------------------------------------------------------------
  if (quizRaw !== null) {
    fs.writeFileSync(
      path.join(deliveryDir, 'assessments', 'quiz.json'),
      quizRaw
    )
    producedFiles.push('assessments/quiz.json')
  } else {
    // Honest abstention: write empty array (course has no quiz).
    fs.writeFileSync(
      path.join(deliveryDir, 'assessments', 'quiz.json'),
      '[]'
    )
    producedFiles.push('assessments/quiz.json')
  }
  // FASE C (mandato 08 §5): el paquete delivery lleva una copia REDACTADA de
  // las tareas de respuesta corta — al navegador NUNCA viajan la respuesta de
  // referencia, los pesos, los indicadores de evidencia ni el umbral (clave de
  // calificación). El juez servidor lee la tarea completa desde
  // short-answer-tasks.json (fuente server-side, ver ruta judge).
  let shortAnswerTasksRedacted: Array<Record<string, unknown>> = []
  if (shortAnswerRaw !== null) {
    try {
      const parsedSa = JSON.parse(shortAnswerRaw) as { tasks?: Array<Record<string, unknown>> }
      shortAnswerTasksRedacted = (parsedSa.tasks ?? []).map(t => ({
        assessmentId: t.assessmentId,
        objectiveId: t.objectiveId,
        taskPrompt: t.taskPrompt,
        criteria: Array.isArray(t.atomicCriteria)
          ? (t.atomicCriteria as Array<{ description?: string }>).map(c => c.description ?? '')
          : [],
      }))
    } catch {
      shortAnswerTasksRedacted = []
    }
    fs.writeFileSync(
      path.join(deliveryDir, 'assessments', 'short-answer.json'),
      JSON.stringify({ tasks: shortAnswerTasksRedacted }, null, 2)
    )
    producedFiles.push('assessments/short-answer.json')
  } else {
    fs.writeFileSync(
      path.join(deliveryDir, 'assessments', 'short-answer.json'),
      '{"tasks":[]}'
    )
    producedFiles.push('assessments/short-answer.json')
  }

  // ----------------------------------------------------------------------
  // Phase 10: Write localization/locale.json
  // ----------------------------------------------------------------------
  const localeJsonPath = path.join(deliveryDir, 'localization', 'locale.json')
  fs.writeFileSync(localeJsonPath, JSON.stringify(localeData, null, 2))
  producedFiles.push('localization/locale.json')

  // ----------------------------------------------------------------------
  // Phase 11: Write metadata/{accessibility,version,commercial}.json
  // ----------------------------------------------------------------------
  const accessibilityData = {
    lang: localeData.locale,
    viewport: 'width=device-width, initial-scale=1',
    altTextPresent: assetFiles.some((a) => /\.(svg|png|jpe?g|gif|webp|bmp)/i.test(a)),
    keyboardNavPresent: true,
    reducedMotionRespected: true,
    stickyFooterPresent: true,
  }
  fs.writeFileSync(
    path.join(deliveryDir, 'metadata', 'accessibility.json'),
    JSON.stringify(accessibilityData, null, 2)
  )
  producedFiles.push('metadata/accessibility.json')

  const versionData = {
    schemaVersion: SCHEMA_VERSION,
    builderVersion: BUILDER_VERSION,
    generatedAt: FIXED_GENERATED_AT,
    courseId,
    courseManifestVersion: manifest.version,
    courseStatus: manifest.status,
    sourceArtifactCount: manifest.artifactCount ?? 0,
  }
  fs.writeFileSync(
    path.join(deliveryDir, 'metadata', 'version.json'),
    JSON.stringify(versionData, null, 2)
  )
  producedFiles.push('metadata/version.json')

  // LOTE F2 T2: pricing + salesMetadata in commercial.json. Read from the RAW
  // manifest.json on disk (the typed CourseManifest interface intentionally
  // does not declare commercial-only fields — same defensive-read pattern the
  // FROZEN CommercialReadinessScorer uses). Explicit null when unavailable —
  // never omitted, never invented. The values are byte-identical to the
  // manifest's (single source — CA-F2-9).
  const rawManifestJson = readCourseFile(courseId, 'manifest.json')
  const manifestExtras = rawManifestJson
    ? safeJsonParse<{ pricing?: unknown; salesMetadata?: unknown; audience?: unknown; level?: unknown; generationMode?: unknown }>(rawManifestJson)
    : null
  const pricingBlock =
    manifestExtras && typeof manifestExtras.pricing === 'object' && manifestExtras.pricing !== null
      ? manifestExtras.pricing
      : null
  const salesMetadataBlock =
    manifestExtras && typeof manifestExtras.salesMetadata === 'object' && manifestExtras.salesMetadata !== null
      ? manifestExtras.salesMetadata
      : null

  const commercialData = {
    courseId,
    courseTitle: manifest.title,
    country: localeData.country,
    countryCode: localeData.countryCode,
    currency: localeData.currency,
    premiumScore: manifest.premiumScore ?? null,
    premiumDecision: manifest.premiumDecision ?? null,
    qualityScore: manifest.qualityScore ?? null,
    reviewStatus: manifest.reviewStatus ?? null,
    fallbackPct: manifest.fallbackPct ?? null,
    // LOTE F2 T2 — { amount, currency, country } | null
    pricing: pricingBlock,
    // LOTE F2 T2 — { title, description, prerequisites, outcomes, certificateMetadata } | null
    salesMetadata: salesMetadataBlock,
  }
  fs.writeFileSync(
    path.join(deliveryDir, 'metadata', 'commercial.json'),
    JSON.stringify(commercialData, null, 2)
  )
  producedFiles.push('metadata/commercial.json')

  // ----------------------------------------------------------------------
  // Phase 11.2: Copy the interactive presentation when present (F4B.9)
  // ----------------------------------------------------------------------
  // The InteractivePresentationEngine produces a self-contained Reveal-style
  // slides artifact (interactive-presentation.html) at the course root. When
  // it exists, it becomes part of the learner package (slides experience),
  // linked from the index footer — reusing the EXISTING engine instead of
  // duplicating it. Copied BEFORE the ficha so the sheet can announce it.
  const presentationRaw = readCourseFile(courseId, 'interactive-presentation.html')
  const hasPresentation = typeof presentationRaw === 'string' && presentationRaw.length > 0
  if (hasPresentation) {
    fs.writeFileSync(path.join(deliveryDir, 'interactive-presentation.html'), presentationRaw as string)
    producedFiles.push('interactive-presentation.html')
  }

  // ----------------------------------------------------------------------
  // Phase 11.5: Write course-info.json (F4B.8 — ficha maestra canónica)
  // ----------------------------------------------------------------------
  // PUBLIC information sheet for the external platform (landing page data).
  // Every populated value is REAL (manifest, salesMetadata, pricing,
  // lesson files, quiz.json, assets). Unavailable values are explicit
  // null / [] — never invented. Internal QA scores are excluded.
  // ----------------------------------------------------------------------
  const copiedAssetPaths = producedFiles.filter((f) => f.startsWith('assets/'))
  const quizQuestionCount = (() => {
    if (quizRaw === null) return null
    const parsed = safeJsonParse<unknown>(quizRaw)
    return Array.isArray(parsed) ? parsed.length : null
  })()
  const shortAnswerTaskCount = (() => {
    if (shortAnswerRaw === null) return null
    const parsed = safeJsonParse<{ tasks?: unknown }>(shortAnswerRaw)
    return parsed && Array.isArray(parsed.tasks) ? parsed.tasks.length : null
  })()
  const courseInfo = buildCourseInfo({
    courseId,
    manifestTitle: manifest.title,
    manifestVersion: manifest.version,
    moduleCount:
      manifestExtras && typeof manifestExtras.moduleCount === 'number'
        ? manifestExtras.moduleCount
        : null,
    localeData,
    lessonFiles,
    lessonTitles,
    salesMetadata: salesMetadataBlock as {
      description?: unknown
      prerequisites?: unknown
      outcomes?: unknown
    } | null,
    pricing: pricingBlock as {
      amount?: unknown
      currency?: unknown
      country?: unknown
    } | null,
    quizQuestionCount,
    shortAnswerTaskCount,
    hasInteractiveQuizPlayer: true,
    hasInteractivePresentation: hasPresentation,
    packageAssetPaths: copiedAssetPaths,
    generatedAt: FIXED_GENERATED_AT,
    // LOTE 2 T4: cable del brief escalar — audience/level/generationMode se
    // leen del manifest real (los persiste el CourseWorker); el genero→modo
    // mapea manifest.generationMode → brief.mode. Si el manifest no los
    // lleva (fixtures), viajan null — CourseInfoBuilder los sanea (asStringOrNull)
    // y la ficha queda honesta (nunca inventada).
    brief: {
      audience: manifestExtras && typeof manifestExtras.audience === 'string' ? manifestExtras.audience : null,
      level: manifestExtras && typeof manifestExtras.level === 'string' ? manifestExtras.level : null,
      mode: manifestExtras && typeof manifestExtras.generationMode === 'string' ? manifestExtras.generationMode : null,
    },
  })
  fs.writeFileSync(
    path.join(deliveryDir, COURSE_INFO_FILENAME),
    JSON.stringify(courseInfo, null, 2)
  )
  producedFiles.push(COURSE_INFO_FILENAME)

  // ----------------------------------------------------------------------
  // Phase 12: Write index.html (SPA shell)
  // ----------------------------------------------------------------------
  const quizQuestionsSafe = (() => {
    if (quizRaw === null) return null
    const parsed = safeJsonParse<unknown>(quizRaw)
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : null
  })()
  const indexHtml = buildIndexHtml({
    courseId,
    courseTitle: manifest.title,
    locale: localeData.locale,
    country: localeData.country,
    currencySymbol: localeData.currency.symbol,
    currencyCode: localeData.currency.code,
    lessonCount: lessonFiles.length,
    hasQuiz: quizRaw !== null,
    hasShortAnswer: shortAnswerRaw !== null,
    lessonsInline,
    quizQuestions: quizQuestionsSafe,
    shortAnswerTasks: shortAnswerTasksRedacted,
    hasPresentation,
  })
  fs.writeFileSync(path.join(deliveryDir, 'index.html'), indexHtml)
  producedFiles.push('index.html')

  // ----------------------------------------------------------------------
  // Phase 13: Hash source AFTER build (must match BEFORE — inputUnchanged)
  // ----------------------------------------------------------------------
  const sourceHashAfter = hashSourceState(courseDir)
  const inputUnchanged = sourceHashBefore === sourceHashAfter

  // The manifest file itself is a produced file — track it before
  // building the manifest so its files[] is complete.
  producedFiles.push('manifest.json')

  // ----------------------------------------------------------------------
  // Phase 14: Build delivery manifest.json
  // ----------------------------------------------------------------------
  const deliveryManifest: DeliveryManifest = {
    schemaVersion: SCHEMA_VERSION,
    courseId,
    courseTitle: manifest.title,
    files: producedFiles.slice().sort(),
    generatedAt: FIXED_GENERATED_AT,
    sourceHashBefore,
    sourceHashAfter,
    inputUnchanged,
    builderVersion: BUILDER_VERSION,
  }
  fs.writeFileSync(
    path.join(deliveryDir, 'manifest.json'),
    JSON.stringify(deliveryManifest, null, 2)
  )

  // ----------------------------------------------------------------------
  // Phase 15: Validate the produced package
  // ----------------------------------------------------------------------
  const validation = validateDeliveryPackage(deliveryDir)

  return {
    packagePath: deliveryDir,
    manifest: deliveryManifest,
    files: producedFiles.slice().sort(),
    validation,
    generatedAt: FIXED_GENERATED_AT,
    inputUnchanged,
  }
}

// -----------------------------------------------------------------------------
// Internal helpers — source hashing
// ----------------------------------------------------------------------------

interface CourseCanonical {
  content?: string
  metadata?: {
    title?: string
    locale?: string
    country?: string
  }
}

interface AlignmentSummary {
  totalObjectives?: number
  direct?: number
  indirect?: number
  uncovered?: number
  directPct?: number
  assessmentCoveragePct?: number
}

/**
 * Hash the entire state of the course directory EXCLUDING the delivery/
 * subdirectory (which is what we are building). This way, before/after
 * builds produce the same hash as long as the builder does not modify
 * any source file.
 */
function hashSourceState(courseDir: string): string {
  const hash = crypto.createHash('sha256')
  const entries: Array<{ relPath: string; stat: fs.Stats }> = []
  function walk(dir: string, relBase: string) {
    let list: fs.Dirent[]
    try {
      list = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      // Skip the delivery/ folder (the build target) — it cannot be in
      // the "source state" we're protecting.
      if (relBase === '' && e.name === DELIVERY_DIRNAME) continue
      const rel = relBase ? path.join(relBase, e.name) : e.name
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        walk(full, rel)
      } else if (e.isFile()) {
        try {
          const stat = fs.statSync(full)
          entries.push({ relPath: rel, stat })
        } catch {
          // ignore
        }
      }
    }
  }
  walk(courseDir, '')
  // Deterministic order
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath))
  for (const e of entries) {
    hash.update(e.relPath)
    hash.update('\0')
    hash.update(e.stat.size.toString())
    hash.update('\0')
    hash.update(e.stat.mtimeMs.toString())
    hash.update('\0')
    // Hash content too — if file is binary, this still works since update
    // accepts Buffer.
    try {
      const content = fs.readFileSync(path.join(courseDir, e.relPath))
      hash.update(content)
    } catch {
      // skip
    }
    hash.update('\0')
  }
  return hash.digest('hex')
}

// -----------------------------------------------------------------------------
// Internal helpers — file listing
// ----------------------------------------------------------------------------

interface LessonFileRef {
  index: number
  sourceName: string
}

function listLessonFiles(courseId: string): LessonFileRef[] {
  const files = listCourseFiles(courseId)
  const out: LessonFileRef[] = []
  for (const f of files) {
    const m = f.match(LESSON_FILE_RE)
    if (m) {
      out.push({ index: parseInt(m[1], 10), sourceName: f })
    }
  }
  out.sort((a, b) => a.index - b.index)
  return out
}

function listAssetFiles(courseId: string): string[] {
  const files = listCourseFiles(courseId)
  const out: string[] = []
  for (const f of files) {
    const ext = path.extname(f).toLowerCase()
    if (ASSET_EXTENSIONS.has(ext)) {
      out.push(f)
    }
  }
  return out.sort()
}

// -----------------------------------------------------------------------------
// Internal helpers — country/locale resolution
// ----------------------------------------------------------------------------

function resolveCountryCode(
  countryName: string,
  localeHint?: string
): string {
  const lower = (countryName || '').toLowerCase().trim()
  if (COUNTRY_NAME_TO_CODE[lower]) {
    return COUNTRY_NAME_TO_CODE[lower]
  }
  // UNIFIED-INTEGRATION FIX-1 (propuesta 2026-12-02, auditoria forense): el
  // pipeline persiste el pais como ISO-2 minuscula en course.json/manifest
  // ('pe', 'mx', ...) — aceptarlo directamente evita degradar a Global/USD el
  // localization/locale.json del paquete delivery. Los nombres completos
  // ('Peru', 'United States') siguen resolviendo por el mapa anterior, y
  // 'global' (6 caracteres) no colisiona con el patron de 2 letras.
  if (/^[a-z]{2}$/.test(lower)) {
    return lower
  }
  // Try locale hint: e.g. "en-US" → "us", "es-PE" → "pe", "pt-BR" → "br"
  if (localeHint) {
    const parts = localeHint.split('-')
    if (parts.length >= 2) {
      const region = parts[parts.length - 1].toLowerCase()
      if (region.length === 2) return region
    }
  }
  // Fallback: USD (global) per directive "honest USD fallback for unknown country"
  return 'global'
}

interface LocaleData {
  country: string
  countryCode: string
  locale: string
  currency: { code: string; symbol: string; formatLocale: string }
}

function buildLocaleData(
  countryName: string,
  countryCode: string,
  countryEntry: CountryEntry | null,
  localeHint?: string
): LocaleData {
  if (countryEntry) {
    return {
      country: countryEntry.nameEn || countryName,
      countryCode: countryEntry.code,
      locale: localeHint || countryEntry.language,
      currency: {
        code: countryEntry.currency.code,
        symbol: countryEntry.currency.symbol,
        formatLocale: countryEntry.currency.formatLocale,
      },
    }
  }
  // Honest USD fallback for unknown country
  return {
    country: countryName,
    countryCode,
    locale: localeHint || 'en-US',
    currency: {
      code: 'USD',
      symbol: '$',
      formatLocale: 'en-US',
    },
  }
}

// -----------------------------------------------------------------------------
// Internal helpers — JSON parsing
// ----------------------------------------------------------------------------

function readJsonFromDisk<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T
  } catch {
    return null
  }
}

function safeJsonParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

// -----------------------------------------------------------------------------
// Internal helpers — Markdown → HTML converter
// ----------------------------------------------------------------------------

/**
 * Minimal markdown → HTML converter. Handles:
 *   - Headings (###### to #)
 *   - Paragraphs (blank-line separated)
 *   - Unordered lists (- or *)
 *   - Ordered lists (1. 2. ...)
 *   - Bold (**text**)
 *   - Italic (*text* or _text_)
 *   - Inline code (`code`)
 *   - Code blocks (```code```)
 *   - Line breaks within paragraphs
 *
 * This is NOT a full markdown engine; it covers the structural elements
 * present in course lesson-N.md files.
 */
function convertMarkdownToHtml(md: string, lessonIndex: number): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  // Inline formatting
  function inline(s: string): string {
    let r = s
    // Escape HTML special chars first
    r = r
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    // Code spans
    r = r.replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`)
    // F4A T2: images ![alt](src) → <img> — the alt attribute is ALWAYS emitted
    // (WCAG AA; an empty alt marks the image as decorative). F4B T2: lesson
    // documents live in delivery/lessons/ while assets live in delivery/assets/,
    // so a generator-emitted `assets/...` src is REBASED to `../assets/...` so
    // the reference resolves when the lesson file is opened directly (the
    // delivery index.html strips the leading ../ after injecting the article,
    // because the SPA's document base is the delivery root). Absolute URLs,
    // data URIs and already-parent-relative paths pass through verbatim.
    r = r.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m: string, alt: string, src: string) => {
      const a = alt.replace(/"/g, '&quot;')
      const rebased = src.startsWith('assets/') ? `../${src}` : src
      const sc = rebased.replace(/"/g, '&quot;')
      return `<img src="${sc}" alt="${a}" loading="lazy" />`
    })
    // Bold
    r = r.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    r = r.replace(/__([^_]+)__/g, '<strong>$1</strong>')
    // Italic (single * not followed by another *)
    r = r.replace(/\*([^*]+)\*/g, '<em>$1</em>')
    r = r.replace(/_([^_]+)_/g, '<em>$1</em>')
    return r
  }

  // Open wrapper
  out.push('<!DOCTYPE html>')
  out.push('<html lang="en">')
  out.push('<head>')
  out.push('<meta charset="utf-8">')
  out.push('<meta name="viewport" content="width=device-width, initial-scale=1">')
  out.push(`<title>Lesson ${lessonIndex}</title>`)
  out.push('<style>')
  // F4B T3: lesson styles derive from the SHARED COURSE_STYLES tokens (the
  // same object the delivery index.html and the interactive presentation
  // consume) + the shared WCAG AA base (:focus-visible, reduced-motion, img).
  const cs = COURSE_STYLES
  out.push(`body { font-family: ${cs.typography.bodyFont}; line-height: ${cs.typography.lineHeight}; color: ${cs.colors.fg}; background: ${cs.colors.bgAlt}; margin: 0; padding: ${cs.spacing.pagePadding}; font-size: ${cs.typography.baseSize}; }`)
  out.push('main { max-width: 48rem; margin: 0 auto; }')
  out.push(`h1 { font-size: 1.75rem; margin-top: 1.5rem; color: ${cs.colors.fg}; }`)
  out.push(`h2 { font-size: 1.5rem; margin-top: 1.25rem; color: ${cs.colors.fg}; }`)
  out.push(`h3 { font-size: 1.25rem; margin-top: ${cs.spacing.sectionGap}; color: ${cs.colors.fg}; }`)
  out.push('p { margin: 0.75rem 0; }')
  out.push(`code { background: ${cs.colors.codeBg}; padding: 0.125rem 0.25rem; border-radius: 0.25rem; font-family: ${cs.typography.monoFont}; }`)
  out.push(`pre { background: ${cs.colors.preBg}; color: ${cs.colors.preFg}; padding: 1rem; border-radius: 0.5rem; overflow-x: auto; }`)
  out.push('pre code { background: transparent; padding: 0; color: inherit; }')
  out.push('ul, ol { margin: 0.75rem 0; padding-left: 1.5rem; }')
  out.push('li { margin: 0.25rem 0; }')
  out.push('a { color: var(--aicf-accent); text-decoration: underline; }')
  out.push(buildWcagAaCss())
  out.push('</style>')
  out.push('</head>')
  out.push('<body>')
  out.push('<main role="main">')
  out.push(`<article aria-label="Lesson ${lessonIndex} content">`)

  while (i < lines.length) {
    const line = lines[i]

    // Code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3)
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++ // skip closing ```
      const langAttr = lang ? ` data-language="${lang}"` : ''
      out.push(
        `<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`
      )
      continue
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      out.push(`<h${level}>${inline(headingMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      out.push('<ul>')
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const item = lines[i].replace(/^\s*[-*]\s+/, '')
        out.push(`<li>${inline(item)}</li>`)
        i++
      }
      out.push('</ul>')
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      out.push('<ol>')
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const item = lines[i].replace(/^\s*\d+\.\s+/, '')
        out.push(`<li>${inline(item)}</li>`)
        i++
      }
      out.push('</ol>')
      continue
    }

    // Blank line → paragraph separator
    if (line.trim() === '') {
      i++
      continue
    }

    // Paragraph (consume until blank line or structural break)
    const paraLines: string[] = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('```')
    ) {
      paraLines.push(lines[i])
      i++
    }
    out.push(`<p>${inline(paraLines.join(' '))}</p>`)
  }

  out.push('</article>')
  out.push('</main>')
  out.push('</body>')
  out.push('</html>')

  return out.join('\n')
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// -----------------------------------------------------------------------------
// Internal helpers — index.html builder (SPA shell)
// ----------------------------------------------------------------------------

interface IndexHtmlInput {
  courseId: string
  courseTitle: string
  locale: string
  country: string
  currencySymbol: string
  currencyCode: string
  lessonCount: number
  hasQuiz: boolean
  hasShortAnswer: boolean
  /** F4B.9 — converted lesson articles by index (self-contained SPA, file://-safe). */
  lessonsInline: Record<string, string>
  /** F4B.9 — canonical quiz questions (parsed from quiz.json) or null. */
  quizQuestions: Array<Record<string, unknown>> | null
  /** FASE C — redacted short-answer tasks (prompt + criteria descriptions only). */
  shortAnswerTasks: Array<Record<string, unknown>>
  /** F4B.9 — interactive presentation copied into the package. */
  hasPresentation: boolean
}

function buildIndexHtml(input: IndexHtmlInput): string {
  // All asset references must be RELATIVE. No http://, no port.
  // No external CDN, no external fonts.
  const lang = input.locale.split('-')[0] || 'en'
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#1a202c">
  <title>${escapeHtml(input.courseTitle)} — Learner Package</title>
  <style>
    /* CSS-only — no external resources */
    *, *::before, *::after { box-sizing: border-box; }
    /* F4B T3: palette derived from the SHARED COURSE_STYLES tokens — the
       same object consumed by lesson-N.html and the interactive slides
       ("el paquete learner y los slides usan los mismos estilos"). */
    :root {
      --bg: ${COURSE_STYLES.colors.bg};
      --bg-alt: ${COURSE_STYLES.colors.bgAlt};
      --fg: ${COURSE_STYLES.colors.fg};
      --muted: ${COURSE_STYLES.colors.muted};
      --border: ${COURSE_STYLES.colors.border};
      --accent: ${COURSE_STYLES.colors.accent};
      --accent-fg: ${COURSE_STYLES.colors.accentFg};
      --shadow: 0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04);
    }
    html, body { margin: 0; padding: 0; height: 100%; }
    body {
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: var(--fg);
      background: var(--bg);
      line-height: 1.5;
      min-height: 100vh;
    }
    .app {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }
    .topbar {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.75rem 1rem;
      background: var(--bg);
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    .topbar h1 {
      font-size: 1rem;
      font-weight: 600;
      margin: 0;
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .topbar .meta {
      font-size: 0.75rem;
      color: var(--muted);
      white-space: nowrap;
    }
    .progress-wrap {
      flex: 0 0 8rem;
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .progress-bar {
      flex: 1;
      height: 0.5rem;
      background: var(--border);
      border-radius: 999px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      width: 0%;
      background: var(--accent);
      transition: width 0.25s ease-out;
    }
    .progress-label { font-size: 0.7rem; color: var(--muted); min-width: 2.5rem; text-align: right; }
    .layout {
      flex: 1;
      display: flex;
      flex-direction: row;
      min-height: 0;
    }
    .sidebar {
      flex: 0 0 16rem;
      border-right: 1px solid var(--border);
      background: var(--bg-alt);
      overflow-y: auto;
      max-height: calc(100vh - 3.5rem - 3rem);
      padding: 0.5rem 0;
    }
    .sidebar nav { padding: 0; }
    .sidebar .nav-section {
      font-size: 0.7rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      padding: 0.75rem 1rem 0.25rem;
    }
    .sidebar .nav-item {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.5rem 1rem;
      cursor: pointer;
      border-left: 3px solid transparent;
      transition: background 0.15s, border-color 0.15s;
      text-decoration: none;
      color: var(--fg);
      font-size: 0.875rem;
      width: 100%;
      text-align: left;
      background: transparent;
      border-top: none;
      border-right: none;
      border-bottom: none;
    }
    .sidebar .nav-item:hover { background: #edf2f7; }
    .sidebar .nav-item.active {
      border-left-color: var(--accent);
      background: #e6fffa;
      font-weight: 500;
    }
    .sidebar .nav-item .num {
      font-size: 0.7rem;
      color: var(--muted);
      flex: 0 0 1.5rem;
    }
    .sidebar .nav-item .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sidebar .nav-item .state {
      width: 0.5rem; height: 0.5rem; border-radius: 50%;
      background: var(--border);
    }
    .sidebar .nav-item .state.done { background: var(--accent); }
    .main {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      max-height: calc(100vh - 3.5rem - 3rem);
      padding: 1.5rem;
    }
    .main .lesson-shell {
      background: var(--bg);
      max-width: 48rem;
      margin: 0 auto;
      min-height: 30rem;
    }
    .main .lesson-shell .lesson-content {
      font-size: 0.95rem;
      line-height: 1.7;
    }
    .main .lesson-shell .lesson-content h1 { font-size: 1.5rem; }
    .main .lesson-shell .lesson-content h2 { font-size: 1.25rem; }
    .main .lesson-shell .lesson-content h3 { font-size: 1.1rem; }
    .main .lesson-shell .lesson-content pre {
      background: #1a202c; color: #f7fafc;
      padding: 1rem; border-radius: 0.5rem; overflow-x: auto;
    }
    .main .lesson-shell .lesson-content code {
      background: #edf2f7; padding: 0.125rem 0.25rem; border-radius: 0.25rem;
      font-family: ui-monospace, "SF Mono", monospace;
    }
    .main .lesson-shell .lesson-loading,
    .main .lesson-shell .lesson-empty {
      color: var(--muted); font-style: italic; padding: 2rem 0;
    }
    .footer {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.75rem 1rem;
      background: var(--bg);
      border-top: 1px solid var(--border);
      margin-top: auto;
    }
    .footer .nav-btn {
      padding: 0.5rem 1rem;
      background: var(--accent);
      color: var(--accent-fg);
      border: none;
      border-radius: 0.375rem;
      cursor: pointer;
      font-size: 0.875rem;
      transition: opacity 0.15s;
    }
    .footer .nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .footer .nav-btn.ghost { background: transparent; color: var(--fg); border: 1px solid var(--border); }
    .footer .spacer { flex: 1; }
    .footer .link-row {
      display: flex; gap: 0.75rem; font-size: 0.75rem;
      color: var(--muted);
    }
    .footer .link-row a { color: var(--accent); text-decoration: none; }
    .footer .link-row a:hover { text-decoration: underline; }
${buildWcagAaCss()}
    /* F4B.9 — interactive quiz player styles (same design tokens) */
    .quiz-intro { color: var(--muted); font-size: 0.875rem; margin: 0 0 1rem; }
    .quiz-q {
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      padding: 1rem;
      margin: 0 0 1rem;
      background: var(--bg);
    }
    .quiz-q legend { font-weight: 600; padding: 0 0.25rem; }
    .opt {
      display: flex; align-items: flex-start; gap: 0.5rem;
      padding: 0.5rem 0.625rem; margin: 0.375rem 0;
      border: 1px solid var(--border); border-radius: 0.375rem;
      cursor: pointer; background: var(--bg);
      transition: border-color 0.15s, background 0.15s;
    }
    .opt:hover { border-color: var(--accent); }
    .opt input { margin-top: 0.25rem; accent-color: var(--accent); }
    .opt.correct { border-color: var(--accent); background: #f0fff4; }
    .opt.incorrect { border-color: #e53e3e; background: #fff5f5; }
    .expl {
      margin: 0.5rem 0 0; padding: 0.5rem 0.75rem;
      border-left: 3px solid var(--accent); background: var(--bg-alt);
      font-size: 0.875rem; color: var(--muted); border-radius: 0 0.25rem 0.25rem 0;
    }
    .quiz-actions { display: flex; gap: 0.5rem; margin: 1rem 0; }
    .quiz-summary {
      padding: 0.75rem 1rem; border-radius: 0.375rem;
      background: var(--bg-alt); border: 1px solid var(--border);
      font-weight: 600; margin: 0 0 1rem;
    }
    .quiz-error {
      padding: 0.75rem 1rem; border-radius: 0.375rem;
      background: #fff5f5; border: 1px solid #e53e3e; color: #9b2c2c;
      margin: 0 0 1rem;
    }
    .slides-link { display: inline-flex; align-items: center; gap: 0.25rem; }
    @media (max-width: 640px) {
      .sidebar { display: none; }
      .layout { flex-direction: column; }
      .topbar .meta { display: none; }
      .progress-wrap { flex: 0 0 5rem; }
    }
  </style>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <h1>${escapeHtml(input.courseTitle)}</h1>
      <div class="meta" id="course-meta">${escapeHtml(input.country)} · ${escapeHtml(input.locale)} · ${escapeHtml(input.currencyCode)} ${escapeHtml(input.currencySymbol)}</div>
      <div class="progress-wrap" role="status" aria-live="polite">
        <div class="progress-bar" aria-label="Course progress">
          <div class="progress-fill" id="progress-fill"></div>
        </div>
        <span class="progress-label" id="progress-label">0%</span>
      </div>
    </header>
    <div class="layout">
      <aside class="sidebar" id="sidebar" aria-label="Lessons navigation">
        <nav role="navigation" aria-label="Module navigation" id="lesson-nav">
          <div class="nav-section">Lessons (${input.lessonCount})</div>
          <!-- Filled by inline script -->
        </nav>
      </aside>
      <main class="main" role="main" id="main">
        <div class="lesson-shell" id="lesson-shell">
          <div class="lesson-content" id="lesson-content" aria-live="polite">
            <p class="lesson-empty">Select a lesson from the sidebar to begin.</p>
          </div>
        </div>
        <section class="quiz-shell" id="quiz-view" role="region" aria-label="Course quiz" hidden>
          <h2>Knowledge check</h2>
          <p class="quiz-intro">Answer the questions and submit to see your result and feedback.</p>
          <div id="quiz-body"></div>
          <div class="quiz-actions">
            <button class="nav-btn" id="quiz-submit" type="button">Submit answers</button>
            <button class="nav-btn ghost" id="quiz-reset" type="button" hidden>Reset</button>
          </div>
          <div id="quiz-result" aria-live="polite"></div>
        </section>
        <section class="quiz-shell" id="sa-view" role="region" aria-label="Short answer tasks" hidden>
          <h2>Short answer</h2>
          <p class="quiz-intro">Escribe tu respuesta con tus palabras y envíala para recibir la evaluación del juez con criterios y retroalimentación.</p>
          <div id="sa-body"></div>
          <div id="sa-result" aria-live="polite"></div>
        </section>
      </main>
    </div>
    <footer class="footer" role="contentinfo">
      <button class="nav-btn ghost" id="prev-btn" aria-label="Previous lesson" disabled>← Prev</button>
      <button class="nav-btn" id="next-btn" aria-label="Next lesson" disabled>Next →</button>
      <div class="spacer"></div>
      <div class="link-row">
        <a href="assets/" aria-label="Open assets folder">Assets</a>
        <a href="assessments/quiz.json" aria-label="Open quiz data">Quiz data</a>
        <a href="assessments/short-answer.json" aria-label="Open short-answer tasks">Short-answer</a>
        <a href="localization/locale.json" aria-label="Open locale metadata">Locale</a>${input.hasPresentation ? '\n        <a href="interactive-presentation.html" class="slides-link" aria-label="Open the slide presentation mode">Slides</a>' : ''}
      </div>
    </footer>
  </div>

  <script>
    window.__AICF_LESSONS__ = ${JSON.stringify(input.lessonsInline).replace(/</g, '\\u003c')};
    window.__AICF_QUIZ__ = ${JSON.stringify(input.quizQuestions ?? []).replace(/</g, '\\u003c')};
    window.__AICF_SA__ = ${JSON.stringify(input.shortAnswerTasks ?? []).replace(/</g, '\\u003c')};
  </script>
  <script>
    (function () {
      'use strict';
      var STORAGE_KEY = 'learner-progress-' + ${JSON.stringify(input.courseId)};
      var lessonCount = ${input.lessonCount};
      var currentLesson = 0;
      var quizViewActive = false;
      var saViewActive = false;
      var saBuilt = false;
      var saPending = {};
      var saMsgSeq = 0;

      // Load progress
      function loadProgress() {
        try {
          var raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            var data = JSON.parse(raw);
            if (data && typeof data === 'object') return data;
          }
        } catch (e) { /* ignore */ }
        return { completed: {}, lastLesson: 0 };
      }
      function saveProgress(p) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
      }
      var progress = loadProgress();

      // Render nav
      var nav = document.getElementById('lesson-nav');
      function renderNav() {
        // Remove old nav-items (keep nav-section)
        var old = nav.querySelectorAll('.nav-item');
        for (var i = 0; i < old.length; i++) old[i].remove();
        for (var idx = 1; idx <= lessonCount; idx++) {
          var btn = document.createElement('button');
          btn.className = 'nav-item' + (idx === currentLesson ? ' active' : '');
          btn.setAttribute('data-lesson', String(idx));
          btn.setAttribute('aria-label', 'Open lesson ' + idx);
          btn.innerHTML =
            '<span class="num">' + idx + '</span>' +
            '<span class="title">Lesson ' + idx + '</span>' +
            '<span class="state' + (progress.completed[idx] ? ' done' : '') + '" aria-label="' + (progress.completed[idx] ? 'Completed' : 'Not completed') + '"></span>';
          btn.addEventListener('click', function (ev) {
            var n = parseInt(ev.currentTarget.getAttribute('data-lesson'), 10);
            loadLesson(n);
          });
          nav.appendChild(btn);
        }
        // F4B.9 — quiz nav item (interactive knowledge check)
        var quizBtn = document.createElement('button');
        quizBtn.className = 'nav-item' + (quizViewActive ? ' active' : '');
        quizBtn.setAttribute('data-lesson', 'quiz');
        quizBtn.setAttribute('aria-label', 'Open the course quiz');
        quizBtn.innerHTML =
          '<span class="num">Q</span>' +
          '<span class="title">Quiz</span>' +
          '<span class="state' + (progress.quizScore ? ' done' : '') + '" aria-label="' + (progress.quizScore ? 'Attempted' : 'Not attempted') + '"></span>';
        quizBtn.addEventListener('click', function () { showQuiz(); });
        nav.appendChild(quizBtn);
        // FASE C — nav de respuesta corta (solo si hay tareas)
        if (window.__AICF_SA__ && window.__AICF_SA__.length > 0) {
          var saBtn = document.createElement('button');
          saBtn.className = 'nav-item' + (saViewActive ? ' active' : '');
          saBtn.setAttribute('data-lesson', 'sa');
          saBtn.setAttribute('aria-label', 'Open the short answer tasks');
          saBtn.innerHTML =
            '<span class="num">S</span>' +
            '<span class="title">Short answer</span>' +
            '<span class="state' + (progress.saDone ? ' done' : '') + '" aria-label="' + (progress.saDone ? 'Attempted' : 'Not attempted') + '"></span>';
          saBtn.addEventListener('click', function () { showSa(); });
          nav.appendChild(saBtn);
        }
      }

      function loadLesson(n) {
        if (n < 1 || n > lessonCount) return;
        quizViewActive = false;
        saViewActive = false;
        document.getElementById('quiz-view').hidden = true;
        document.getElementById('lesson-shell').style.display = 'block';
        currentLesson = n;
        progress.lastLesson = n;
        saveProgress(progress);
        var content = document.getElementById('lesson-content');
        // F4B.9 — self-contained first: the converted lesson article is
        // INLINED in this document (window.__AICF_LESSONS__), so the SPA
        // works on file:// and inside sandboxed preview frames without any
        // network request. fetch() remains as a fallback for exotic cases.
        var inlined = window.__AICF_LESSONS__ ? window.__AICF_LESSONS__[String(n)] : null;
        if (inlined) {
          content.innerHTML = inlined;
          fixAssetPaths(content);
          progress.completed[n] = true;
          saveProgress(progress);
          updateProgress();
          updateNav();
          updateButtons();
          return;
        }
        content.innerHTML = '<p class="lesson-loading">Loading lesson ' + n + '…</p>';
        // RELATIVE path — no http://, no port
        var url = 'lessons/lesson-' + n + '.html';
        fetch(url, { cache: 'no-cache' })
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.text();
          })
          .then(function (html) {
            // The lesson HTML is a full document; strip everything between
            // <article> and </article> to inject just the lesson content.
            var m = html.match(/<article[\\s\\S]*?<\\/article>/i);
            content.innerHTML = m ? m[0] : '<p>Lesson content could not be parsed.</p>';
            fixAssetPaths(content);
            // Mark completed
            progress.completed[n] = true;
            saveProgress(progress);
            updateProgress();
            updateNav();
            updateButtons();
          })
          .catch(function (err) {
            content.innerHTML = '<p class="lesson-empty">Could not load lesson ' + n + ': ' + (err && err.message ? err.message : 'unknown error') + '</p>';
          });
      }

      function fixAssetPaths(scope) {
        // F4B T2: lesson documents reference assets as ../assets/… — once
        // injected into this SPA the document base is the DELIVERY ROOT.
        var imgs = scope.querySelectorAll('img');
        for (var ri = 0; ri < imgs.length; ri++) {
          var rs = imgs[ri].getAttribute('src');
          if (rs && rs.indexOf('../assets/') === 0) {
            imgs[ri].setAttribute('src', rs.slice(3));
          }
        }
      }

      // =====================================================================
      // F4B.9 — Interactive quiz player (renders the CANONICAL quiz data
      // inlined from assessments/quiz.json — no duplicated questions).
      // =====================================================================
      var QUIZ = Array.isArray(window.__AICF_QUIZ__) ? window.__AICF_QUIZ__ : [];
      var quizBuilt = false;

      function showQuiz() {
        quizViewActive = true;
        saViewActive = false;
        currentLesson = 0;
        document.getElementById('sa-view').hidden = true;
        document.getElementById('lesson-shell').style.display = 'none';
        var qv = document.getElementById('quiz-view');
        qv.hidden = false;
        if (!quizBuilt) { buildQuiz(); quizBuilt = true; }
        updateNav();
        updateButtons();
      }

      // =====================================================================
      // FASE C (mandato 08 §5) — Short answer: interfaz de respuesta + puente
      // postMessage al Viewer (el iframe sandboxed no puede hacer fetch por
      // CSP connect-src 'none'; postMessage NO está bloqueado). El dashboard
      // reenvía la respuesta a la ruta del juez (autenticada) y devuelve el
      // veredicto. En modo archivo (sin parent) la evaluación con juez no está
      // disponible: se persiste el borrador localmente y se informa con
      // honestidad (sin simular el veredicto).
      // =====================================================================
      var SA_TASKS = Array.isArray(window.__AICF_SA__) ? window.__AICF_SA__ : [];

      function showSa() {
        saViewActive = true;
        quizViewActive = false;
        currentLesson = 0;
        document.getElementById('quiz-view').hidden = true;
        document.getElementById('lesson-shell').style.display = 'none';
        var sv = document.getElementById('sa-view');
        sv.hidden = false;
        if (!saBuilt) { buildSa(); saBuilt = true; }
        updateNav();
        updateButtons();
      }

      function buildSa() {
        var body = document.getElementById('sa-body');
        body.innerHTML = '';
        if (SA_TASKS.length === 0) {
          body.innerHTML = '<p class="lesson-empty">Este curso no tiene tareas de respuesta corta.</p>';
          return;
        }
        SA_TASKS.forEach(function (t, i) {
          var card = document.createElement('div');
          card.className = 'sa-card';
          card.style.cssText = 'border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin:12px 0;';
          var title = document.createElement('h3');
          title.textContent = 'Tarea ' + (i + 1);
          title.style.cssText = 'margin:0 0 6px 0;font-size:1rem;';
          var prompt = document.createElement('p');
          prompt.textContent = String(t.taskPrompt || '');
          prompt.style.cssText = 'margin:0 0 8px 0;';
          var criteria = document.createElement('details');
          var cSummary = document.createElement('summary');
          cSummary.textContent = 'Criterios de evaluación (' + (t.criteria || []).length + ')';
          var cList = document.createElement('ul');
          (t.criteria || []).forEach(function (c) {
            var li = document.createElement('li');
            li.textContent = String(c);
            cList.appendChild(li);
          });
          criteria.appendChild(cSummary);
          criteria.appendChild(cList);
          var ta = document.createElement('textarea');
          ta.id = 'sa-input-' + i;
          ta.setAttribute('aria-label', 'Respuesta de la tarea ' + (i + 1));
          ta.setAttribute('maxlength', '4000');
          ta.style.cssText = 'width:100%;min-height:110px;margin:8px 0;padding:8px;font-family:inherit;';
          var draft = (progress.saDrafts || {})[String(t.assessmentId)];
          if (draft) ta.value = draft;
          var actions = document.createElement('div');
          var btn = document.createElement('button');
          btn.className = 'nav-btn';
          btn.id = 'sa-submit-' + i;
          btn.type = 'button';
          btn.textContent = 'Enviar respuesta';
          var result = document.createElement('div');
          result.id = 'sa-result-' + i;
          result.setAttribute('aria-live', 'polite');
          result.style.cssText = 'margin-top:8px;';
          actions.appendChild(btn);
          card.appendChild(title);
          card.appendChild(prompt);
          card.appendChild(criteria);
          card.appendChild(ta);
          card.appendChild(actions);
          card.appendChild(result);
          body.appendChild(card);
          btn.addEventListener('click', function () { submitSa(i, t); });
          // restaurar veredicto previo si existe (recarga / recuperación)
          var prev = (progress.saVerdicts || {})[String(t.assessmentId)];
          if (prev) renderSaVerdict(i, prev, true);
        });
      }

      function renderSaVerdict(i, verdict, restored) {
        var box = document.getElementById('sa-result-' + i);
        if (!box) return;
        var score = Math.round((Number(verdict.overallScore) || 0) * 100);
        var state = verdict.passed ? 'APROBADO' : 'NO APROBADO';
        var html = '<div style="border-left:3px solid ' + (verdict.passed ? '#059669' : '#dc2626') + ';padding:8px 12px;background:#f8fafc;">';
        html += '<strong>' + (restored ? 'Resultado anterior: ' : '') + state + ' — ' + score + '/100</strong>';
        html += '<p style="margin:6px 0 0 0;">' + esc(String(verdict.feedback || '')) + '</p>';
        if (Array.isArray(verdict.criterionResults)) {
          html += '<ul style="margin:6px 0 0 0;">';
          verdict.criterionResults.forEach(function (cr) {
            var mark = cr.status === 'SATISFIED' ? '✓' : (cr.status === 'PARTIAL' ? '◐' : '✗');
            html += '<li>' + mark + ' ' + esc(String(cr.rationale || cr.criterionId || '')) + '</li>';
          });
          html += '</ul>';
        }
        html += '</div>';
        box.innerHTML = html;
      }

      function submitSa(i, task) {
        var ta = document.getElementById('sa-input-' + i);
        var btn = document.getElementById('sa-submit-' + i);
        var answer = (ta.value || '').trim();
        var box = document.getElementById('sa-result-' + i);
        if (!answer) {
          box.innerHTML = '<p style="color:#b91c1c;">Escribe una respuesta antes de enviar (no se aceptan respuestas vacías).</p>';
          return;
        }
        // guardar borrador (recuperable en recarga)
        progress.saDrafts = progress.saDrafts || {};
        progress.saDrafts[String(task.assessmentId)] = answer;
        saveProgress(progress);
        if (window.parent === window) {
          // Modo archivo (sin Viewer): sin servidor no hay juez. Mensaje honesto.
          box.innerHTML = '<p style="color:#92400e;">Este paquete se abrió como archivo: la evaluación con el juez requiere el entorno del servidor (Viewer del dashboard). Tu respuesta quedó guardada localmente como borrador.</p>';
          return;
        }
        if (saPending[String(task.assessmentId)]) {
          box.innerHTML = '<p style="color:#92400e;">Hay un envío en curso para esta tarea; espera el resultado antes de reenviar.</p>';
          return;
        }
        saPending[String(task.assessmentId)] = true;
        btn.disabled = true;
        btn.textContent = 'Enviando…';
        saMsgSeq = saMsgSeq + 1;
        var messageId = 'sa-' + saMsgSeq + '-' + i;
        // El veredicto llega por postMessage desde el dashboard (puente).
        var handler = function (ev) {
          if (!ev || !ev.data || ev.data.type !== 'aicf:sa-verdict' || ev.data.messageId !== messageId) return;
          window.removeEventListener('message', handler);
          saPending[String(task.assessmentId)] = false;
          btn.disabled = false;
          btn.textContent = 'Enviar respuesta';
          var v = ev.data.verdict;
          if (!v) {
            box.innerHTML = '<p style="color:#b91c1c;">El juez no pudo evaluar la respuesta. Revisa tu respuesta e inténtalo de nuevo.</p>';
            return;
          }
          progress.saVerdicts = progress.saVerdicts || {};
          progress.saVerdicts[String(task.assessmentId)] = v;
          progress.saDone = true;
          saveProgress(progress);
          renderSaVerdict(i, v, false);
          updateNav();
        };
        window.addEventListener('message', handler);
        window.parent.postMessage({ type: 'aicf:sa-submit', messageId: messageId, assessmentId: task.assessmentId, answer: answer }, '*');
      }

      function esc(s) {
        var d = document.createElement('div');
        d.textContent = s == null ? '' : String(s);
        return d.innerHTML;
      }

      function buildQuiz() {
        var container = document.getElementById('quiz-body');
        var submitBtn = document.getElementById('quiz-submit');
        var resultBox = document.getElementById('quiz-result');
        resultBox.innerHTML = '';
        if (!QUIZ.length) {
          container.innerHTML = '<p class="lesson-empty">No quiz is available for this course.</p>';
          submitBtn.hidden = true;
          return;
        }
        submitBtn.hidden = false;
        var html = '';
        for (var qi = 0; qi < QUIZ.length; qi++) {
          var q = QUIZ[qi];
          if (!q || !Array.isArray(q.options) || q.options.length < 2) continue;
          html += '<fieldset class="quiz-q" data-qi="' + qi + '"><legend>' + (qi + 1) + '. ' + esc(q.question) + '</legend>';
          for (var oi = 0; oi < q.options.length; oi++) {
            html += '<label class="opt"><input type="radio" name="q' + qi + '" value="' + oi + '"> <span>' + esc(q.options[oi]) + '</span></label>';
          }
          html += '</fieldset>';
        }
        container.innerHTML = html || '<p class="lesson-empty">No quiz is available for this course.</p>';
      }

      function submitQuiz() {
        var resultBox = document.getElementById('quiz-result');
        var score = 0;
        var answered = 0;
        var graded = 0;
        for (var qi = 0; qi < QUIZ.length; qi++) {
          var q = QUIZ[qi];
          if (!q || !Array.isArray(q.options) || q.options.length < 2) continue;
          graded++;
          var fs = document.querySelector('fieldset[data-qi="' + qi + '"]');
          if (!fs) continue;
          var chosen = fs.querySelector('input:checked');
          if (chosen) answered++;
          var correctIdx = typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < q.options.length ? q.correctIndex : -1;
          var labels = fs.querySelectorAll('label.opt');
          for (var oi = 0; oi < labels.length; oi++) {
            labels[oi].classList.remove('correct', 'incorrect');
            if (oi === correctIdx) labels[oi].classList.add('correct');
            if (chosen && parseInt(chosen.value, 10) === oi && oi !== correctIdx) labels[oi].classList.add('incorrect');
          }
          // Explanation (when the canonical data provides one)
          var oldExpl = fs.querySelector('.expl');
          if (oldExpl) oldExpl.remove();
          if (q.explanation && typeof q.explanation === 'string') {
            var ex = document.createElement('p');
            ex.className = 'expl';
            ex.textContent = q.explanation;
            fs.appendChild(ex);
          }
          if (chosen && correctIdx >= 0 && parseInt(chosen.value, 10) === correctIdx) score++;
        }
        var summary;
        if (graded === 0) {
          summary = '<div class="quiz-error">The quiz data is not playable — no valid questions found.</div>';
        } else if (answered < graded) {
          summary = '<div class="quiz-error">Please answer all questions before submitting (' + answered + ' of ' + graded + ' answered).</div>';
        } else {
          summary = '<div class="quiz-summary">Score: ' + score + ' / ' + graded + ' correct</div>';
          progress.quizScore = { score: score, total: graded };
          saveProgress(progress);
          updateNav();
        }
        resultBox.innerHTML = summary;
        var submitBtn = document.getElementById('quiz-submit');
        var resetBtn = document.getElementById('quiz-reset');
        if (graded > 0 && answered === graded) {
          submitBtn.hidden = true;
          resetBtn.hidden = false;
        }
      }

      function resetQuiz() {
        var inputs = document.querySelectorAll('#quiz-body input[type="radio"]');
        for (var i = 0; i < inputs.length; i++) {
          inputs[i].checked = false;
          inputs[i].disabled = false;
        }
        var labels = document.querySelectorAll('#quiz-body label.opt');
        for (var j = 0; j < labels.length; j++) labels[j].classList.remove('correct', 'incorrect');
        var expls = document.querySelectorAll('#quiz-body .expl');
        for (var k = 0; k < expls.length; k++) expls[k].remove();
        document.getElementById('quiz-result').innerHTML = '';
        document.getElementById('quiz-submit').hidden = false;
        document.getElementById('quiz-reset').hidden = true;
        delete progress.quizScore;
        saveProgress(progress);
        updateNav();
      }

      document.getElementById('quiz-submit').addEventListener('click', submitQuiz);
      document.getElementById('quiz-reset').addEventListener('click', resetQuiz);

      function updateProgress() {
        var done = 0;
        for (var k in progress.completed) if (progress.completed[k]) done++;
        var pct = lessonCount > 0 ? Math.round((done / lessonCount) * 100) : 0;
        document.getElementById('progress-fill').style.width = pct + '%';
        document.getElementById('progress-label').textContent = pct + '%';
      }
      function updateNav() {
        var items = nav.querySelectorAll('.nav-item');
        for (var i = 0; i < items.length; i++) {
          var n = parseInt(items[i].getAttribute('data-lesson'), 10);
          items[i].classList.toggle('active', n === currentLesson);
          var state = items[i].querySelector('.state');
          if (state) state.classList.toggle('done', !!progress.completed[n]);
        }
      }
      function updateButtons() {
        document.getElementById('prev-btn').disabled = quizViewActive || currentLesson <= 1;
        document.getElementById('next-btn').disabled = quizViewActive || currentLesson >= lessonCount;
      }

      document.getElementById('prev-btn').addEventListener('click', function () {
        if (currentLesson > 1) loadLesson(currentLesson - 1);
      });
      document.getElementById('next-btn').addEventListener('click', function () {
        if (currentLesson < lessonCount) loadLesson(currentLesson + 1);
      });

      // Keyboard nav: j/→ next, k/← prev (lesson view only)
      document.addEventListener('keydown', function (ev) {
        if (quizViewActive) return;
        if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
        if (ev.key === 'j' || ev.key === 'ArrowRight') {
          ev.preventDefault();
          if (currentLesson < lessonCount) loadLesson(currentLesson + 1);
        } else if (ev.key === 'k' || ev.key === 'ArrowLeft') {
          ev.preventDefault();
          if (currentLesson > 1) loadLesson(currentLesson - 1);
        }
      });

      // Boot
      renderNav();
      updateProgress();
      var startLesson = progress.lastLesson && progress.lastLesson >= 1 && progress.lastLesson <= lessonCount
        ? progress.lastLesson : 1;
      loadLesson(startLesson);
    })();
  </script>
</body>
</html>`
}
