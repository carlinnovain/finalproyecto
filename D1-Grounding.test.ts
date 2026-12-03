// =============================================================================
// AICF v3 — LOTE D1 — T2: bloqueo de dominios reservados en el grounding
// =============================================================================
// Ninguna afirmacion puede considerarse respaldada unicamente porque se
// asocie con una URL de formato valido: los dominios reservados (RFC 2606 /
// RFC 6761) y las URLs malformadas NO cuentan como evidencia (fail-closed).
//
// El umbral de V32-6 (50%) NO se modifica: si ResearchEngine (FROZEN) solo
// produce example.com, el curso DEBE seguir fallando V32-6 hasta el LOTE S1
// (recuperacion real de fuentes). Una fuente inadmisible no se convierte en
// abstencion (una abstencion podria superar el gate artificialmente).
//
// Tests deterministas: sin LLM, sin red, sin mocks de tiempo.
// =============================================================================

import { describe, it, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import {
  isReservedOrInvalidSource,
  extractEvidenceItems,
  extractClaims,
  evaluateEvidenceGroundingSync,
  type EvidenceItem,
} from '../EvidenceGrounding'
import { checkClaimGrounding } from '../QualityChecks'

// -----------------------------------------------------------------------------
// Helpers: datos que replican el patron del fixture example-com-grounding
// -----------------------------------------------------------------------------

/** Facts lexicamente identicas a los claims del contenido (solapamiento alto). */
const FIXTURE_FACTS = [
  'Database indexes provide fast lookups for selective queries',
  'The query optimizer uses table statistics to pick execution plans',
]
const EXAMPLE_COM_URLS = [
  'https://example.com/sql-optimization-01',
  'https://example.com/sql-optimization-02',
]
const VALID_URLS = [
  'https://docs.docker.com/sql-optimization-01/',
  'https://docs.docker.com/sql-optimization-02/',
]
const LESSON_CONTENT = `# Index Fundamentals

Welcome to this lesson on index fundamentals. Database indexes provide fast lookups for selective queries. The query optimizer uses table statistics to pick execution plans. This lesson covers index structure, statistics, and plan reading with examples.

## Key Concepts

An index maps column values to row locations in a sorted structure. Fresh statistics matter because stale numbers mislead the planner.

## Summary

This lesson covered indexes, statistics, and execution plan basics.`

function researchWith(urls: string[]) {
  return {
    keyFacts: FIXTURE_FACTS,
    sources: urls.map((url, i) => ({ url, title: `Source ${i + 1}` })),
    summary: '',
  }
}

function evaluateWith(urls: string[]) {
  const evidenceItems = extractEvidenceItems(researchWith(urls))
  const claims = extractClaims('lesson-sql-1', LESSON_CONTENT)
  return {
    evidenceItems,
    claims,
    result: evaluateEvidenceGroundingSync({
      evidenceItems,
      claims,
      availableEvidenceIds: urls,
      requiredEvidenceCoverage: 0.3,
    }),
  }
}

// -----------------------------------------------------------------------------
// 1. isReservedOrInvalidSource — casos exigidos + variantes deterministas
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — isReservedOrInvalidSource (RFC 2606 / RFC 6761)', () => {
  const RESERVED: Array<[string, string]> = [
    ['https://example.com/cloud-security-architecture-01', 'dominio reservado exacto'],
    ['https://sub.example.com/cloud-security-architecture-01', 'subdominio de reservado'],
    ['https://example.org/evidence/01', 'example.org reservado'],
    ['https://example.net/evidence/01', 'example.net reservado'],
    ['https://foo.test/anything', 'TLD .test reservado'],
    ['https://bar.invalid/path', 'TLD .invalid reservado'],
    ['https://baz.example/docs', 'TLD .example reservado'],
    ['https://localhost/cloud-security-architecture-01', 'localhost reservado'],
    ['https://EXAMPLE.com/mixed-case', 'hostname se normaliza a minusculas'],
    ['not-a-url', 'cadena sin esquema ni host'],
    ['', 'cadena vacia'],
  ]
  for (const [source, why] of RESERVED) {
    it(`reservada/invalida → true (${why})`, () => {
      expect(isReservedOrInvalidSource(source)).toBe(true)
    })
  }
  it('null y undefined → true', () => {
    expect(isReservedOrInvalidSource(null)).toBe(true)
    expect(isReservedOrInvalidSource(undefined)).toBe(true)
  })

  const ADMISSIBLE: Array<[string, string]> = [
    ['https://example.community/overview', 'example.community NO es subdominio de example.com'],
    ['https://example.community.co/path/example', 'la ruta contiene "example" pero el host no es reservado'],
    ['https://docs.docker.com/get-started/overview/', 'URL real del fixture aceptado'],
    ['https://kubernetes.io/docs/concepts/overview/', 'URL real del fixture aceptado'],
    ['https://pkg.go.dev/context', 'URL real del fixture aceptado'],
  ]
  for (const [source, why] of ADMISSIBLE) {
    it(`admisible → false (${why})`, () => {
      expect(isReservedOrInvalidSource(source)).toBe(false)
    })
  }
})

