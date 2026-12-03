// =============================================================================
// RoutingApplyAuth.test.ts — FASE D (mandato 08 §6.1, DEF-8)
// =============================================================================
// /api/providers/routing/apply debe exigir autorización HTTP fail-closed para
// TODA solicitud (lectura incluida): 403 sin token, 403 con token inválido,
// 403 sin AICF_GENERATION_AUTH configurado, y éxito SOLO con token válido.
// =============================================================================
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { NextRequest } from 'next/server'

const AUTH = 'routing-apply-test-token-77e'

describe('FASE D — /api/providers/routing/apply: autorización HTTP fail-closed (DEF-8)', () => {
  const savedAuth = process.env.AICF_GENERATION_AUTH
  afterEach(() => { process.env.AICF_GENERATION_AUTH = savedAuth })
  beforeEach(() => { process.env.AICF_GENERATION_AUTH = AUTH })

  const req = (headers: Record<string, string> = {}): NextRequest =>
    new NextRequest('http://localhost:3000/api/providers/routing/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ useDiscovery: false }),
    })

  it('403 sin token de operador (lectura también protegida)', async () => {
    const { POST } = await import('@/app/api/providers/routing/apply/route')
    const res = await POST(req())
    expect(res.status).toBe(403)
    const body = (await res.json()) as { ok?: boolean; code?: string }
    expect(body.ok).toBe(false)
  })

  it('403 con token inválido', async () => {
    const { POST } = await import('@/app/api/providers/routing/apply/route')
    const res = await POST(req({ 'x-aicf-generation-auth': 'token-incorrecto' }))
    expect(res.status).toBe(403)
  })

  it('403 fail-closed con AICF_GENERATION_AUTH sin configurar', async () => {
    const { POST } = await import('@/app/api/providers/routing/apply/route')
    delete process.env.AICF_GENERATION_AUTH
    const res = await POST(req({ 'x-aicf-generation-auth': AUTH }))
    expect(res.status).toBe(403)
  })

  it('lectura autorizada con token válido: pasa el guard HTTP (400 sin proveedores es contrato, no auth)', async () => {
    const { POST } = await import('@/app/api/providers/routing/apply/route')
    const res = await POST(req({ 'x-aicf-generation-auth': AUTH }))
    const body = (await res.json()) as { ok?: boolean; error?: string }
    // Sin proveedores configurados el contrato es 400 'No configured providers'
    // — lo importante: NO es 403 (la autorización pasó).
    expect(res.status).not.toBe(403)
    expect([200, 400]).toContain(res.status)
    if (res.status === 400) expect(body.error).toContain('No configured providers')
  })

  it('mutación write=true sigue bloqueada por el PoolMutationGuard (409) aun con token HTTP válido', async () => {
    const { POST } = await import('@/app/api/providers/routing/apply/route')
    const res = await POST(new NextRequest('http://localhost:3000/api/providers/routing/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aicf-generation-auth': AUTH },
      body: JSON.stringify({ write: true }),
    }))
    expect([409, 403]).toContain(res.status)
    const body = (await res.json()) as { ok?: boolean }
    expect(body.ok).toBe(false)
  })
})
