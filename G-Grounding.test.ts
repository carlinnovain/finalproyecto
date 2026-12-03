// =============================================================================
// AICF V3 — LOTE F1 — G-Grounding: extracción atómica + TF-IDF + negación
// =============================================================================
// Batería determinista (SIN LLM) que demuestra los comportamientos exigidos:
//
// Bloque 3 — 6 casos etiquetados (línea base congelada PRE-cambio vs POST):
//
// | Caso | Claim (resumen)                        | Evidencia           | Esperado            | PRE-F1                  | POST-F1            | FP/FN        |
// |------|----------------------------------------|---------------------|---------------------|-------------------------|--------------------|--------------|
// | C1   | La SBS exige AES-256 y TLS 1.2         | sbs.gob.pe (E1)     | SUPPORTED           | PARTIALLY 0.5           | PARTIALLY 0.5      | —            |
// | C2   | La SBS exige auditorías trimestrales   | sbs.gob.pe (E1)     | NO soportado        | UNSUPPORTED 0.07        | UNSUPPORTED 0.08   | —            |
// | C3   | registro datos REQUIERE consentimiento | mincul.gob.pe (E5: "no requiere") | NO soportado | PARTIALLY 0.6 (¡FP!) | ABSTAIN 0.67 (conflicto polaridad) | FP corregido |
// | C4a  | Kubernetes requiere RBAC (positivo)    | kubernetes.io (E6)  | SUPPORTED           | DIRECTLY 0.7            | PARTIALLY 0.63     | —            |
// | C4b  | Kubernetes NO requiere RBAC (negativo) | kubernetes.io (E6)  | ABSTAIN             | ABSTAIN 0.7             | ABSTAIN 0.63       | —            |
// | C5   | monitoreo continuo garantiza...        | example.com (E4)    | UNSUPPORTED (D1)    | UNSUPPORTED NO_CANDIDATES | ídem             | —            |
// | C6   | banca/seguros exigen proteger clientes | sbs.gob.pe (E1)     | zona gris ABSTAIN   | ABSTAIN 0.43            | ABSTAIN 0.33       | —            |
// | C7   | claim largo (problema V32-6)           | sbs.gob.pe (E1)     | SUPPORTED           | ABSTAIN 0.48 (¡FN!)     | DIRECTLY 0.96 (TF-IDF) | FN corregido |
// | EXT  | extracción de lección española         | —                   | ≥4 claims atómicos  | 0 claims (¡recall 0%!)  | 6 claims atómicos  | FN corregido |
//
// FP = falso positivo (caso negativo clasificado como soportado): 0 post-F1.
// FN = falso negativo (caso soportado no detectado): 0 post-F1.
// Nota de honestidad: el C6 inicial ("...deben proteger los datos con cifrado
// adecuado") resultó genuinamente PARCIALMENTE respaldado por E1 al inspeccionar
// la matriz (el TF-IDF lo expuso); se sustituyó por un caso cuya afirmación no
// está sostenida por el pasaje (controles de acceso ∉ E1).
//
// Bloque 4 — comportamientos: extracción atómica (G7-G12), TF-IDF cosine con
// piso Jaccard (G13-G14), negación con alcance (G3/G4/G15/G16), umbrales
// intactos (G17), FROZEN ×3 + QualityChecks (hogar de V32-6=0.5) intactos (G18).
// =============================================================================

import { describe, it, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  extractKeywords,
  extractClaims,
  extractEvidenceItems,
  evaluateEvidenceGroundingSync,
  isReservedOrInvalidSource,
  type EvidenceItem,
  type ContentClaim,
} from '../EvidenceGrounding'

// -----------------------------------------------------------------------------
// Corpus compartido — idéntico al usado para congelar la línea base (Bloque 3)
// -----------------------------------------------------------------------------
const research = {
  keyFacts: [
    'La Superintendencia de Banca y Seguros exige cifrado AES-256 y TLS 1.2 para proteger los datos de los clientes en los sistemas financieros.',
    'Los reguladores financieros deben verificar la identidad de los clientes mediante autenticación multifactor antes de autorizar transacciones de alto riesgo.',
    'La firma electrónica avanzada requiere un certificado digital emitido por una autoridad certificadora acreditada.',
    'El monitoreo continuo garantiza la disponibilidad del servicio en todo momento.',
    'El registro de datos personales no requiere consentimiento expreso cuando existe obligación legal.',
    'Kubernetes requiere RBAC para restringir permisos de los usuarios en los clústeres de producción.',
  ],
  sources: [
    { url: 'https://www.sbs.gob.pe/norma-ciberseguridad' },
    { url: 'https://www.bcb.gob.bo/norma-mfa' },
    { url: 'https://uncitral.un.org/es/texts/firma-electronica' },
    { url: 'https://example.com/norma-01' },
    { url: 'https://www.mincul.gob.pe/proteccion-datos' },
    { url: 'https://kubernetes.io/docs/concepts/security/rbac/' },
  ],
}
const evidenceItems = extractEvidenceItems(research)
const availableEvidenceIds = evidenceItems.map(e => e.evidenceId)

