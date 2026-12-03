// =============================================================================
// AICF V3 — P3-B1 CORRECTION (review §3.A) — SAFE DOCKER EXECUTION TESTS
// =============================================================================
// recreateLiteLLMContainer() must invoke docker with execFileSync and a
// SEPARATE-STRING argv (never an interpolated command string, never a
// shell). These tests verify:
//
//   B1-D1  Argument construction WITH a .env file: --env-file and its path
//          are INDEPENDENT array elements (no shell re-interpretation is
//          even possible).
//   B1-D2  Argument construction WITHOUT .env: no --env-file argument at
//          all (behavior preserved from the pre-correction code).
//   B1-D3  Unauthorized recreate NEVER invokes docker (guard first): the
//          child_process mock records zero calls.
//   B1-D4  Authorized recreate invokes execFileSync (not execSync) with the
//          exact argv, cwd, timeout and encoding — and NO shell option.
//   B1-D5  Authorized recreate success path: stdout captured, health probe
//          mocked OK → healthy=true. (~10s settle wait is preserved from
//          the accepted implementation and is NOT modified by the
//          correction.)
//
// Hermetic (US$0): node:child_process is MOCKED (a canary execSync export
// fails the test if the builder ever regresses to it) — REAL DOCKER IS
// NEVER INVOKED; fetch is stubbed for the health probe; the filesystem
// only uses temporary directories.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as realChildProcess from 'node:child_process'
import * as realChildProcess from 'node:child_process'
import { PoolMutationBlockedError } from '@/lib/ai/PoolMutationGuard'

const TEST_TOKEN = 'p3b1-docker-test-token-c41d'

interface RecordedExecCall { executable: string; args: string[]; options: unknown }
const execCalls: RecordedExecCall[] = []
const execSyncCanaryCalls: unknown[] = []
let execMockMode: 'fail' | 'succeed' = 'fail'

// Mock BEFORE importing the module under test, so the builder's
// `import { execFileSync } from 'child_process'` binds to the mock.
// The execSync canary makes any regression to shell execution fail loudly.
//
// FIX (suite completa 2026-12-02, mandato 08 §7): mock.module() parchea el
// registro de modulos de bun para EL RESTO de la corrida (no se restaura al
// terminar este archivo). El mock parcial anterior solo exportaba
// execFileSync/execSync, por lo que CUALQUIER archivo posterior que importara
// spawn/spawnSync desde node:child_process moria con
// "Export named 'spawn' not found" (5 suites, ~99 tests, nunca corrian en la
// corrida completa: WP6-JobsApi, CourseProductionEngine, DeliveryOriginAndChain,
// TavilyBudgetLedger, WP7-E2E). Al hacer spread del modulo REAL y sobreescribir
// SOLO las dos funciones bajo prueba, el canary execSync se conserva integro y
// el resto de exports siguen resolviendo para los archivos posteriores.
mock.module('node:child_process', () => ({
  ...realChildProcess,
  execFileSync: (executable: string, args: string[], options: unknown) => {
    execCalls.push({ executable, args, options })
    if (execMockMode === 'succeed') return 'docker-compose-mock-stdout'
    throw new Error('SIMULATED-DOCKER-FAILURE (mock — real docker is never invoked in tests)')
  },
  execSync: (...a: unknown[]) => {
    execSyncCanaryCalls.push(a)
    throw new Error('execSync must NEVER be used by recreateLiteLLMContainer (review §3.A)')
  },
}))

const { buildDockerComposeRecreateArgs, recreateLiteLLMContainer } = await import('@/lib/ai/LiteLLMConfigBuilder')

