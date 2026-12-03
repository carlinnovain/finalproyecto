// =============================================================================
// FASE C (mandato 08 §5) — BFF: POST /api/bff/delivery/[courseId]/short-answer/judge
// =============================================================================
// Puente autenticado del dashboard para el recorrido del estudiante de
// respuesta corta. El player (iframe sandboxed, CSP estricta, sin red) envía
// la respuesta por postMessage al dashboard; el dashboard llama ESTA ruta con
// su sesión HttpOnly; la ruta reenvía IN-PROCESS a la ruta real del juez
// (directa, con token del operador inyectado server-side) y devuelve el
// veredicto. El token nunca viaja al navegador.
//
// Gates (idénticos al rebuild del BFF delivery): Origin allowlist + sesión
// generation-capable (la evaluación con juez es una operación de IA del
// operador; la sesión bootstrap NO basta).
// =============================================================================
import { NextRequest, NextResponse } from 'next/server'
import { logger } from '@/lib/ai/logger'
import { checkOrigin, resolveSession } from '@/app/api/bff/_shared/auth'

// Rechazos locales (idénticos a los de /api/bff/delivery/[courseId]): los
// helpers del _shared son privados; se replican byte-a-byte para no tocar
// archivos compartidos.
function bffOriginRejection(): NextResponse {
  return NextResponse.json(
    {
      error: 'Forbidden: Origin not allowed.',
      code: 'BFF_ORIGIN_NOT_ALLOWED',
      hint: 'El dashboard se sirve desde el propio origen loopback.',
    },
    { status: 403 },
  )
}
function bffSessionRejection(setCookie: string): NextResponse {
  return NextResponse.json(
    {
      error: 'Session required: inicia sesión como operador.',
      code: 'BFF_SESSION_REQUIRED',
      hint: 'POST /api/bff/session {operatorToken} para obtener la cookie HttpOnly.',
    },
    { status: 401, headers: { 'set-cookie': setCookie } },
  )
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ courseId: string }> },
): Promise<Response> {
  const reqLogger = logger.child({ endpoint: '/api/bff/delivery/[courseId]/short-answer/judge', method: 'POST' })

  if (!checkOrigin(request)) {
    reqLogger.warn({ code: 'BFF_ORIGIN_NOT_ALLOWED' }, 'BFF SA judge: rejected (origin)')
    return bffOriginRejection()
  }
  const session = resolveSession(request)
  if (session.kind === 'invalid') {
    reqLogger.warn({ code: 'BFF_SESSION_INVALID' }, 'BFF SA judge: session invalid')
    return bffSessionRejection(session.setCookie)
  }
  if (session.session.generationCapable !== true) {
    reqLogger.warn({ code: 'BFF_LOGIN_REQUIRED' }, 'BFF SA judge: session not generation-capable')
    return NextResponse.json(
      {
        error: 'Operator login required: this session is not generation-capable.',
        code: 'BFF_LOGIN_REQUIRED',
        hint: 'Inicie sesión con el token del operador en /api/bff/session (POST {operatorToken}).',
      },
      { status: 401 },
    )
  }

  const { courseId } = await params
  const generationAuth = process.env.AICF_GENERATION_AUTH ?? ''

  const rawBody = await request.arrayBuffer()
  const headers = new Headers()
  const contentType = request.headers.get('content-type')
  if (contentType) headers.set('content-type', contentType)
  headers.set('x-aicf-generation-auth', generationAuth)

  const forwarded = new NextRequest(
    new URL(`/api/course/${encodeURIComponent(courseId)}/delivery/short-answer/judge`, request.url),
    { method: 'POST', headers, body: rawBody.byteLength > 0 ? rawBody : undefined },
  )

  let upstream: Response
  try {
    const target = await import('@/app/api/course/[id]/delivery/short-answer/judge/route')
    if (typeof target.POST !== 'function') throw new Error('judge route does not export POST')
    upstream = await target.POST(forwarded, { params: Promise.resolve({ id: courseId }) })
  } catch (err) {
    reqLogger.error({ code: 'BFF_UPSTREAM_FAILURE', err: String(err) }, 'BFF SA judge: upstream failed')
    return NextResponse.json(
      { ok: false, error: 'Bad gateway: the judge route failed to run.', code: 'BFF_UPSTREAM_FAILURE' },
      { status: 502 },
    )
  }

  const respBody = await upstream.text()
  const outHeaders: Record<string, string> = { 'content-type': 'application/json' }
  if (session.setCookie) outHeaders['set-cookie'] = session.setCookie
  return new NextResponse(respBody, { status: upstream.status, headers: outHeaders })
}