const mkClaim = (id: string, text: string): ContentClaim => ({
  claimId: id, lessonId: 'les-F1', text, keywords: extractKeywords(text),
})

function detect(claim: ContentClaim) {
  const r = evaluateEvidenceGroundingSync({
    evidenceItems, claims: [claim], availableEvidenceIds, requiredEvidenceCoverage: 0.3,
  })
  return r.claimSupports[0]
}

const isSupported = (t: string) => t === 'DIRECTLY_SUPPORTED' || t === 'PARTIALLY_SUPPORTED'

// =============================================================================
// Bloque 3 — 6 casos etiquetados
// =============================================================================
describe('LOTE F1 — Bloque 3: casos etiquetados (conocidos pre-cambio)', () => {
  it('G-1. RESPALDADO: claim español con verbo conjugado y acentos → SUPPORTED', () => {
    const cs = detect(mkClaim('C1', 'La SBS exige cifrado AES-256 y TLS 1.2 en los sistemas financieros.'))
    expect(isSupported(cs.supportType)).toBe(true)
    expect(cs.matchScore).toBeGreaterThanOrEqual(0.5)
    expect(cs.evidenceId).toBe('https://www.sbs.gob.pe/norma-ciberseguridad')
  })

  it('G-2. RELACIONADO PERO NO RESPALDADO: comparte tema (SBS, exige) pero el pasaje no lo sostiene → UNSUPPORTED', () => {
    // Coincidencia léxica ≠ respaldo: la evidencia trata de cifrado, no de auditorías.
    const cs = detect(mkClaim('C2', 'La SBS exige auditorías trimestrales en todas las entidades financieras.'))
    expect(isSupported(cs.supportType)).toBe(false)
    expect(cs.matchScore).toBeLessThan(0.2)
  })

  it('G-3. CONTRADICTORIO: la evidencia dice "no requiere" y el claim afirma lo contrario → ABSTAIN (pre-F1 era FALSO POSITIVO 0.6)', () => {
    const cs = detect(mkClaim('C3', 'El registro de datos personales requiere consentimiento expreso en todos los casos.'))
    expect(isSupported(cs.supportType)).toBe(false)
    expect(cs.supportType).toBe('ABSTAIN')
    expect(cs.matchScore).toBeGreaterThanOrEqual(0.5) // el score es alto; la POLARIDAD lo bloquea
    expect(cs.evidenceId).toBe('https://www.mincul.gob.pe/proteccion-datos')
  })

  it('G-4. NEGACIÓN: par que solo difiere en polaridad — positivo soportado, negativo ABSTAIN', () => {
    const pos = detect(mkClaim('C4a', 'Kubernetes requiere RBAC para restringir permisos en producción.'))
    const neg = detect(mkClaim('C4b', 'Kubernetes no requiere RBAC para restringir permisos en producción.'))
    expect(isSupported(pos.supportType)).toBe(true)
    expect(isSupported(neg.supportType)).toBe(false)
    expect(neg.supportType).toBe('ABSTAIN')
    expect(neg.evidenceId).toBe(pos.evidenceId) // misma evidencia, polaridad opuesta
  })

  it('G-5. FUENTE INVÁLIDA: example.com → INVALID_SOURCE (D1) y sin candidatos → UNSUPPORTED', () => {
    expect(isReservedOrInvalidSource('https://example.com/norma-01')).toBe(true)
    const invalid = evidenceItems.find(e => e.evidenceId === 'https://example.com/norma-01')
    expect(invalid?.status).toBe('INVALID_SOURCE')
    const cs = detect(mkClaim('C5', 'El monitoreo continuo garantiza la disponibilidad del servicio en todo momento.'))
    expect(cs.supportType).toBe('UNSUPPORTED')
    expect(cs.assessmentMethod).toBe('NO_CANDIDATES')
    expect(cs.evidenceId).toBeNull()
  })

  it('G-6. AMBIGUO/INSUFICIENTE: solapamiento parcial sin respaldo del pasaje → zona gris ABSTAIN', () => {
    // E1 habla de cifrado; el claim afirma "controles de acceso" — no sostenido.
    const cs = detect(mkClaim('C6', 'La banca y los seguros exigen proteger a los clientes con controles de acceso.'))
    expect(cs.supportType).toBe('ABSTAIN')
    expect(cs.matchScore).toBeGreaterThanOrEqual(0.2)
    expect(cs.matchScore).toBeLessThan(0.5)
  })
})