describe('P3-B1 corrección §3.A — ejecución docker segura (execFileSync + argv, sin shell)', () => {
  const saved: Record<string, string | undefined> = {}
  const SAVED_FETCH = globalThis.fetch
  let fetchCalls: string[] = []
  let tmpDir: string

  beforeEach(() => {
    for (const k of ['AICF_POOL_MUTATION_AUTH', 'LITELLM_BASE_URL']) saved[k] = process.env[k]
    delete process.env.AICF_POOL_MUTATION_AUTH
    process.env.LITELLM_BASE_URL = 'http://litellm-p3b1-docker.test'
    fetchCalls = []
    execCalls.length = 0
    execSyncCanaryCalls.length = 0
    execMockMode = 'fail'
    globalThis.fetch = (async (url: string | URL | Request) => {
      fetchCalls.push(String(url))
      return new Response('OK', { status: 200 })
    }) as typeof fetch
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3b1-docker-args-'))
  })

  afterEach(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    globalThis.fetch = SAVED_FETCH
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('B1-D1: con .env los argumentos son un argv separado — --env-file y su ruta son elementos INDEPENDIENTES', () => {
    fs.writeFileSync(path.join(tmpDir, '.env'), '# test env file\n', 'utf-8')
    const args = buildDockerComposeRecreateArgs(tmpDir)
    expect(args).toEqual(['compose', '--env-file', path.join(tmpDir, '.env'), 'up', '-d', '--force-recreate', 'litellm'])
    // the env-file path is its OWN element (never concatenated into another
    // argument, never part of a command string)
    expect(args.indexOf('--env-file') + 1).toBe(args.indexOf(path.join(tmpDir, '.env')))
    // docker is NOT invoked at all by the pure arg builder
    expect(execCalls.length).toBe(0)
  })

  it('B1-D2: sin .env NO se pasa --env-file (comportamiento previo preservado)', () => {
    const args = buildDockerComposeRecreateArgs(tmpDir)
    expect(args).toEqual(['compose', 'up', '-d', '--force-recreate', 'litellm'])
    expect(args.includes('--env-file')).toBe(false)
    expect(execCalls.length).toBe(0)
  })

  it('B1-D3: recreate SIN autorización jamás invoca docker (el guard precede a cualquier efecto)', async () => {
    fs.writeFileSync(path.join(tmpDir, '.env'), '# test env file\n', 'utf-8')
    await expect(recreateLiteLLMContainer(tmpDir)).rejects.toBeInstanceOf(PoolMutationBlockedError)
    process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
    await expect(recreateLiteLLMContainer(tmpDir, { token: 'nope' })).rejects.toBeInstanceOf(PoolMutationBlockedError)
    expect(execCalls.length).toBe(0)      // docker NEVER invoked
    expect(fetchCalls.length).toBe(0)     // health probing never started
    delete process.env.AICF_POOL_MUTATION_AUTH
  })

  it('B1-D4: recreate AUTORIZADO invoca execFileSync (jamás execSync) con argv exacto, cwd, timeout y encoding — SIN opción shell', async () => {
    fs.writeFileSync(path.join(tmpDir, '.env'), '# test env file\n', 'utf-8')
    process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
    // Simulated docker failure → the wrapper error path runs (fast; the
    // settle/health loop is skipped), proving the invocation shape.
    await expect(recreateLiteLLMContainer(tmpDir, { token: TEST_TOKEN })).rejects.toThrow(/recreateLiteLLMContainer failed: SIMULATED-DOCKER-FAILURE/)
    delete process.env.AICF_POOL_MUTATION_AUTH

    expect(execCalls.length).toBe(1)
    const call = execCalls[0]
    expect(call.executable).toBe('docker')
    expect(call.args).toEqual(['compose', '--env-file', path.join(tmpDir, '.env'), 'up', '-d', '--force-recreate', 'litellm'])
    const options = call.options as { cwd?: string; timeout?: number; encoding?: string; shell?: unknown }
    expect(options.cwd).toBe(tmpDir)
    expect(options.timeout).toBe(60_000)
    expect(options.encoding).toBe('utf-8')
    expect('shell' in options && options.shell !== undefined).toBe(false) // NO shell option
    expect(execSyncCanaryCalls.length).toBe(0) // execSync (shell) never used
    expect(fetchCalls.length).toBe(0)          // failure path: no health probe
  })

  it('B1-D5: recreate AUTORIZADO con éxito captura stdout y sonda de salud OK → healthy=true (ruta permitida intacta)', async () => {
    fs.writeFileSync(path.join(tmpDir, '.env'), '# test env file\n', 'utf-8')
    process.env.AICF_POOL_MUTATION_AUTH = TEST_TOKEN
    execMockMode = 'succeed'
    try {
      const result = await recreateLiteLLMContainer(tmpDir, { token: TEST_TOKEN })
      expect(result.stdout).toBe('docker-compose-mock-stdout')
      expect(result.healthy).toBe(true)
      expect(execCalls.length).toBe(1)
      expect(execCalls[0].executable).toBe('docker')
      expect(execCalls[0].args).toEqual(['compose', '--env-file', path.join(tmpDir, '.env'), 'up', '-d', '--force-recreate', 'litellm'])
      expect(fetchCalls.length).toBe(1)
      expect(fetchCalls[0]).toBe('http://litellm-p3b1-docker.test/health/liveliness')
      expect(execSyncCanaryCalls.length).toBe(0)
    } finally {
      delete process.env.AICF_POOL_MUTATION_AUTH
      execMockMode = 'fail'
    }
  }, 30_000) // the accepted 10s settle wait is preserved → allow 30s for this test
})
