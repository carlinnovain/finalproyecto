// AICF V3 — POST /api/providers/routing/apply (G7-RECONCILE V11 + R-28 + P3-B1)
import { NextResponse } from 'next/server'
import { logger } from '@/lib/ai/logger'
import { buildDeployments, buildDeploymentsFromDiscovered, buildLiteLLMYaml, writeRoutingYamlToDisk, recreateLiteLLMContainer } from '@/lib/ai/LiteLLMConfigBuilder'
import { getProviderRecords, getAdminOverrides } from '@/lib/ai/ProviderRegistry'
import { getCachedDiscovery } from '@/lib/ai/ModelDiscoveryService'
import { evaluatePoolMutation, POOL_MUTATION_HEADER } from '@/lib/ai/PoolMutationGuard'
import { checkGenerationAuthFromHeaders } from '@/lib/ai/GenerationAuthGuard'

export const runtime = 'nodejs'; export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<NextResponse> {
  // FASE D (mandato 08 §6.1 — DEF-8): autorización HTTP fail-closed para TODA
  // la ruta (antes solo las mutaciones tenían guard; la lectura quedaba
  // abierta). Es un endpoint de administrador del operador: sin token válido
  // → 403, sin AICF_GENERATION_AUTH configurado → 403 fail-closed. El guard
  // se IMPORTA (no se modifica ningún archivo protegido).
  const httpDenial = checkGenerationAuthFromHeaders(request.headers, 'providers/routing/apply')
  if (httpDenial) {
    return NextResponse.json({ ok: false, error: httpDenial.reason, code: httpDenial.code }, { status: httpDenial.status })
  }
  let body: any = {}; try { body = await request.json() } catch {}
  const { useDiscovery = true, write = false, recreate = false, syncViaAdminApi = false } = body
  // P3-B1: the caller's mutation token travels in a dedicated header; it is
  // only ever forwarded to the guard (never logged, never echoed).
  const mutationAuth = { token: request.headers.get(POOL_MUTATION_HEADER), source: 'routing/apply' }

  // ===========================================================================
  // R-28 — FAIL-CLOSED WRITE GUARD (AICF-R28-CLOSURE-001; semantics unchanged)
  // ===========================================================================
  // LiteLLMConfigBuilder.buildLiteLLMYaml() does NOT emit the F2 telemetry
  // callbacks (litellm_settings.callbacks) and diverges from the ACTIVE
  // litellm-config.yaml (routing_strategy, allowed_fails, cooldown_time,
  // fallbacks). A write=true request would overwrite the file with that
  // output and SILENTLY remove/degrade the running F2 configuration.
  //
  // The write is therefore rejected EXPLICITLY and BEFORE any side effect:
  // no file is written or overwritten, no backup is taken, the LiteLLM
  // container is not recreated, and no mutating admin API is invoked.
  //
  // Semantics (unchanged from the accepted R28-CLOSURE delivery):
  //   - Trigger: `if (write)` — the SAME truthiness the legacy write path
  //     used, so every value that would have written (true, "true", 1, …)
  //     is blocked. This is not authentication and cannot be bypassed with
  //     headers or credentials.
  //   - Preserved: requests without a truthy `write` keep their exact
  //     previous read behavior (dry-run build, 400 on no configured
  //     providers).
  //   - Reactivation: requires the builder-alignment task, proven callback
  //     preservation, and explicit operator authorization — see
  //     docs/R28-WRITE-GUARD.md.
  //
  // P3-B1: the policy now lives in the common PoolMutationGuard (single
  // guard, no parallel implementation) and is ALSO enforced inside
  // writeRoutingYamlToDisk, closing the programmatic bypass (P3A-GAP-006,
  // vía 7). The 409 code and message below are byte-identical to R28.
  // ===========================================================================
  if (write) {
    const d = evaluatePoolMutation('routing_yaml_write', mutationAuth)
    return NextResponse.json({ ok: false, code: d.code, error: d.reason }, { status: d.status })
  }

  // ===========================================================================
  // P3-B1 — COMMON GUARD FOR THE REMAINING MUTATION BYPASSES (§3.2)
  // ===========================================================================
  // P3A-GAP-006 vía 2/3: `recreate` and `syncViaAdminApi` used to execute
  // with write=false and NO authorization:
  //   - recreate forces `docker compose up -d --force-recreate litellm`;
  //   - syncViaAdminApi applies builder-derived deployments to the proxy DB
  //     (/model/new + /model/delete) — a WRITE regardless of write=false.
  // Both are now authorized by the common guard BEFORE any side effect
  // (§3.2(5)/§3.2(6)): all requested mutations are evaluated up front, so
  // an unauthorized request never reaches the provider gate, the build, or
  // any effect. `write=false` is never interpreted as authorization.
  // ===========================================================================
  if (recreate) {
    const d = evaluatePoolMutation('litellm_container_recreate', mutationAuth)
    if (!d.allowed) return NextResponse.json({ ok: false, code: d.code, error: d.reason }, { status: d.status })
  }
  if (syncViaAdminApi) {
    const d = evaluatePoolMutation('proxy_db_sync_deployments', mutationAuth)
    if (!d.allowed) return NextResponse.json({ ok: false, code: d.code, error: d.reason }, { status: d.status })
  }

  try {
    // P3-B2 (P3A-GAP-012): the builders now receive the admin overrides so
    // an operator override (setProviderEnabled/setProviderPriority) is
    // reflected in the generated config; catalog defaults remain the
    // fallback when no override exists.
    const adminOverrides = getAdminOverrides()
    const configuredProviderIds = getProviderRecords().filter(r => r.configured).map(r => r.id)
    if (!configuredProviderIds.length) return NextResponse.json({ ok: false, error: 'No configured providers' }, { status: 400 })
    let deployments, discoverySource
    if (useDiscovery) {
      const cached = getCachedDiscovery()
      const dm: Record<string, any[]> = {}
      for (const [pid, r] of Object.entries(cached)) if (r.ok && r.models.length) dm[pid] = r.models.map(m => ({ modelId: m.modelId, inferredCapabilities: m.inferredCapabilities, status: m.status ?? 'AVAILABLE' }))
      const has = Object.keys(dm).length > 0; deployments = has ? buildDeploymentsFromDiscovered(configuredProviderIds, dm, adminOverrides) : buildDeployments(configuredProviderIds, adminOverrides); discoverySource = has ? 'real' : 'bootstrap'
    } else { deployments = buildDeployments(configuredProviderIds, adminOverrides); discoverySource = 'bootstrap' }
    const yaml = buildLiteLLMYaml(deployments)
    const result: any = { ok: true, deploymentCount: deployments.length, discoverySource }
    // P3-B1: write is unreachable here (R-28 above) but the lib function
    // still self-guards; recreate/sync receive the caller's auth context.
    if (write) { const r = await writeRoutingYamlToDisk(yaml, undefined, mutationAuth); result.written = r.written; result.backup = r.backup }
    if (recreate) { try { const r = await recreateLiteLLMContainer(undefined, mutationAuth); result.healthy = r.healthy } catch (e) { result.recreateError = e instanceof Error ? e.message : String(e) } }
    if (syncViaAdminApi) { try { const { getLiteLLMAdminClient } = await import('@/lib/ai/LiteLLMAdminClient'); result.syncResult = await getLiteLLMAdminClient().syncDeployments(deployments.map(d => ({ modelName: 'aicf-default', model: d.model, apiKeyEnvVar: d.apiKeyEnvVar })), mutationAuth) } catch (e) { result.syncError = e instanceof Error ? e.message : String(e) } }
    return NextResponse.json(result)
  } catch (e) { return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
}
