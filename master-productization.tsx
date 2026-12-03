'use client'

// =============================================================================
// AICF V3 — FASE 25D — Master Productization section (INTEGRATED)
// =============================================================================
// Surfaces the new additive modules for end-to-end course auditing:
//   1. Course Blueprint Engine — auto module/lesson recommendation
//   2. Premium Rubric 16 — 16-dim 0-100 scoring with hard gates
//   3. Commercial Readiness — separate from premium, market-aware
//   4. Pricing Recommendation Engine — country-aware pricing
//   5. HTML5 Learner Delivery Package — modern learner app + validation
//
// Additive: does NOT replace QA, Generate, or Studio sections. Surfaces the
// NEW tools so the user can audit a course end-to-end with the master
// productization rubric.
//
// No greenwashing — every score is backed by observable evidence.
// =============================================================================

import * as React from 'react'
import {
  AlertCircle,
  Boxes,
  CheckCircle2,
  DollarSign,
  Eye,
  FileCode,
  Globe2,
  Loader2,
  MapPin,
  Package,
  RefreshCw,
  Sparkles,
  Target,
  Trophy,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { ProvidersResponse } from './types'
import {
  EmptyState,
  LoadingLine,
  SourceLink,
  StatCard,
} from './utils'

// -----------------------------------------------------------------------------
// Local types — mirror the API contracts (no cross-file dependency)
// -----------------------------------------------------------------------------
interface CourseBlueprint {
  blueprintId: string
  generatedAt: string
  inputs: {
    topic: string
    audience: string
    level: 'beginner' | 'intermediate' | 'advanced' | 'expert'
    country: string
    language: string
    interactivityLevel?: string
    capstone?: string
  }
  outcome: string
  competencies: string[]
  recommendedStructure: {
    modules: number
    lessonsPerModule: number
    totalLessons: number
    activitiesPerModule: number
    totalActivities: number
    assessmentsPerModule: number
    totalAssessments: number
    interactionsPerModule: number
    totalInteractions: number
    hasCapstone: boolean
    hasDiagnostic: boolean
    hasFinalAssessment: boolean
    estimatedLearnerTimeMinutes: number
    practiceTimeMinutes: number
    assessmentTimeMinutes: number
    totalTimeMinutes: number
  }
  reasoning: string[]
  knownRisks: string[]
  priceRangeHint: {
    currency: string
    low: number
    target: number
    premium: number
    confidence: 'low' | 'medium' | 'high'
  }
  premiumTarget: string
}

interface BlueprintResponse {
  ok: boolean
  blueprint?: CourseBlueprint
  error?: string
}

interface HardGate16 {
  id: string
  label: string
  passed: boolean
  status: 'PASS' | 'WARNING' | 'FAIL' | 'NOT_TESTED'
  reason: string
}

interface PremiumScoreDimension16 {
  id: string
  label: string
  weight: number
  score: number
  weightedScore: number
  status: 'PASS' | 'WARNING' | 'FAIL' | 'NOT_TESTED'
  evidence: string
  issues: string[]
}

interface PremiumRubric16Result {
  courseId: string
  generatedAt: string
  tier: string
  totalScore: number
  dimensions: PremiumScoreDimension16[]
  hardGates: HardGate16[]
  hardGateBlockers: string[]
  decision: string
  evidence: string
  inputUnchanged: boolean
}

interface Premium16Response {
  ok: boolean
  result?: PremiumRubric16Result
  error?: string
}

interface CommercialReadinessResult {
  courseId: string
  generatedAt: string
  tier: string
  totalScore: number
  dimensions: PremiumScoreDimension16[]
  evidence: string
  marketValidationStatus: 'NOT_VALIDATED' | 'PARTIALLY_VALIDATED' | 'VALIDATED'
  inputUnchanged: boolean
}

interface CommercialReadinessResponse {
  ok: boolean
  result?: CommercialReadinessResult
  error?: string
}

interface PricingRecommendation {
  pricingId: string
  generatedAt: string
  country: string
  currency: { code: string; symbol: string; formatLocale: string }
  suggestedLow: number
  suggestedTarget: number
  suggestedPremium: number
  reasoning: string[]
  comparableReferences: Array<{
    name: string
    range: string
    source: string
    confidence: 'low' | 'medium' | 'high'
  }>
  confidence: 'low' | 'medium' | 'high'
  notes: string[]
  inputUnchanged: boolean
}

interface PricingResponse {
  ok: boolean
  recommendation?: PricingRecommendation
  error?: string
}

interface DeliveryValidationResult {
  overallStatus: 'PASS' | 'WARNING' | 'FAIL'
  checks: Array<{
    id: string
    label: string
    status: 'PASS' | 'WARNING' | 'FAIL'
    detail: string
  }>
  inputUnchanged: boolean
}

interface DeliveryPackageInfo {
  packageRef: string
  files: string[]
  validation: DeliveryValidationResult
  inputUnchanged: boolean
}

interface DeliveryPackageResponse {
  ok: boolean
  package?: DeliveryPackageInfo
  error?: string
}

// F2C-REPAIR (2026-12-02) — contrato del BFF read-only: estado del paquete
// SIN reconstruirlo (el rebuild es solo POST explícito del operador).
interface DeliveryStatusResponse {
  ok: boolean
  built?: boolean
  package?: DeliveryPackageInfo
  hint?: string
  error?: string
}

// -----------------------------------------------------------------------------
// Tone helpers — NO indigo/blue. emerald/amber/red/slate only.
// -----------------------------------------------------------------------------
const TIER_TONE: Record<string, 'emerald' | 'amber' | 'red' | 'slate'> = {
  NOT_READY: 'red',
  DEVELOPMENT_REVIEW: 'amber',
  QUALITY_REVIEW: 'amber',
  PREMIUM_CANDIDATE: 'emerald',
  PREMIUM_HIGH_CONFIDENCE: 'emerald',
  NOT_COMMERCIAL: 'red',
  PACKAGING: 'amber',
  COMMERCIAL_READY: 'emerald',
  COMMERCIAL_HIGH_CONFIDENCE: 'emerald',
}

const GATE_STATUS_TONE: Record<string, 'emerald' | 'amber' | 'red' | 'slate'> = {
  PASS: 'emerald',
  WARNING: 'amber',
  FAIL: 'red',
  NOT_TESTED: 'slate',
}

function tierTone(tier: string | undefined) {
  if (!tier) return 'slate' as const
  return TIER_TONE[tier] ?? ('slate' as const)
}

function gateTone(status: string | undefined) {
  if (!status) return 'slate' as const
  return GATE_STATUS_TONE[status] ?? ('slate' as const)
}

function gateBadgeClass(status: string) {
  if (status === 'PASS') return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
  if (status === 'WARNING') return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
  if (status === 'FAIL') return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
  return 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300'
}

// -----------------------------------------------------------------------------
// Main section
// -----------------------------------------------------------------------------
export function MasterProductizationSection({
  courseId,
  providers,
  onCourseIdChange,
}: {
  courseId: string | null
  providers: ProvidersResponse | null
  onCourseIdChange: (id: string) => void
}) {
  const [inputId, setInputId] = React.useState<string>(courseId ?? '')
  React.useEffect(() => {
    setInputId(courseId ?? '')
  }, [courseId])

  const handleSwitch = () => {
    const trimmed = inputId.trim()
    if (!trimmed) return
    onCourseIdChange(trimmed)
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Boxes className="w-5 h-5 text-emerald-600" />
            Master Productization
          </CardTitle>
          <CardDescription>
            Surfaces the new additive modules: Blueprint Engine, Premium Rubric 16,
            Commercial Readiness, Pricing Recommendation, HTML5 Delivery Package,
            and Extended Country Catalog (54 countries). No greenwashing — every
            score is backed by observable evidence.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[16rem] space-y-2">
              <Label htmlFor="mp-course-input" className="text-xs text-slate-500 dark:text-slate-400">
                Course ID
              </Label>
              <Input
                id="mp-course-input"
                value={inputId}
                onChange={(e) => setInputId(e.target.value)}
                placeholder="e.g. course-mug4zhpq-sqaj"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSwitch()
                }}
              />
            </div>
            <Button
              onClick={handleSwitch}
              disabled={!inputId.trim() || inputId.trim() === courseId}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <MapPin className="w-4 h-4 mr-1" />
              Switch
            </Button>
            {providers && (
              <span className="text-xs text-slate-500 dark:text-slate-400 ml-1">
                {providers.anyHealthy
                  ? 'At least one provider is healthy.'
                  : 'No healthy provider — generation not available, but audit still works.'}
              </span>
            )}
          </div>
          {courseId && (
            <div className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              Active course: <span className="font-mono break-all">{courseId}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {!courseId ? (
        <Card>
          <CardHeader>
            <CardTitle>Master Productization</CardTitle>
            <CardDescription>
              Enter a course ID above to evaluate it with all the new tools.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <EmptyState tone="amber" title="No active course" />
          </CardContent>
        </Card>
      ) : (
        <MasterTabs courseId={courseId} />
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Tabs: blueprint | premium16 | commercial | pricing | delivery
// -----------------------------------------------------------------------------
function MasterTabs({ courseId }: { courseId: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Boxes className="w-5 h-5 text-emerald-600" />
          Master Productization Tools
        </CardTitle>
        <CardDescription>
          Course ID: <span className="font-mono break-all">{courseId}</span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="blueprint" className="w-full">
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="blueprint">Blueprint</TabsTrigger>
            <TabsTrigger value="premium16">Premium 16</TabsTrigger>
            <TabsTrigger value="commercial">Commercial</TabsTrigger>
            <TabsTrigger value="pricing">Pricing</TabsTrigger>
            <TabsTrigger value="delivery">Delivery</TabsTrigger>
          </TabsList>

          <TabsContent value="blueprint" className="space-y-3 mt-3">
            <BlueprintPanel />
          </TabsContent>

          <TabsContent value="premium16" className="space-y-3 mt-3">
            <Premium16Panel courseId={courseId} />
          </TabsContent>

          <TabsContent value="commercial" className="space-y-3 mt-3">
            <CommercialPanel courseId={courseId} />
          </TabsContent>

          <TabsContent value="pricing" className="space-y-3 mt-3">
            <PricingPanel courseId={courseId} />
          </TabsContent>

          <TabsContent value="delivery" className="space-y-3 mt-3">
            <DeliveryPanel courseId={courseId} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}

// -----------------------------------------------------------------------------
// Blueprint Panel
// -----------------------------------------------------------------------------
function BlueprintPanel() {
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [blueprint, setBlueprint] = React.useState<CourseBlueprint | null>(null)

  const [topic, setTopic] = React.useState('Cloud Security Architecture for Senior Backend Engineers')
  const [audience, setAudience] = React.useState('senior backend engineers')
  const [level, setLevel] = React.useState<'beginner' | 'intermediate' | 'advanced' | 'expert'>('advanced')
  const [country, setCountry] = React.useState('pe')
  const [language, setLanguage] = React.useState('es')
  const [interactivity, setInteractivity] = React.useState<'AUTO' | 'STANDARD' | 'HIGH' | 'EXPERT'>('AUTO')
  const [capstone, setCapstone] = React.useState<'AUTO' | 'YES' | 'NO'>('AUTO')

  const handleGenerate = async () => {
    setLoading(true)
    setError(null)
    setBlueprint(null)
    try {
      const params = new URLSearchParams({
        topic, audience, level, country, language,
        interactivityLevel: interactivity, capstone,
      })
      const res = await fetch(`/api/course/blueprint?${params.toString()}`, { cache: 'no-store' })
      const json: BlueprintResponse = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setBlueprint(json.blueprint ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  React.useEffect(() => {
    handleGenerate()
  }, [])

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
        <div className="text-sm font-medium mb-2">Blueprint Inputs</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="bp-topic">Topic</Label>
            <Input id="bp-topic" value={topic} onChange={(e) => setTopic(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-audience">Audience</Label>
            <Input id="bp-audience" value={audience} onChange={(e) => setAudience(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-level">Level</Label>
            <Select value={level} onValueChange={(v: any) => setLevel(v)}>
              <SelectTrigger id="bp-level"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="beginner">Beginner</SelectItem>
                <SelectItem value="intermediate">Intermediate</SelectItem>
                <SelectItem value="advanced">Advanced</SelectItem>
                <SelectItem value="expert">Expert</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-country">Country</Label>
            <Input id="bp-country" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="e.g. pe, mx, us, jp" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-lang">Language</Label>
            <Select value={language} onValueChange={setLanguage}>
              <SelectTrigger id="bp-lang"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="es">Spanish (es)</SelectItem>
                <SelectItem value="en">English (en)</SelectItem>
                <SelectItem value="pt">Portuguese (pt)</SelectItem>
                <SelectItem value="ja">Japanese (ja)</SelectItem>
                <SelectItem value="de">German (de)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-inter">Interactivity</Label>
            <Select value={interactivity} onValueChange={(v: any) => setInteractivity(v)}>
              <SelectTrigger id="bp-inter"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="AUTO">AUTO</SelectItem>
                <SelectItem value="STANDARD">STANDARD</SelectItem>
                <SelectItem value="HIGH">HIGH</SelectItem>
                <SelectItem value="EXPERT">EXPERT</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bp-cap">Capstone</Label>
            <Select value={capstone} onValueChange={(v: any) => setCapstone(v)}>
              <SelectTrigger id="bp-cap"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="AUTO">AUTO</SelectItem>
                <SelectItem value="YES">YES</SelectItem>
                <SelectItem value="NO">NO</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button onClick={handleGenerate} disabled={loading || !topic.trim()} size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white">
            {loading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Sparkles className="w-4 h-4 mr-1" />}
            Generate Blueprint
          </Button>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            <SourceLink href="/api/course/blueprint" label="GET" />
          </span>
        </div>
      </div>

      {loading && !blueprint && <LoadingLine label="Generating blueprint…" />}

      {error && (
        <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
          <div className="text-sm font-medium text-red-700 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Error
          </div>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300 break-words">{error}</p>
        </div>
      )}

      {blueprint && <BlueprintDisplay blueprint={blueprint} />}
    </div>
  )
}

function BlueprintDisplay({ blueprint }: { blueprint: CourseBlueprint }) {
  const s = blueprint.recommendedStructure
  return (
    <div className="space-y-4">
      <div className="p-3 rounded-md border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900">
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
          blueprintId: {blueprint.blueprintId}
        </div>
        <div className="mt-2 text-sm font-medium">Course Outcome</div>
        <p className="text-sm mt-1">{blueprint.outcome}</p>
      </div>

      {blueprint.competencies.length > 0 && (
        <div>
          <div className="text-sm font-medium mb-1">Competencies</div>
          <ul className="text-xs space-y-1 list-disc list-inside">
            {blueprint.competencies.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </div>
      )}

      <div>
        <div className="text-sm font-medium mb-2">Recommended Structure</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          <StatCard icon={<Boxes className="w-4 h-4" />} label="Modules" value={`${s.modules}`} tone="emerald" />
          <StatCard icon={<FileCode className="w-4 h-4" />} label="Lessons / module" value={`${s.lessonsPerModule}`} tone="emerald" />
          <StatCard icon={<FileCode className="w-4 h-4" />} label="Total lessons" value={`${s.totalLessons}`} tone="emerald" />
          <StatCard icon={<Target className="w-4 h-4" />} label="Activities" value={`${s.totalActivities}`} tone="slate" />
          <StatCard icon={<CheckCircle2 className="w-4 h-4" />} label="Assessments" value={`${s.totalAssessments}`} tone="slate" />
          <StatCard icon={<Sparkles className="w-4 h-4" />} label="Interactions" value={`${s.totalInteractions}`} tone="slate" />
          <StatCard icon={<Trophy className="w-4 h-4" />} label="Capstone" value={s.hasCapstone ? 'YES' : 'NO'} tone={s.hasCapstone ? 'emerald' : 'slate'} />
          <StatCard icon={<Target className="w-4 h-4" />} label="Final Assessment" value={s.hasFinalAssessment ? 'YES' : 'NO'} tone="emerald" />
          <StatCard icon={<DollarSign className="w-4 h-4" />} label="Total time (min)" value={`${s.totalTimeMinutes}`} tone="slate" />
          <StatCard icon={<Globe2 className="w-4 h-4" />} label="Practice time" value={`${s.practiceTimeMinutes}`} tone="slate" />
        </div>
      </div>

      {blueprint.reasoning.length > 0 && (
        <div>
          <div className="text-sm font-medium mb-1">Reasoning</div>
          <ul className="text-xs space-y-1 list-disc list-inside text-slate-600 dark:text-slate-400">
            {blueprint.reasoning.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        </div>
      )}

      {blueprint.knownRisks.length > 0 && (
        <div className="p-3 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900">
          <div className="text-sm font-medium text-amber-700 dark:text-amber-400 mb-1">Known Risks</div>
          <ul className="text-xs space-y-1 list-disc list-inside text-amber-800 dark:text-amber-300">
            {blueprint.knownRisks.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        </div>
      )}

      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
        <div className="text-sm font-medium mb-2">Price Range Hint</div>
        <div className="grid grid-cols-3 gap-3">
          <StatCard icon={<DollarSign className="w-4 h-4" />} label="Low" value={`${blueprint.priceRangeHint.low} ${blueprint.priceRangeHint.currency}`} tone="slate" />
          <StatCard icon={<DollarSign className="w-4 h-4" />} label="Target" value={`${blueprint.priceRangeHint.target} ${blueprint.priceRangeHint.currency}`} tone="emerald" />
          <StatCard icon={<DollarSign className="w-4 h-4" />} label="Premium" value={`${blueprint.priceRangeHint.premium} ${blueprint.priceRangeHint.currency}`} tone="emerald" />
        </div>
        <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Confidence: <span className="font-mono">{blueprint.priceRangeHint.confidence}</span> ·
          Premium target: <span className="font-mono">{blueprint.premiumTarget}</span>
        </div>
      </div>
    </div>
  )
}

// -----------------------------------------------------------------------------
// Premium 16 Panel
// -----------------------------------------------------------------------------
function Premium16Panel({ courseId }: { courseId: string }) {
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<PremiumRubric16Result | null>(null)

  const fetch16 = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/course/${courseId}/premium16`, { cache: 'no-store' })
      const json: Premium16Response = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setResult(json.result ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [courseId])

  React.useEffect(() => { fetch16() }, [fetch16])

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button onClick={fetch16} disabled={loading} size="sm" variant="outline">
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
        <SourceLink href={`/api/course/${courseId}/premium16`} label="GET" />
      </div>

      {loading && !result && <LoadingLine label="Evaluating premium rubric 16…" />}

      {error && (
        <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
          <div className="text-sm font-medium text-red-700 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Error
          </div>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300 break-words">{error}</p>
        </div>
      )}

      {result && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard icon={<Trophy className="w-4 h-4" />} label="Total Score" value={`${result.totalScore}`} tone={tierTone(result.tier)} />
            <StatCard icon={<Boxes className="w-4 h-4" />} label="Tier" value={result.tier} tone={tierTone(result.tier)} />
            <StatCard icon={<CheckCircle2 className="w-4 h-4" />} label="Decision" value={result.decision} tone={tierTone(result.tier)} />
            <StatCard icon={<AlertCircle className="w-4 h-4" />} label="Hard Gate Blockers" value={`${result.hardGateBlockers.length}`} tone={result.hardGateBlockers.length > 0 ? 'red' : 'emerald'} />
          </div>

          {result.hardGateBlockers.length > 0 && (
            <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
              <div className="text-xs font-medium text-red-700 dark:text-red-400">Hard Gate Blockers</div>
              <ul className="mt-1 text-xs space-y-1 list-disc list-inside text-red-800 dark:text-red-300">
                {result.hardGateBlockers.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </div>
          )}

          <div>
            <div className="text-sm font-medium mb-2">Hard Gates</div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-md">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Gate</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.hardGates.map((g) => (
                    <TableRow key={g.id}>
                      <TableCell className="font-mono text-xs">{g.label}</TableCell>
                      <TableCell>
                        <Badge className={`text-xs ${gateBadgeClass(g.status)}`}>{g.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">{g.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          <div>
            <div className="text-sm font-medium mb-2">16 Dimensions</div>
            <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
              {result.dimensions.map((d) => (
                <div key={d.id} className="p-2 rounded-md border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium">{d.label}</div>
                    <div className="text-xs font-mono">{d.score}/100 · weight {d.weight} → +{d.weightedScore}</div>
                  </div>
                  <Progress value={d.score} className="h-1.5 mt-1 bg-emerald-100" />
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{d.evidence}</div>
                  {d.issues.length > 0 && (
                    <ul className="mt-1 text-xs space-y-0.5 list-disc list-inside text-amber-700 dark:text-amber-400">
                      {d.issues.map((iss, i) => <li key={i}>{iss}</li>)}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>

          {result.evidence && (
            <div className="text-xs text-slate-500 dark:text-slate-400 italic">
              {result.evidence}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Commercial Panel
// -----------------------------------------------------------------------------
function CommercialPanel({ courseId }: { courseId: string }) {
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<CommercialReadinessResult | null>(null)

  const fetchCommercial = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/course/${courseId}/commercial-readiness`, { cache: 'no-store' })
      const json: CommercialReadinessResponse = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setResult(json.result ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [courseId])

  React.useEffect(() => { fetchCommercial() }, [fetchCommercial])

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button onClick={fetchCommercial} disabled={loading} size="sm" variant="outline">
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
        <SourceLink href={`/api/course/${courseId}/commercial-readiness`} label="GET" />
      </div>

      {loading && !result && <LoadingLine label="Evaluating commercial readiness…" />}

      {error && (
        <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
          <div className="text-sm font-medium text-red-700 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Error
          </div>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300 break-words">{error}</p>
        </div>
      )}

      {result && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard icon={<DollarSign className="w-4 h-4" />} label="Commercial Score" value={`${result.totalScore}`} tone={tierTone(result.tier)} />
            <StatCard icon={<Boxes className="w-4 h-4" />} label="Tier" value={result.tier} tone={tierTone(result.tier)} />
            <StatCard icon={<Globe2 className="w-4 h-4" />} label="Market Validation" value={result.marketValidationStatus} tone={result.marketValidationStatus === 'NOT_VALIDATED' ? 'amber' : 'emerald'} />
            <StatCard icon={<CheckCircle2 className="w-4 h-4" />} label="inputUnchanged" value={result.inputUnchanged ? 'true' : 'false'} tone={result.inputUnchanged ? 'emerald' : 'red'} />
          </div>

          {result.marketValidationStatus === 'NOT_VALIDATED' && (
            <div className="p-3 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900">
              <div className="text-xs font-medium text-amber-700 dark:text-amber-400">
                Market validation is NOT_VALIDATED
              </div>
              <div className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                Market validation requires external empirical evidence (pilot sales,
                surveys, conversion data). It is never auto-declared.
              </div>
            </div>
          )}

          <div>
            <div className="text-sm font-medium mb-2">Commercial Dimensions (9)</div>
            <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
              {result.dimensions.map((d) => (
                <div key={d.id} className="p-2 rounded-md border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium">{d.label}</div>
                    <div className="text-xs font-mono">{d.score}/100 · weight {d.weight} → +{d.weightedScore}</div>
                  </div>
                  <Progress value={d.score} className="h-1.5 mt-1 bg-emerald-100" />
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{d.evidence}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Pricing Panel
// -----------------------------------------------------------------------------
function PricingPanel({ courseId }: { courseId: string }) {
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<PricingRecommendation | null>(null)

  const [audience, setAudience] = React.useState('senior backend engineers')
  const [level, setLevel] = React.useState<'beginner' | 'intermediate' | 'advanced' | 'expert'>('advanced')
  const [niche, setNiche] = React.useState<'mass' | 'professional' | 'specialized' | 'rare'>('professional')
  const [support, setSupport] = React.useState<'community' | 'email' | 'live' | 'mentor'>('email')
  const [hasCapstone, setHasCapstone] = React.useState(true)
  const [hasCert, setHasCert] = React.useState(false)
  const [premiumScore, setPremiumScore] = React.useState(80)
  const [corporate, setCorporate] = React.useState<'individual' | 'corporate' | 'both'>('individual')

  const fetchPricing = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({
        audience, level, niche, supportLevel: support,
        hasCapstone: String(hasCapstone), hasCertification: String(hasCert),
        premiumScore: String(premiumScore), corporateVsIndividual: corporate,
      })
      const res = await fetch(`/api/course/${courseId}/pricing?${params.toString()}`, { cache: 'no-store' })
      const json: PricingResponse = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setResult(json.recommendation ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [courseId, audience, level, niche, support, hasCapstone, hasCert, premiumScore, corporate])

  React.useEffect(() => { fetchPricing() }, [fetchPricing])

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800">
        <div className="text-sm font-medium mb-2">Pricing Inputs</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="pr-audience">Audience</Label>
            <Input id="pr-audience" value={audience} onChange={(e) => setAudience(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-level">Level</Label>
            <Select value={level} onValueChange={(v: any) => setLevel(v)}>
              <SelectTrigger id="pr-level"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="beginner">Beginner</SelectItem>
                <SelectItem value="intermediate">Intermediate</SelectItem>
                <SelectItem value="advanced">Advanced</SelectItem>
                <SelectItem value="expert">Expert</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-niche">Niche</Label>
            <Select value={niche} onValueChange={(v: any) => setNiche(v)}>
              <SelectTrigger id="pr-niche"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mass">mass</SelectItem>
                <SelectItem value="professional">professional</SelectItem>
                <SelectItem value="specialized">specialized</SelectItem>
                <SelectItem value="rare">rare</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-support">Support Level</Label>
            <Select value={support} onValueChange={(v: any) => setSupport(v)}>
              <SelectTrigger id="pr-support"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="community">community</SelectItem>
                <SelectItem value="email">email</SelectItem>
                <SelectItem value="live">live</SelectItem>
                <SelectItem value="mentor">mentor</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-capstone">Capstone</Label>
            <Select value={hasCapstone ? 'yes' : 'no'} onValueChange={(v) => setHasCapstone(v === 'yes')}>
              <SelectTrigger id="pr-capstone"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="yes">Yes</SelectItem>
                <SelectItem value="no">No</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-cert">Certification</Label>
            <Select value={hasCert ? 'yes' : 'no'} onValueChange={(v) => setHasCert(v === 'yes')}>
              <SelectTrigger id="pr-cert"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="yes">Yes</SelectItem>
                <SelectItem value="no">No</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-score">Premium Score</Label>
            <Input id="pr-score" type="number" min={0} max={100} value={premiumScore} onChange={(e) => setPremiumScore(Number(e.target.value))} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pr-corp">Corporate vs Individual</Label>
            <Select value={corporate} onValueChange={(v: any) => setCorporate(v)}>
              <SelectTrigger id="pr-corp"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="individual">individual</SelectItem>
                <SelectItem value="corporate">corporate</SelectItem>
                <SelectItem value="both">both</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button onClick={fetchPricing} disabled={loading} size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white">
            <RefreshCw className="w-4 h-4 mr-1" /> Recompute
          </Button>
          <SourceLink href={`/api/course/${courseId}/pricing`} label="GET" />
        </div>
      </div>

      {loading && !result && <LoadingLine label="Computing pricing…" />}

      {error && (
        <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
          <div className="text-sm font-medium text-red-700 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Error
          </div>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300 break-words">{error}</p>
        </div>
      )}

      {result && (
        <div className="space-y-4">
          <div className="p-3 rounded-md border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900">
            <div className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
              pricingId: {result.pricingId}
            </div>
            <div className="mt-2 grid grid-cols-3 gap-3">
              <StatCard icon={<DollarSign className="w-4 h-4" />} label="Low" value={`${result.currency.symbol} ${result.suggestedLow}`} tone="slate" />
              <StatCard icon={<DollarSign className="w-4 h-4" />} label="Target" value={`${result.currency.symbol} ${result.suggestedTarget}`} tone="emerald" />
              <StatCard icon={<DollarSign className="w-4 h-4" />} label="Premium" value={`${result.currency.symbol} ${result.suggestedPremium}`} tone="emerald" />
            </div>
            <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Country: <span className="font-mono">{result.country}</span> ·
              Currency: <span className="font-mono">{result.currency.code} ({result.currency.formatLocale})</span> ·
              Confidence: <span className="font-mono">{result.confidence}</span>
            </div>
          </div>

          {result.reasoning.length > 0 && (
            <div>
              <div className="text-sm font-medium mb-1">Reasoning</div>
              <ul className="text-xs space-y-1 list-disc list-inside text-slate-600 dark:text-slate-400 max-h-40 overflow-y-auto">
                {result.reasoning.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            </div>
          )}

          {result.comparableReferences.length > 0 && (
            <div>
              <div className="text-sm font-medium mb-1">Comparable References</div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-md">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Range</TableHead>
                      <TableHead>Confidence</TableHead>
                      <TableHead>Source</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.comparableReferences.map((r, i) => (
                      <TableRow key={i}>
                        <TableCell className="text-xs">{r.name}</TableCell>
                        <TableCell className="text-xs font-mono">{r.range}</TableCell>
                        <TableCell>
                          <Badge className="text-xs bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300">{r.confidence}</Badge>
                        </TableCell>
                        <TableCell className="text-xs font-mono break-all">{r.source}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}

          {result.notes.length > 0 && (
            <div className="p-3 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900">
              <div className="text-xs font-medium text-amber-700 dark:text-amber-400">Notes</div>
              <ul className="mt-1 text-xs space-y-1 list-disc list-inside text-amber-800 dark:text-amber-300">
                {result.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Delivery Panel
// -----------------------------------------------------------------------------
// F2C-REPAIR (2026-12-02): el panel YA NO dispara rebuilds al cargar. El
// antiguo GET /api/course/[id]/delivery era un escritor encubierto (rm+rebuild
// de delivery/ al montar el panel); ahora el estado se lee por el BFF
// READ-ONLY (/api/bff/delivery/[courseId], sesión del dashboard) y el rebuild
// es una acción EXPLÍCITA del operador (botón Build/Rebuild → POST del BFF,
// que exige sesión generation-capable tras login). El viewer del estudiante
// sirve el paquete real via /delivery/preview (read-only, nunca reconstruye).

/**
 * Viewer del estudiante: el paquete HTML5 se incrusta EXACTAMENTE como la ruta
 * /delivery/preview lo documenta — iframe con sandbox="allow-scripts" SIN
 * allow-same-origin (el contenido del curso NO puede tocar el almacenamiento,
 * cookies o DOM del dashboard); la respuesta lleva CSP estricta.
 * Exportado para la prueba de integración de la interfaz (render real).
 */
export function DeliveryViewer({ courseId }: { courseId: string }) {
  // FASE C (mandato 08 §5) — Puente del recorrido de respuesta corta: el
  // player vive en un iframe sandboxed (CSP estricta, sin red); NO puede
  // llamar a la API. El player envía la respuesta por postMessage, este
  // componente la reenvía al BFF autenticado (sesión del operador) y devuelve
  // el veredicto del juez REAL al iframe por postMessage. CSP intacta.
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)

  React.useEffect(() => {
    const onMessage = async (ev: MessageEvent): Promise<void> => {
      const data = ev.data as { type?: string; messageId?: string; assessmentId?: string; answer?: string } | null
      if (!data || data.type !== 'aicf:sa-submit' || !data.messageId || !data.assessmentId) return
      let verdict: unknown = null
      try {
        const res = await fetch(`/api/bff/delivery/${encodeURIComponent(courseId)}/short-answer/judge`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ assessmentId: data.assessmentId, answer: data.answer ?? '' }),
        })
        const body = (await res.json()) as { ok?: boolean; verdict?: unknown }
        if (res.ok && body.ok) verdict = body.verdict ?? null
      } catch {
        verdict = null
      }
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'aicf:sa-verdict', messageId: data.messageId, verdict },
        '*',
      )
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [courseId])

  return (
    <div>
      <div className="text-sm font-medium mb-2 flex items-center gap-2">
        <Eye className="w-4 h-4" />
        Vista del estudiante (preview del paquete HTML5)
      </div>
      <iframe
        ref={iframeRef}
        src={`/api/course/${courseId}/delivery/preview`}
        title={`Vista previa del curso del estudiante — ${courseId}`}
        sandbox="allow-scripts"
        loading="lazy"
        className="w-full h-[560px] rounded-md border border-slate-200 dark:border-slate-800 bg-white"
      />
      <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        El marco anterior renderiza <span className="font-mono">delivery/index.html</span> (SPA autocontenida:
        lecciones, quiz interactivo y progreso) en un sandbox aislado, sin acceso al dashboard ni a la red — es
        la misma experiencia HTML navegable que recibirá el estudiante.
      </div>
    </div>
  )
}

/**
 * Contenido del panel Delivery con paquete construido (stats + checks + files
 * + viewer). Componente PRESENTACIONAL puro (props → markup), exportado para
 * la prueba de integración de la interfaz: renderiza EXACTAMENTE lo que el
 * operador ve cuando existe un paquete, incluido el viewer del estudiante.
 */
export function DeliveryPackageDetails({ courseId, pkg }: { courseId: string; pkg: DeliveryPackageInfo }) {
  return (
    <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard icon={<Package className="w-4 h-4" />} label="Files" value={`${pkg.files.length}`} tone="emerald" />
            <StatCard icon={<CheckCircle2 className="w-4 h-4" />} label="Validation" value={pkg.validation.overallStatus} tone={pkg.validation.overallStatus === 'PASS' ? 'emerald' : pkg.validation.overallStatus === 'WARNING' ? 'amber' : 'red'} />
            <StatCard icon={<AlertCircle className="w-4 h-4" />} label="Failed Checks" value={`${pkg.validation.checks.filter((c) => c.status === 'FAIL').length}`} tone={pkg.validation.checks.filter((c) => c.status === 'FAIL').length > 0 ? 'red' : 'emerald'} />
            <StatCard icon={<CheckCircle2 className="w-4 h-4" />} label="inputUnchanged" value={pkg.inputUnchanged ? 'true' : 'false'} tone={pkg.inputUnchanged ? 'emerald' : 'red'} />
          </div>

          <div>
            <div className="text-sm font-medium mb-2">Validation Checks (10)</div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-md">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Check</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pkg.validation.checks.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-mono text-xs">{c.label}</TableCell>
                      <TableCell>
                        <Badge className={`text-xs ${gateBadgeClass(c.status)}`}>{c.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">{c.detail}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          <div>
            <div className="text-sm font-medium mb-2">Package Files</div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-md max-h-72 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pkg.files.map((f, i) => (
                    <TableRow key={i}>
                      <TableCell className="font-mono text-xs break-all">{f}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Package ref: <span className="font-mono">{pkg.packageRef}</span>
              {' · '}Open the package directly at <span className="font-mono">{pkg.packageRef}/index.html</span> via the local file system.
            </div>
          </div>

          <DeliveryViewer courseId={courseId} />
        </div>
  )
}

function DeliveryPanel({ courseId }: { courseId: string }) {
  const [loading, setLoading] = React.useState(false)
  const [building, setBuilding] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [pkg, setPkg] = React.useState<DeliveryPackageInfo | null>(null)
  const [notBuilt, setNotBuilt] = React.useState(false)

  // READ-ONLY: estado actual del paquete via BFF (nunca reconstruye).
  const fetchStatus = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/bff/delivery/${courseId}`, { cache: 'no-store' })
      const json: DeliveryStatusResponse = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setNotBuilt(json.built !== true)
      setPkg(json.package ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [courseId])

  // WRITER explícito: rebuild del paquete (POST del BFF; sesión
  // generation-capable requerida — el servidor decide, fail-closed).
  const buildPackage = React.useCallback(async () => {
    setBuilding(true)
    setError(null)
    try {
      const res = await fetch(`/api/bff/delivery/${courseId}`, { method: 'POST' })
      const json: DeliveryPackageResponse = await res.json()
      if (!res.ok || !json.ok) {
        setError(json.error ?? `HTTP ${res.status}`)
        return
      }
      setNotBuilt(false)
      setPkg(json.package ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBuilding(false)
    }
  }, [courseId])

  React.useEffect(() => { fetchStatus() }, [fetchStatus])

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button onClick={fetchStatus} disabled={loading || building} size="sm" variant="outline">
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
        <Button onClick={buildPackage} disabled={loading || building} size="sm">
          <Package className="w-4 h-4 mr-1" /> {building ? 'Building…' : notBuilt ? 'Build package' : 'Rebuild package'}
        </Button>
        <SourceLink href={`/api/bff/delivery/${courseId}`} label="BFF" />
      </div>

      {loading && !pkg && !notBuilt && <LoadingLine label="Loading delivery package status…" />}
      {building && <LoadingLine label="Building HTML5 learner package…" />}

      {error && (
        <div className="p-3 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-900">
          <div className="text-sm font-medium text-red-700 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Error
          </div>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300 break-words">{error}</p>
        </div>
      )}

      {!loading && !pkg && !error && notBuilt && (
        <EmptyState
          icon={<Package className="w-8 h-8" />}
          title="No delivery package built"
          description="El paquete HTML5 del estudiante aún no se ha construido para este curso. Use Build package (requiere sesión de operador con login) para generarlo; la carga del panel nunca reconstruye por sí misma."
        />
      )}

      {pkg && <DeliveryPackageDetails courseId={courseId} pkg={pkg} />}
    </div>
  )
}