// =============================================================================
// Bloque 4.1 — Extracción atómica
// =============================================================================
describe('LOTE F1 — Bloque 4.1: extracción atómica de claims', () => {
  it('G-7. 3 oraciones → 3 claims atómicos (no 1 mega-párrafo)', () => {
    const content = 'Los agentes de IA requieren supervisión de un adulto. Las plataformas educativas deben validar la edad de los usuarios. La SBS exige cifrado AES-256 en sistemas financieros.'
    const claims = extractClaims('les-atom', content)
    expect(claims.length).toBe(3)
    expect(claims.map(c => c.text)).toEqual([
      'Los agentes de IA requieren supervisión de un adulto.',
      'Las plataformas educativas deben validar la edad de los usuarios.',
      'La SBS exige cifrado AES-256 en sistemas financieros.',
    ])
    for (const c of claims) {
      expect(c.text.length).toBeLessThanOrEqual(120) // atómico, no sección completa
      expect(c.keywords.length).toBeGreaterThan(0)
    }
  })

  it('G-8. Headings (##) descartados', () => {
    const claims = extractClaims('les-h', '## Los sistemas requieren cifrado\n### Los bancos deben verificar')
    expect(claims.length).toBe(0)
  })

  it('G-9. Listas (-, *, 1.) descartadas — aunque contengan verbos', () => {
    const claims = extractClaims('les-l', '- Los sistemas requieren cifrado\n* Los bancos deben verificar clientes\n1. La SBS exige auditorías')
    expect(claims.length).toBe(0)
  })

  it('G-10. Bloques de código (```...```) descartados', () => {
    const content = '```python\n# the system requires authentication\nagent = Agent(model="glm-4")\n```\nLa SBS exige cifrado AES-256 en sistemas financieros.'
    const claims = extractClaims('les-code', content)
    expect(claims.length).toBe(1)
    expect(claims[0].text).toContain('La SBS exige cifrado')
  })

  it('G-11. Verbos españoles conjugados → claim válido; definición/etiqueta sin verbo → no claim', () => {
    expect(extractClaims('les-v1', 'La SBS requiere cifrado.').length).toBe(1)
    expect(extractClaims('les-v2', 'Los bancos deben verificar a los clientes.').length).toBe(1)
    expect(extractClaims('les-v3', 'Los reguladores exigen controles. Las fintechs necesitan licencia.').length).toBe(2)
    // Punto seguido de minúscula → NO hay split (conservador): una sola oración
    expect(extractClaims('les-v3b', 'Los reguladores exigen controles y las fintechs necesitan licencia.').length).toBe(1)
    expect(extractClaims('les-v4', 'Los agentes pueden usar bloques visuales.').length).toBe(1)
    // Sin verbo de afirmación (inglés o español) → no es claim verificable
    expect(extractClaims('les-v5', 'El contexto es importante para esta lección.').length).toBe(0)
    expect(extractClaims('les-v6', 'Ejemplo 1: Crea un agente que responde preguntas.').length).toBe(0)
  })

  it('G-12. Bounds de longitud: <12 chars y >1500 chars descartados', () => {
    expect(extractClaims('les-s', 'SBS exige.').length).toBe(0) // 10 chars
    const long = 'La SBS exige ' + 'cumplimiento normativo muy estricto '.repeat(45) + 'siempre.'
    expect(long.length).toBeGreaterThan(1500)
    expect(extractClaims('les-long', long).length).toBe(0)
  })
})

