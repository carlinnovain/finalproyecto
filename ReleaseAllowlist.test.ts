// =============================================================================
// AICF V3 — F4B.4 R1 — ReleaseAllowlist unit tests
// =============================================================================
// Verifies the default-deny allowlist contract:
//   - admitted root files, lesson pattern, flat assets (ASSET_EXTENSIONS),
//     delivery/**
//   - explicit exclusions: QA reports, release.json, v{N}/, versions/, old
//     ZIPs, temporaries, exports, unknown names
//   - path traversal / absolute / backslash rejection
//   - RELEASE_ASSET_EXTENSIONS stays in sync with the (unexported)
//     ASSET_EXTENSIONS set of HTML5LearnerPackageBuilder
// =============================================================================

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { describe, expect, test, beforeAll, afterAll } from 'bun:test'

import {
  isReleaseEligiblePath,
  listEligibleFiles,
  RELEASE_ASSET_EXTENSIONS,
  RELEASE_ROOT_FILES,
} from '../ReleaseAllowlist'

// -----------------------------------------------------------------------------
// Path classification
// -----------------------------------------------------------------------------

describe('ReleaseAllowlist — isReleaseEligiblePath', () => {
  test('admits every buyer-facing root file', () => {
    for (const f of RELEASE_ROOT_FILES) {
      expect(isReleaseEligiblePath(f)).toBe(true)
    }
    expect(RELEASE_ROOT_FILES).toEqual([
      'manifest.json', 'course.md', 'course.json', 'activities.json',
      'quiz.json', 'short-answer-tasks.json', 'alignment-map.json', 'research.json',
      'EXPORT-FORMATS.md',
    ])
  })

  test('admits lesson-{N}.md at the root only', () => {
    expect(isReleaseEligiblePath('lesson-1.md')).toBe(true)
    expect(isReleaseEligiblePath('lesson-12.md')).toBe(true)
    expect(isReleaseEligiblePath('lesson-0.md')).toBe(true)
    expect(isReleaseEligiblePath('lesson-x.md')).toBe(false)
    expect(isReleaseEligiblePath('lesson-1.html')).toBe(false)
    expect(isReleaseEligiblePath('lessons/lesson-1.md')).toBe(false) // subdirectory — denied
    expect(isReleaseEligiblePath('my-lesson-1.md')).toBe(false)
  })

  test('admits FLAT assets recognized by ASSET_EXTENSIONS (root level only)', () => {
    for (const ext of RELEASE_ASSET_EXTENSIONS) {
      expect(isReleaseEligiblePath(`diagram${ext}`)).toBe(true)
    }
    // Nested assets are denied — assets are FLAT by product contract.
    expect(isReleaseEligiblePath('assets/img.png')).toBe(false)
    expect(isReleaseEligiblePath('img/dir.png')).toBe(false)
  })

  test('admits the whole delivery/** tree', () => {
    expect(isReleaseEligiblePath('delivery/index.html')).toBe(true)
    expect(isReleaseEligiblePath('delivery/manifest.json')).toBe(true)
    expect(isReleaseEligiblePath('delivery/lessons/lesson-1.html')).toBe(true)
    expect(isReleaseEligiblePath('delivery/metadata/accessibility.json')).toBe(true)
    expect(isReleaseEligiblePath('delivery/a/b/c/d/e.txt')).toBe(true)
  })

  test('denies QA reports and internal evidence (never buyer-facing)', () => {
    expect(isReleaseEligiblePath('premium-rubric16.json')).toBe(false)
    expect(isReleaseEligiblePath('quality-report.json')).toBe(false)
    expect(isReleaseEligiblePath('course-quality-report.json')).toBe(false)
    expect(isReleaseEligiblePath('content-quality-report.json')).toBe(false)
    expect(isReleaseEligiblePath('coverage-report.json')).toBe(false)
    expect(isReleaseEligiblePath('consistency-report.json')).toBe(false)
    expect(isReleaseEligiblePath('commercial-readiness-report.json')).toBe(false)
  })

  test('denies release.json, version trees, old ZIPs and temporaries', () => {
    expect(isReleaseEligiblePath('release.json')).toBe(false)
    expect(isReleaseEligiblePath('v1/manifest.json')).toBe(false)
    expect(isReleaseEligiblePath('v12/course.md')).toBe(false)
    expect(isReleaseEligiblePath('versions/r1/manifest.json')).toBe(false)
    expect(isReleaseEligiblePath('course-abc.zip')).toBe(false)
    expect(isReleaseEligiblePath('manifest.json.tmp-123-abc')).toBe(false)
    expect(isReleaseEligiblePath('delivery/index.html.tmp-1-2')).toBe(false)
  })

  test('denies export artifacts and unknown names (default deny)', () => {
    expect(isReleaseEligiblePath('course.pdf')).toBe(false)
    expect(isReleaseEligiblePath('course.pptx')).toBe(false)
    expect(isReleaseEligiblePath('course.html')).toBe(false)
    expect(isReleaseEligiblePath('knowledge-base.json')).toBe(false)
    expect(isReleaseEligiblePath('.DS_Store')).toBe(false)
    expect(isReleaseEligiblePath('whatever.txt')).toBe(false)
  })

  test('rejects traversal, absolute and backslash paths', () => {
    expect(isReleaseEligiblePath('../course.md')).toBe(false)
    expect(isReleaseEligiblePath('a/../course.md')).toBe(false)
    expect(isReleaseEligiblePath('/etc/passwd')).toBe(false)
    expect(isReleaseEligiblePath('delivery\\index.html')).toBe(false)
    expect(isReleaseEligiblePath('')).toBe(false)
    expect(isReleaseEligiblePath('delivery//x')).toBe(false)
    expect(isReleaseEligiblePath('./course.md')).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Directory walking
// -----------------------------------------------------------------------------

describe('ReleaseAllowlist — listEligibleFiles', () => {
  let courseDir: string
  let tmpRoot: string

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicf-allowlist-walk-'))
    courseDir = path.join(tmpRoot, 'course-walk-test')
    fs.mkdirSync(courseDir, { recursive: true })

    const w = (rel: string, content: string) => {
      const p = path.join(courseDir, rel)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, content)
    }

    // Eligible
    w('manifest.json', '{}')
    w('course.md', '# Course')
    w('course.json', '{}')
    w('activities.json', '[]')
    w('quiz.json', '[]')
    w('short-answer-tasks.json', '{}')
    w('alignment-map.json', '{}')
    w('research.json', '{}')
    w('lesson-1.md', '# L1')
    w('lesson-2.md', '# L2')
    w('diagram.svg', '<svg/>')
    w('photo.png', 'png')
    w('data.csv', 'a,b')
    w('delivery/index.html', '<html></html>')
    w('delivery/manifest.json', '{}')
    w('delivery/lessons/lesson-1.html', '<p>l1</p>')
    w('delivery/localization/locale.json', '{}')

    // Denied — QA reports, registry, exports, zip, tmp
    w('quality-report.json', '{}')
    w('premium-rubric16.json', '{}')
    w('course-quality-report.json', '{}')
    w('release.json', '{}')
    w('course.pdf', 'pdf')
    w('course-walk-test.zip', 'PK')
    w('manifest.json.tmp-99-zz', 'tmp')

    // Denied trees — eligible-NAMED files inside must never appear
    w('v1/manifest.json', '{}')
    w('v1/course.md', 'stale')
    w('v2/lesson-1.md', 'stale')
    w('versions/r1/course.md', 'stale')
    w('versions/r1/manifest.json', 'stale')
  })

  afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }
  })

  test('returns EXACTLY the allowlist-eligible set (sorted, POSIX paths)', () => {
    const eligible = listEligibleFiles(courseDir)
    expect(eligible).toEqual([
      'activities.json',
      'alignment-map.json',
      'course.json',
      'course.md',
      'data.csv',
      'delivery/index.html',
      'delivery/lessons/lesson-1.html',
      'delivery/localization/locale.json',
      'delivery/manifest.json',
      'diagram.svg',
      'lesson-1.md',
      'lesson-2.md',
      'manifest.json',
      'photo.png',
      'quiz.json',
      'research.json',
      'short-answer-tasks.json',
    ])
  })

  test('never descends into v{N}/ or versions/', () => {
    const eligible = listEligibleFiles(courseDir)
    expect(eligible.some(p => p.startsWith('v1/') || p.startsWith('v2/'))).toBe(false)
    expect(eligible.some(p => p.startsWith('versions/'))).toBe(false)
  })

  test('QA reports, registry, exports, zips and temporaries never appear', () => {
    const eligible = listEligibleFiles(courseDir)
    expect(eligible).not.toContain('quality-report.json')
    expect(eligible).not.toContain('premium-rubric16.json')
    expect(eligible).not.toContain('release.json')
    expect(eligible).not.toContain('course.pdf')
    expect(eligible).not.toContain('course-walk-test.zip')
    expect(eligible.some(p => p.includes('.tmp-'))).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Sync with HTML5LearnerPackageBuilder.ASSET_EXTENSIONS (unexported constant)
// -----------------------------------------------------------------------------

describe('ReleaseAllowlist — ASSET_EXTENSIONS sync with the delivery builder', () => {
  test('RELEASE_ASSET_EXTENSIONS matches the builder source exactly', () => {
    const builderSrc = fs.readFileSync(
      path.resolve(__dirname, '../../delivery/HTML5LearnerPackageBuilder.ts'),
      'utf-8',
    )
    const m = builderSrc.match(/const ASSET_EXTENSIONS = new Set\(\[([\s\S]*?)\]\)/)
    expect(m).not.toBeNull()
    const builderExts = Array.from(new Set((m![1].match(/\.[a-z0-9]+/g) ?? [])))
    expect(builderExts.sort()).toEqual([...RELEASE_ASSET_EXTENSIONS].sort())
  })
})