// -----------------------------------------------------------------------------
// 2. extractEvidenceItems — marcado INVALID_SOURCE
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — extractEvidenceItems marca fuentes inadmisibles', () => {
  it('fuentes 100% example.com → todos los items INVALID_SOURCE', () => {
    const items = extractEvidenceItems(researchWith(EXAMPLE_COM_URLS))
    expect(items).toHaveLength(2)
    for (const item of items) expect(item.status).toBe('INVALID_SOURCE')
  })

  it('fuentes reales (docs.docker.com) → ningun item marcado', () => {
    const items = extractEvidenceItems(researchWith(VALID_URLS))
    expect(items).toHaveLength(2)
    for (const item of items) expect(item.status).toBeUndefined()
  })

  it('facts sin sources (fallback evidence-N) → marcado: sin URL verificable no hay evidencia', () => {
    const items = extractEvidenceItems({ keyFacts: FIXTURE_FACTS, sources: [], summary: '' })
    expect(items).toHaveLength(2)
    for (const item of items) expect(item.status).toBe('INVALID_SOURCE')
  })

  it('mezcla 1 valida + 1 reservada → solo la reservada queda marcada', () => {
    const items = extractEvidenceItems(researchWith([VALID_URLS[0], EXAMPLE_COM_URLS[1]]))
    expect(items[0].status).toBeUndefined()
    expect(items[1].status).toBe('INVALID_SOURCE')
  })
})

// -----------------------------------------------------------------------------
// 3. supportedClaimRate no aumenta con fuentes reservadas (fail-closed)
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — la tasa supportedClaimRate no aumenta con fuentes reservadas', () => {
  it('unicas fuentes reservadas → rate 0, todos UNSUPPORTED, cero abstenciones', () => {
    const { result, claims } = evaluateWith(EXAMPLE_COM_URLS)
    // Control previo: el contenido y las facts solapan lexicalmente (mismo
    // par facts/claims que el caso valido de abajo) — si el rate es 0 aqui,
    // es por la inadmisibilidad de la fuente, no por falta de solapamiento.
    expect(claims.length).toBeGreaterThanOrEqual(2)
    expect(result.supportedClaimRate).toBe(0)
    expect(result.unsupportedClaimCount).toBe(claims.length)
    expect(result.abstentionCount).toBe(0)
    for (const cs of result.claimSupports) {
      expect(cs.supportType).toBe('UNSUPPORTED')
      expect(cs.evidenceId).toBeNull()
    }
  })

  it('control: mismas facts/claims con fuente valida → rate > 0 (el cero es por admisibilidad)', () => {
    const { result } = evaluateWith(VALID_URLS)
    expect(result.supportedClaimRate).toBeGreaterThan(0)
    expect(result.claimSupports.some(cs => cs.supportType === 'DIRECTLY_SUPPORTED' || cs.supportType === 'PARTIALLY_SUPPORTED')).toBe(true)
  })

  it('mezcla: el claim que solo matchea la fuente reservada queda UNSUPPORTED', () => {
    // fact[1] (query optimizer) con fuente reservada; fact[0] (indexes) valida
    const { result } = evaluateWith([VALID_URLS[0], EXAMPLE_COM_URLS[1]])
    const claimIndexes = result.claimSupports.find(cs => cs.claimId.includes('claim-'))
    expect(claimIndexes).toBeDefined()
    const supports = result.claimSupports
    // El claim de indices (matchea fact[0] valida) recibe soporte:
    const supported = supports.filter(cs => cs.supportType === 'DIRECTLY_SUPPORTED' || cs.supportType === 'PARTIALLY_SUPPORTED')
    expect(supported.length).toBe(1)
    // El claim del optimizador (su unica fuente cercana es reservada) NO:
    const unsupported = supports.filter(cs => cs.supportType === 'UNSUPPORTED')
    expect(unsupported.length).toBe(supports.length - 1)
    // La fuente reservada jamas es referenciada por ningun claimSupport:
    expect(supports.every(cs => cs.evidenceId !== EXAMPLE_COM_URLS[1])).toBe(true)
    expect(result.abstentionCount).toBe(0)
  })
})