// =============================================================================
// Bloque 4.2 — Matching determinista (TF-IDF cosine como señal, no entailment)
// =============================================================================
describe('LOTE F1 — Bloque 4.2: TF-IDF cosine con piso Jaccard', () => {
  it('G-13. TF-IDF: claim largo con núcleo respaldado → DIRECTLY_SUPPORTED (pre-F1: ABSTAIN 0.48 — el problema V32-6)', () => {
    const text = 'En el contexto de la banca digital moderna y la transformación tecnológica de las entidades supervisadas, la Superintendencia de Banca y Seguros exige cifrado AES-256 y TLS 1.2 para proteger los datos de los clientes, según las normas vigentes aplicables a los sistemas financieros del mercado.'
    const claim = mkClaim('C7', text)
    expect(claim.keywords.length).toBeGreaterThanOrEqual(12) // claim largo → TF-IDF aplica
    const cs = detect(claim)
    expect(cs.supportType).toBe('DIRECTLY_SUPPORTED')
    expect(cs.matchScore).toBeGreaterThanOrEqual(0.5)
  })

  it('G-14. Fallback Jaccard: corpus de 1 sola evidencia (<2 → sin IDF significativo) → match exacto DIRECTLY', () => {
    const fact = 'Kubernetes requiere RBAC para restringir permisos de los usuarios en los clústeres de producción.'
    const single = extractEvidenceItems({ keyFacts: [fact], sources: [{ url: 'https://kubernetes.io/docs/concepts/security/rbac/' }] })
    expect(single.length).toBe(1)
    const r = evaluateEvidenceGroundingSync({
      evidenceItems: single,
      claims: [mkClaim('C14', fact)],
      availableEvidenceIds: single.map(e => e.evidenceId),
      requiredEvidenceCoverage: 0.3,
    })
    expect(r.claimSupports[0].supportType).toBe('DIRECTLY_SUPPORTED')
    expect(r.claimSupports[0].matchScore).toBeGreaterThanOrEqual(0.7)
  })

  it('G-15. Acuerdo de polaridad: claim y evidencia AMBOS negativos → el soporte NO se bloquea (solo el conflicto bloquea)', () => {
    const fact = 'El sistema no requiere configuración manual durante la instalación.'
    const single = extractEvidenceItems({ keyFacts: [fact], sources: [{ url: 'https://docs.example.org/' }] })
    // ojo: docs.example.org es dominio reservado → usar dominio real
    const singleAdmissible = extractEvidenceItems({ keyFacts: [fact], sources: [{ url: 'https://kubernetes.io/docs/setup/' }] })
    expect(singleAdmissible.length).toBe(1)
    const r = evaluateEvidenceGroundingSync({
      evidenceItems: singleAdmissible,
      claims: [mkClaim('C15', 'El sistema no requiere configuración manual.')],
      availableEvidenceIds: singleAdmissible.map(e => e.evidenceId),
      requiredEvidenceCoverage: 0.3,
    })
    expect(isSupported(r.claimSupports[0].supportType)).toBe(true)
  })
})

// =============================================================================
// Bloque 4.3/4.4 — Negación con alcance y umbrales
// =============================================================================
describe('LOTE F1 — Bloque 4.3/4.4: negación con alcance; umbrales intactos', () => {
  it('G-16. Doble negación ambigua ("no ... nunca") con score alto → ABSTAIN (la incertidumbre no es soporte)', () => {
    const cs = detect(mkClaim('C16', 'El consentimiento no se requiere nunca para el uso de datos personales públicos.'))
    // E5: "El registro de datos personales no requiere consentimiento expreso..." —
    // el claim tiene 2 marcadores (no + nunca) → AMBIGUO → fail-closed.
    expect(isSupported(cs.supportType)).toBe(false)
    expect(cs.supportType).toBe('ABSTAIN')
  })

  it('G-17. Zona gris [0.2, 0.5) → ABSTAIN (GRAY_ZONE_LOW=0.2 y SUPPORT_THRESHOLD=0.5 sin cambios)', () => {
    // C6 (G-6) cae en 0.33: ni UNSUPPORTED (<0.2) ni soportado (>=0.5) → ABSTAIN.
    const cs = detect(mkClaim('C6', 'La banca y los seguros exigen proteger a los clientes con controles de acceso.'))
    expect(cs.supportType).toBe('ABSTAIN')
    expect(cs.matchScore).toBeGreaterThanOrEqual(0.2)
    expect(cs.matchScore).toBeLessThan(0.5)
    // El umbral V32-6 (0.5) vive en QualityChecks.ts — su byte-identidad se
    // verifica en G-18 (cualquier cambio al 0.5 alteraría el hash).
  })

  it('G-18. FROZEN ×3 + QualityChecks.ts (hogar de V32-6) byte-idénticos', () => {
    const sha256 = (p: string) =>
      createHash('sha256').update(readFileSync(join(__dirname, '..', p), 'utf-8')).digest('hex')
    expect(sha256('ResearchEngine.ts')).toBe('ad59aee5570196214b807625317ca116478d8b45f2b5e05110a2619cb0637123')
    expect(sha256('AssessmentBuilder.ts')).toBe('e1b8ca50b8e1f87c6fa6be20a9525c2ec1eaf10961618da3854fae4e5a65b8af')
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
    expect(sha256('PremiumQualityGate.ts')).toBe('f2e8a4cccdb6b35ef9ccfa9538f72b60ea8bad6d04e01fd74d0f3de699e3c4ca')
    expect(sha256('QualityChecks.ts')).toBe('7e2fd264efe9799531b88eedc4a915fbb94f7475fe474ff7c583cbb0275b78da')
  })
})
