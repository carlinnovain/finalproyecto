// =============================================================================
// AICF V3 — F4B.4 R1 — Release Allowlist
// =============================================================================
// Deterministic, default-deny allowlist that defines WHICH files of a course
// directory are part of the releasable PRODUCT (and therefore enter the
// release digests, the immutable snapshot under versions/r{N}/ and the
// commercial ZIP).
//
// CONTRACT (approved F4B.4 design + R1 scope):
//   1. ROOT FILES — exact names, the buyer-facing product sources:
//        manifest.json (the PINNED manifest), course.md, course.json,
//        activities.json, quiz.json, short-answer-tasks.json,
//        alignment-map.json, research.json
//   2. LESSON FILES — lesson-{N}.md at the course root (N >= 1).
//   3. FLAT ASSETS — root-level files whose extension is recognized by the
//      ASSET_EXTENSIONS set of HTML5LearnerPackageBuilder (images, CSV and
//      source-side diagram formats). Kept in sync by unit test.
//   4. DELIVERY TREE — every file under delivery/** (the HTML5 learner
//      package built by HTML5LearnerPackageBuilder).
//   5. EVERYTHING ELSE IS DENIED — explicitly including:
//        - QA / internal reports: premium-rubric16.json and *-report.json
//          (quality-report.json, course-quality-report.json, …) — internal
//          QA evidence never ships to buyers.
//        - release.json (the authoritative release registry itself).
//        - version directories v{N}/ (FilesystemCourseStore snapshots) and
//          the release snapshot tree versions/.
//        - old ZIPs (*.zip) — a ZIP is a derived artifact, never an input.
//        - atomic-write temporaries (*.tmp-*).
//        - any other file (default deny): exports (course.pdf, course.pptx,
//          course.html, …), dotfiles, unknown names.
//
// CRITICAL RULES:
//   - Pure functions, no side effects, no LLM calls, no Date.now.
//   - Paths are RELATIVE POSIX-style ("delivery/index.html"). Any path
//     containing "..", an absolute prefix or a backslash is denied.
//   - Symbolic links are denied (never followed) so the snapshot cannot
//     escape the course directory.
// =============================================================================

import * as fs from 'node:fs'
import * as path from 'node:path'

// -----------------------------------------------------------------------------
// Constants
// -----------------------------------------------------------------------------

/** Buyer-facing root files (exact names). */
export const RELEASE_ROOT_FILES: readonly string[] = [
  'manifest.json',
  'course.md',
  'course.json',
  'activities.json',
  'quiz.json',
  'short-answer-tasks.json',
  'alignment-map.json',
  'research.json',
  // FASE D (mandato 08 §6.3): declaración honesta de la naturaleza real de
  // cada formato de exportación (docx/pptx compatibles con Office, colisión
  // SCORM documentada). Viaja al paquete del comprador.
  'EXPORT-FORMATS.md',
]

/**
 * Flat-asset extensions mirrored from HTML5LearnerPackageBuilder.ASSET_EXTENSIONS
 * (that constant is NOT exported — this copy is verified against the builder
 * source by ReleaseAllowlist.test.ts so the two cannot drift silently).
 */
export const RELEASE_ASSET_EXTENSIONS: readonly string[] = [
  // Images
  '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
  // Tabular / data assets
  '.csv',
  // Source-side diagram formats (kept for learner reference)
  '.mermaid', '.bpmn', '.drawio', '.plantuml',
]

const ASSET_EXTENSION_SET = new Set(RELEASE_ASSET_EXTENSIONS)
const ROOT_FILE_SET = new Set(RELEASE_ROOT_FILES)

/** lesson-{N}.md at the course root (N >= 1). */
export const RELEASE_LESSON_FILE_RE = /^lesson-(\d+)\.md$/

/** Atomic-write temporaries produced by FilesystemCourseStore.writeAtomic. */
const TMP_FILE_RE = /\.tmp(-|$)/

/** Directories that are never eligible, at any depth. */
const DENIED_DIR_NAMES = new Set(['versions'])

// -----------------------------------------------------------------------------
// Path classification
// -----------------------------------------------------------------------------

/**
 * Is `relPath` (POSIX-style, relative to the course dir) part of the
 * releasable product? Default deny: anything not explicitly matched below
 * is rejected.
 */
export function isReleaseEligiblePath(relPath: string): boolean {
  if (typeof relPath !== 'string' || relPath.length === 0) return false
  // Reject absolute paths, backslashes and any traversal segment.
  if (relPath.startsWith('/') || relPath.includes('\\')) return false
  const segments = relPath.split('/')
  if (segments.length === 0) return false
  if (segments.some(s => s.length === 0 || s === '.' || s === '..')) return false
  // Temporaries are never eligible.
  if (TMP_FILE_RE.test(relPath)) return false

  // delivery/** — the whole learner package tree.
  if (segments[0] === 'delivery') {
    // Still deny temporaries (covered above); the tree itself is product.
    return true
  }

  // Versioned / registry directories are never eligible.
  for (const seg of segments) {
    if (DENIED_DIR_NAMES.has(seg)) return false
    if (/^v\d+$/.test(seg)) return false // v{N} snapshots (FilesystemCourseStore)
  }

  // Root-level rules apply only to single-segment paths.
  if (segments.length === 1) {
    const name = segments[0]
    if (ROOT_FILE_SET.has(name)) return true
    if (RELEASE_LESSON_FILE_RE.test(name)) return true
    const ext = path.extname(name).toLowerCase()
    if (ASSET_EXTENSION_SET.has(ext)) return true
    // ZIPs are never eligible, even with a recognized stem.
    if (name.endsWith('.zip')) return false
    return false
  }

  // Multi-segment paths outside delivery/** are denied (assets are FLAT at
  // the course root by product contract).
  return false
}

// -----------------------------------------------------------------------------
// Directory walking
// -----------------------------------------------------------------------------

/**
 * Walk `courseDir` and return the sorted list of RELATIVE POSIX paths of
 * every release-eligible file. Symbolic links are skipped (never followed).
 * Directories that are entirely denied (versions/, v{N}/) are not descended
 * into.
 */
export function listEligibleFiles(courseDir: string): string[] {
  const out: string[] = []
  const walk = (relDir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(relDir ? path.join(courseDir, relDir) : courseDir, { withFileTypes: true })
    } catch {
      return // unreadable directory — skip honestly
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        // Never descend into denied trees.
        if (entry.name === 'versions' || /^v\d+$/.test(entry.name)) continue
        walk(rel)
      } else if (entry.isFile()) {
        if (isReleaseEligiblePath(rel)) out.push(rel)
      }
      // Symlinks and other entry types are deliberately ignored.
    }
  }
  walk('')
  out.sort()
  return out
}