// -----------------------------------------------------------------------------
// 4. Referencia legitima conserva la evaluacion normal (sin regresion)
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — referencia legitima conserva la evaluacion normal', () => {
  it('patron del fixture positivo (URLs reales) → evaluacion sin cambios', () => {
    const { result } = evaluateWith(VALID_URLS)
    expect(result.evidenceItems.every(ev => ev.status !== 'INVALID_SOURCE')).toBe(true)
    expect(result.supportedClaimRate).toBeGreaterThan(0)
  })

  it('EvidenceItem literal SIN campo status (consumidores existentes) → comportamiento intacto', () => {
    // Los tests/consumidores preexistentes construyen items a mano sin status;
    // la ausencia del campo NO debe bloquear el soporte (compatibilidad).
    const literal: EvidenceItem = {
      evidenceId: 'ev-1',
      source: 'src',
      fact: FIXTURE_FACTS[0],
      keywords: ['database', 'indexes', 'provide', 'fast', 'lookups', 'selective', 'queries'],
    }
    const claims = extractClaims('lesson-sql-1', LESSON_CONTENT)
    const result = evaluateEvidenceGroundingSync({
      evidenceItems: [literal],
      claims,
      availableEvidenceIds: ['ev-1'],
      requiredEvidenceCoverage: 0.3,
    })
    expect(result.supportedClaimRate).toBeGreaterThan(0)
  })
})

// -----------------------------------------------------------------------------
// 5. Contrato V32-6 — umbral 50% intacto (solo se ASSERTA, no se modifica)
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — contrato V32-6 (umbral 50% intacto)', () => {
  it('rate 0.5 pasa exactamente en el umbral; 0.49 falla', () => {
    expect(checkClaimGrounding({ supportedClaimRate: 0.5 }).passed).toBe(true)
    expect(checkClaimGrounding({ supportedClaimRate: 0.49 }).passed).toBe(false)
  })
  it('sin grounding → BLOCKER fail-closed', () => {
    const check = checkClaimGrounding(undefined)
    expect(check.passed).toBe(false)
    expect(check.severity).toBe('BLOCKER')
  })
})

// -----------------------------------------------------------------------------
// 6. Integridad: FROZEN ×3 + guardas P22 + QualityChecks (hogar de V32-6)
// -----------------------------------------------------------------------------

describe('LOTE D1 T2 — FROZEN ×3, guardas P22 y QualityChecks intactos', () => {
  // F4B.4 R2 pin maintenance (authorized change, 2026-10-25): the three guard
  // routes were integrated with the CourseReleaseService (release.json is now
  // the authority; P22 fail-closed behavior preserved). FROZEN ×3 and
  // QualityChecks pins are UNCHANGED.
  const PINNED_SHA256: Record<string, string> = {
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
    'src/app/api/course/[id]/delivery/route.ts': 'd104312c1a7b0bb4b825b208ddda3898cab81365f7a778ab196a7790d233b9d2',
    'src/app/api/course/[id]/artifact/route.ts': '8ca802adf6c6ec993fda8abdd014e03b1ec1b726577b1e59918e88dc76f43773',
    'src/app/api/course/[id]/review/route.ts': '14d706111e3eb36291f4b59649a9b670bbb478ea0366618accf75ec24c282a6d',
    'src/lib/runtime/course/PremiumQualityGate.ts': 'f2e8a4cccdb6b35ef9ccfa9538f72b60ea8bad6d04e01fd74d0f3de699e3c4ca',
    'src/lib/runtime/course/AssessmentBuilder.ts': 'e1b8ca50b8e1f87c6fa6be20a9525c2ec1eaf10961618da3854fae4e5a65b8af',
    'src/lib/runtime/course/ResearchEngine.ts': 'ad59aee5570196214b807625317ca116478d8b45f2b5e05110a2619cb0637123',
    'src/lib/runtime/course/QualityChecks.ts': '7e2fd264efe9799531b88eedc4a915fbb94f7475fe474ff7c583cbb0275b78da',
  }

  it('byte-identicos al estado pineado (V32-6 y su umbral sin cambios)', () => {
    for (const [relPath, expected] of Object.entries(PINNED_SHA256)) {
      const absolute = path.join(process.cwd(), relPath)
      const hash = createHash('sha256').update(readFileSync(absolute)).digest('hex')
      expect(hash).toBe(expected)
    }
  })
})
