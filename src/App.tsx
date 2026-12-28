import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  Compass,
  Download,
  FileCheck2,
  Gauge,
  Layers3,
  ListFilter,
  Map as MapIcon,
  MapPin,
  Menu,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react'
import WardMap from './components/WardMap'
import { DEMO_AREAS, DEMO_REPORTS, INITIAL_MISSIONS, type Area, type Channel, type IssueType, type Mission, type MissionOutcome, type MissionType, type Report } from './data/demo'
import { evaluate, findDuplicateGroups, getEvidence, rankAreas, scoreAreas, type DuplicateGroup, type EvaluationMetrics, type ScoredArea } from './lib/analysis'

type Page = 'overview' | 'reports' | 'missions' | 'evaluation'
type MapMode = 'volume' | 'need'
type StoredState = { areas: Area[]; reports?: Report[]; missions: Mission[]; reviewed?: Record<string, boolean>; source?: string; allowScenarioAdmin?: boolean }
type ScenarioResponse = StoredState & { reports: Report[]; reviewed: Record<string, boolean>; source: string; updatedAt?: string | null; allowScenarioAdmin?: boolean }
type ApiStatus = 'connecting' | 'connected' | 'offline'
type AnalysisResponse = {
  topK: number
  scoredAreas: ScoredArea[]
  duplicateGroups: DuplicateGroup[]
  spatialClusters: { id: string; areaIds: string[]; areaNames: string[]; reportCount: number; issueTypes: IssueType[]; method: string; distanceUnit: string }[]
  rankings: { reportsOnly: string[]; nagrikLens: string[] }
  metrics: EvaluationMetrics
}
type ClassificationResult = { category: IssueType; confidence: number; alternatives: { category: IssueType; confidence: number }[]; model: string; trainingNote: string }

const STORAGE_KEY = 'nagriklens-round2-demo-v1'
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')
const IMPORT_TOP_KEYS = new Set(['schemaVersion', 'source', 'areas', 'reports', 'missions', 'reviewed', 'updatedAt', 'allowScenarioAdmin'])
const IMPORT_AREA_KEYS = new Set(['id', 'code', 'name', 'row', 'col', 'reportingAccess', 'marketPressure', 'assetRisk', 'rainExposure', 'fieldSignal', 'osmCoverage', 'groundTruth', 'latitude', 'longitude'])
const IMPORT_REPORT_KEYS = new Set(['id', 'areaId', 'category', 'text', 'daysAgo', 'severity', 'channel', 'duplicateTruthGroup', 'latitude', 'longitude'])
const IMPORT_MISSION_KEYS = new Set(['id', 'areaId', 'missionType', 'issueType', 'status', 'outcome', 'assignedTo', 'createdLabel', 'note', 'priority', 'resolutionConfirmed', 'resolutionNote', 'pointsAwarded', 'badges'])

function assertAllowedKeys(rows: unknown[], allowed: Set<string>, section: string) {
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${section}[${index}] must be an object`)
    const unknown = Object.keys(row).filter((key) => !allowed.has(key))
    if (unknown.length) throw new Error(`${section}[${index}] has unsupported fields: ${unknown.join(', ')}. Map only approved, non-identifiable data.`)
  })
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  const isJson = response.headers.get('content-type')?.includes('application/json') ?? false
  const payload = isJson ? await response.json().catch(() => ({})) : {}
  if (!response.ok) throw new Error(payload.detail ?? `Request failed (${response.status})`)
  if (!isJson) throw new Error('API did not return JSON. Check the Vercel API URL setting.')
  return payload as T
}

function readStored(): StoredState | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value ? (JSON.parse(value) as StoredState) : null
  } catch {
    return null
  }
}

function issueFor(area: Area, reports: Report[]): IssueType {
  const local = reports.filter((report) => report.areaId === area.id)
  if (local.length) {
    const counts = new Map<IssueType, number>()
    local.forEach((report) => counts.set(report.category, (counts.get(report.category) ?? 0) + 1))
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
  }
  if (area.rainExposure > 0.82) return 'Blocked drain'
  if (area.marketPressure > 0.82) return 'Solid waste'
  if (area.assetRisk > 0.82) return 'Road damage'
  return 'Stagnant water'
}

function suggestedMissionType(area: Area, issue: IssueType): MissionType {
  if (area.reportingAccess < 0.4) return 'Blind Spot Inspection'
  if (issue === 'Solid waste' || issue === 'Blocked drain' || issue === 'Stagnant water') return 'Sanitation Scout'
  return 'Blind Spot Inspection'
}

function missionDescription(type: MissionType) {
  if (type === 'Duplicate Detective') return 'Inspect a suspected duplicate cluster and link only the reports that describe the same on-ground issue.'
  if (type === 'Sanitation Scout') return 'Check a waste, drain or water candidate and record evidence from the location.'
  return 'Visit a place where fewer residents may be able to report and record what you find.'
}

function prettyDate(daysAgo: number) {
  if (daysAgo === 0) return 'Today'
  if (daysAgo === 1) return 'Yesterday'
  return `${daysAgo} days ago`
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function scoreTone(score: number) {
  if (score >= 0.69) return 'high'
  if (score >= 0.58) return 'medium'
  return 'low'
}

function App() {
  const stored = useMemo(() => readStored(), [])
  const [areas, setAreas] = useState<Area[]>(stored?.areas ?? DEMO_AREAS)
  const [reports, setReports] = useState<Report[]>(stored?.reports ?? DEMO_REPORTS)
  const [missions, setMissions] = useState<Mission[]>(stored?.missions ?? INITIAL_MISSIONS)
  const [reviewed, setReviewed] = useState<Record<string, boolean>>(stored?.reviewed ?? {})
  const [scenarioSource, setScenarioSource] = useState(stored?.source ?? 'Synthetic pilot ward · NagrikLens demo')
  const [scenarioAdminEnabled, setScenarioAdminEnabled] = useState(stored?.allowScenarioAdmin ?? true)
  const [apiStatus, setApiStatus] = useState<ApiStatus>('connecting')
  const [serverAnalysis, setServerAnalysis] = useState<AnalysisResponse | null>(null)
  const [page, setPage] = useState<Page>('overview')
  const [mapMode, setMapMode] = useState<MapMode>('need')
  const [selectedAreaId, setSelectedAreaId] = useState('b1')
  const [showMissionComposer, setShowMissionComposer] = useState(false)
  const [composerAreaId, setComposerAreaId] = useState<string | null>(null)
  const [composerMissionType, setComposerMissionType] = useState<MissionType>('Blind Spot Inspection')
  const [verificationMission, setVerificationMission] = useState<Mission | null>(null)
  const [resolutionMission, setResolutionMission] = useState<Mission | null>(null)
  const [toast, setToast] = useState('')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [showQuickStart, setShowQuickStart] = useState(() => localStorage.getItem('nagriklens-quickstart-dismissed') !== '1')
  const [showHowItWorks, setShowHowItWorks] = useState(false)

  const clientScored = useMemo(() => scoreAreas(areas, reports), [areas, reports])
  const clientDuplicateGroups = useMemo(() => findDuplicateGroups(reports), [reports])
  const scored = serverAnalysis?.scoredAreas ?? clientScored
  const duplicateGroups = serverAnalysis?.duplicateGroups ?? clientDuplicateGroups
  const selectedArea = areas.find((area) => area.id === selectedAreaId) ?? areas[0]
  const selectedMissionOpen = missions.some((mission) => mission.areaId === selectedArea?.id && mission.status !== 'verified')
  const duplicateEntries = duplicateGroups.filter((group) => group.isDuplicate).reduce((count, group) => count + group.reports.length - 1, 0)
  const openMissions = missions.filter((mission) => mission.status !== 'verified').length

  useEffect(() => {
    let active = true
    apiRequest<ScenarioResponse>('/api/scenario')
      .then((scenario) => {
        if (!active) return
        setAreas(scenario.areas)
        setReports(scenario.reports)
        setMissions(scenario.missions)
        setReviewed(scenario.reviewed ?? {})
        setScenarioSource(scenario.source)
        setScenarioAdminEnabled(scenario.allowScenarioAdmin ?? true)
        setApiStatus('connected')
      })
      .catch(() => {
        if (active) setApiStatus('offline')
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ areas, reports, missions, reviewed, source: scenarioSource, allowScenarioAdmin: scenarioAdminEnabled }))
  }, [areas, reports, missions, reviewed, scenarioSource, scenarioAdminEnabled])

  useEffect(() => {
    let active = true
    if (apiStatus !== 'connected') {
      setServerAnalysis(null)
      return () => { active = false }
    }
    apiRequest<AnalysisResponse>('/api/analysis?top_k=5')
      .then((result) => { if (active) setServerAnalysis(result) })
      .catch(() => { if (active) setServerAnalysis(null) })
    return () => { active = false }
  }, [apiStatus, areas, reports, missions])

  function notify(message: string) {
    setToast(message)
    window.setTimeout(() => setToast(''), 2900)
  }

  function dismissQuickStart() {
    setShowQuickStart(false)
    localStorage.setItem('nagriklens-quickstart-dismissed', '1')
  }

  function openComposer(areaId: string, missionType?: MissionType) {
    setComposerAreaId(areaId)
    const area = areas.find((item) => item.id === areaId)
    setComposerMissionType(missionType ?? (area ? suggestedMissionType(area, issueFor(area, reports)) : 'Blind Spot Inspection'))
    setShowMissionComposer(true)
  }

  async function createMission(assignee: string, missionType: MissionType) {
    if (!composerAreaId) return
    const area = areas.find((item) => item.id === composerAreaId)
    if (!area) return
    const item = scored.find((score) => score.area.id === area.id)
    const missionDraft: Mission = {
      id: `WQ-${String(Date.now()).slice(-4)}`,
      areaId: area.id,
      missionType,
      issueType: issueFor(area, reports),
      status: 'queued',
      outcome: null,
      assignedTo: assignee.trim() || 'Field Team 03',
      createdLabel: 'Just now',
      note: '',
      priority: Math.round((item?.score ?? 0.5) * 100),
      resolutionConfirmed: false,
      resolutionNote: '',
      pointsAwarded: 0,
      badges: [],
    }
    let mission = missionDraft
    try {
      const result = await apiRequest<{ mission: Mission }>('/api/missions', {
        method: 'POST',
        body: JSON.stringify({ areaId: missionDraft.areaId, missionType: missionDraft.missionType, issueType: missionDraft.issueType, assignedTo: missionDraft.assignedTo, priority: missionDraft.priority }),
      })
      mission = result.mission
      setApiStatus('connected')
    } catch {
      setApiStatus('offline')
    }
    setMissions((current) => [mission, ...current])
    setShowMissionComposer(false)
    setPage('missions')
    notify(`${mission.id} created for ${area.name}`)
  }

  async function updateMissionStatus(missionId: string, status: Mission['status']) {
    try {
      const result = await apiRequest<{ mission: Mission }>(`/api/missions/${missionId}/start`, { method: 'PATCH' })
      setMissions((current) => current.map((mission) => mission.id === missionId ? result.mission : mission))
      setApiStatus('connected')
    } catch {
      setApiStatus('offline')
      setMissions((current) => current.map((mission) => mission.id === missionId ? { ...mission, status } : mission))
    }
    if (status === 'in_progress') notify('Mission started. Field evidence can be added now.')
  }

  async function verifyMission(missionId: string, outcome: MissionOutcome, note: string) {
    const currentMission = missions.find((mission) => mission.id === missionId)
    if (!currentMission) return
    try {
      const result = await apiRequest<{ mission: Mission; area: Area }>(`/api/missions/${missionId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ outcome, note }),
      })
      setMissions((current) => current.map((mission) => mission.id === missionId ? result.mission : mission))
      setAreas((current) => current.map((area) => area.id === result.area.id ? result.area : area))
      setApiStatus('connected')
      setVerificationMission(null)
      notify(outcome === 'confirmed' ? 'Verified. Field evidence added to the area.' : outcome === 'not_found' ? 'Visit recorded. Candidate signal reduced.' : 'Mission sent back for another visit.')
      return
    } catch {
      setApiStatus('offline')
    }
    const finalStatus = outcome === 'revisit' ? 'in_progress' : 'verified'
    const lowAccess = currentMission.areaId ? (areas.find((area) => area.id === currentMission.areaId)?.reportingAccess ?? 1) < 0.5 : false
    const award = outcome === 'revisit' ? currentMission.pointsAwarded : 10 + (lowAccess ? 8 : 0)
    const badges = outcome === 'revisit' ? currentMission.badges : [...new Set([currentMission.missionType, ...(lowAccess ? ['Coverage Builder'] : [])])]
    setMissions((current) => current.map((mission) => mission.id === missionId
      ? { ...mission, status: finalStatus, outcome, pointsAwarded: award, badges, note: note.trim() || (outcome === 'confirmed' ? 'Issue confirmed by field team.' : 'No issue observed on this visit.') }
      : mission))
    if (outcome !== 'revisit') {
      setAreas((current) => current.map((area) => area.id === currentMission.areaId
        ? { ...area, fieldSignal: Math.max(0, Math.min(1, area.fieldSignal + (outcome === 'confirmed' ? 0.16 : -0.18))) }
        : area))
    }
    setVerificationMission(null)
    notify(outcome === 'confirmed' ? 'Verified. Field evidence added to the area.' : outcome === 'not_found' ? 'Visit recorded. Candidate signal reduced.' : 'Mission sent back for another visit.')
  }

  async function confirmResolution(missionId: string, note: string) {
    try {
      const result = await apiRequest<{ mission: Mission }>(`/api/missions/${missionId}/resolution`, { method: 'POST', body: JSON.stringify({ note }) })
      setMissions((current) => current.map((mission) => mission.id === missionId ? result.mission : mission))
      setApiStatus('connected')
      setResolutionMission(null)
      notify('Resolution verified. WardQuest bonus awarded.')
    } catch {
      setApiStatus('offline')
      setMissions((current) => current.map((mission) => mission.id === missionId
        ? { ...mission, resolutionConfirmed: true, resolutionNote: note, pointsAwarded: mission.pointsAwarded + 5, badges: [...new Set([...mission.badges, 'Verified Resolution'])] }
        : mission))
      setResolutionMission(null)
      notify('Resolution saved in this browser session.')
    }
  }

  async function markReviewed(groupKey: string) {
    try {
      await apiRequest(`/api/reviews/${encodeURIComponent(groupKey)}`, { method: 'POST' })
      setApiStatus('connected')
    } catch {
      setApiStatus('offline')
    }
    setReviewed((current) => ({ ...current, [groupKey]: true }))
    notify('Duplicate cluster marked as reviewed.')
  }

  async function applyScenario(scenario: ScenarioResponse) {
    setAreas(scenario.areas)
    setReports(scenario.reports)
    setMissions(scenario.missions)
    setReviewed(scenario.reviewed ?? {})
    setScenarioSource(scenario.source)
    setScenarioAdminEnabled(scenario.allowScenarioAdmin ?? true)
  }

  async function resetDemo() {
    try {
      const scenario = await apiRequest<ScenarioResponse>('/api/scenario/reset', { method: 'POST' })
      await applyScenario(scenario)
      setApiStatus('connected')
    } catch {
      setAreas(DEMO_AREAS)
      setReports(DEMO_REPORTS)
      setMissions(INITIAL_MISSIONS)
      setReviewed({})
      setScenarioSource('Synthetic pilot ward · browser fallback')
      setScenarioAdminEnabled(true)
      setApiStatus('offline')
    }
    setMapMode('need')
    setSelectedAreaId('b1')
    localStorage.removeItem(STORAGE_KEY)
    notify('Demo scenario reset to the original synthetic ward.')
  }

  async function importScenarioFile(file: File) {
    try {
      const payload = JSON.parse(await file.text()) as Record<string, unknown>
      const unknownTopLevel = Object.keys(payload).filter((key) => !IMPORT_TOP_KEYS.has(key))
      if (unknownTopLevel.length) throw new Error(`Unsupported top-level fields: ${unknownTopLevel.join(', ')}`)
      if (!Array.isArray(payload.areas) || !Array.isArray(payload.reports)) throw new Error('Canonical JSON needs areas[] and reports[] arrays.')
      assertAllowedKeys(payload.areas, IMPORT_AREA_KEYS, 'areas')
      assertAllowedKeys(payload.reports, IMPORT_REPORT_KEYS, 'reports')
      if (Array.isArray(payload.missions)) assertAllowedKeys(payload.missions, IMPORT_MISSION_KEYS, 'missions')
      delete payload.updatedAt
      const scenario = await apiRequest<ScenarioResponse>('/api/scenario/import', { method: 'POST', body: JSON.stringify(payload) })
      await applyScenario(scenario)
      setApiStatus('connected')
      setSelectedAreaId(scenario.areas[0]?.id ?? 'b1')
      setPage('overview')
      notify(`Imported ${scenario.source}.`)
    } catch (error) {
      setApiStatus('offline')
      notify(error instanceof Error ? error.message : 'Import failed. Check the canonical JSON schema.')
    }
  }

  async function classifyIncomingReport(text: string): Promise<ClassificationResult> {
    try {
      const result = await apiRequest<ClassificationResult>('/api/reports/classify', { method: 'POST', body: JSON.stringify({ text }) })
      setApiStatus('connected')
      return result
    } catch (error) {
      setApiStatus('offline')
      throw error
    }
  }

  async function addIncomingReport(input: { areaId: string; text: string; category: IssueType; severity: number; channel: Channel }) {
    try {
      const result = await apiRequest<{ report: Report }>('/api/reports', { method: 'POST', body: JSON.stringify(input) })
      setReports((current) => [result.report, ...current])
      setApiStatus('connected')
      notify('Human-reviewed report added to the ward signal.')
    } catch {
      const fallback: Report = {
        id: `R-${String(Date.now()).slice(-4)}`,
        areaId: input.areaId,
        category: input.category,
        text: input.text,
        daysAgo: 0,
        severity: input.severity,
        channel: input.channel,
        duplicateTruthGroup: null,
      }
      setReports((current) => [fallback, ...current])
      setApiStatus('offline')
      notify('API offline; report kept in this browser session only.')
    }
  }

  const navItems = [
    { id: 'overview' as const, label: 'Overview', icon: MapIcon },
    { id: 'reports' as const, label: 'Complaints & repeats', icon: Layers3, badge: duplicateEntries ? String(duplicateEntries) : undefined },
    { id: 'missions' as const, label: 'Field visits', icon: ClipboardCheck, badge: openMissions ? String(openMissions) : undefined },
    { id: 'evaluation' as const, label: 'Test results', icon: Activity },
  ]

  const pageMeta: Record<Page, { eyebrow: string; title: string; description: string }> = {
    overview: { eyebrow: 'WARD 150  /  BENGALURU', title: 'What should your team check today?', description: 'NagrikLens compares complaints with neighbourhood clues and suggests places for a field visit. A person confirms every issue.' },
    reports: { eyebrow: 'COMPLAINTS  /  REPEAT CHECK', title: 'Some reports may be the same problem.', description: 'Review similar reports together before they take up space in the work queue.' },
    missions: { eyebrow: 'WARDQUEST  /  FIELD VISITS', title: 'Send a team. Record what they find.', description: 'A visit can confirm an issue, find nothing, or ask for another check. Each result updates the evidence.' },
    evaluation: { eyebrow: 'CHECK WHAT WORKED  /  DEMO WARD', title: 'Did the suggested list help?', description: 'Compare the top inspection stops with known issues in this demo ward. These are not real-city results.' },
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <div className="brand-mark"><span>N</span><i /></div>
          <div><div className="brand-name">Nagrik<span>Lens</span></div><div className="brand-kicker">CIVIC INTELLIGENCE</div></div>
          <button className="mobile-close icon-button" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}><X size={17} /></button>
        </div>

        <div className="pilot-stamp">
          <span className="stamp-dot" />
          <div><b>WARD 150</b><small>Bengaluru · demo ward</small></div>
          <ChevronDown size={14} />
        </div>

        <div className="nav-label">YOUR WARD</div>
        <nav className="side-nav" aria-label="Main navigation">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => { setPage(item.id); setMobileNavOpen(false) }}>
                <Icon size={17} strokeWidth={1.8} />
                <span>{item.label}</span>
                {item.badge && <em>{item.badge}</em>}
              </button>
            )
          })}
        </nav>

        <div className="sidebar-note">
          <div className="note-top"><Sparkles size={14} /> A SIMPLE RULE</div>
          <p>A quiet area is a reason to look closer, not proof that it’s broken.</p>
          <button onClick={() => setShowHowItWorks(true)}>How NagrikLens helps <ArrowUpRight size={13} /></button>
        </div>

        <div className="sidebar-bottom">
          <div className="demo-status"><span /> {scenarioSource.toLowerCase().includes('synthetic') ? 'DEMO WARD' : 'IMPORTED SCENARIO'}</div>
          {scenarioAdminEnabled && <button className="reset-button" onClick={resetDemo}><RotateCcw size={14} /> Start demo over</button>}
          <div className="version-line">INCURSION 2027 <span>·</span> SC-4</div>
        </div>
      </aside>

      {mobileNavOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}

      <main className="main-area">
        <header className="topbar">
          <button className="mobile-menu icon-button" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={20} /></button>
          <div className="breadcrumb"><span>NAGRIKLENS</span><ChevronRight size={13} /><b>{pageMeta[page].eyebrow.split('/')[0].trim()}</b></div>
          <div className="topbar-actions">
            <button className="help-link" onClick={() => setShowHowItWorks(true)}>How it works</button>
            <span className={`offline-chip api-chip api-${apiStatus}`}><span />{apiStatus === 'connected' ? 'Demo saved' : apiStatus === 'connecting' ? 'Connecting…' : 'Offline demo'}</span>
            <button className="topbar-avatar" title="Field team">FT</button>
          </div>
        </header>

        <div className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span />{pageMeta[page].eyebrow}</div>
              <h1>{pageMeta[page].title}</h1>
              <p>{pageMeta[page].description}</p>
            </div>
            {page === 'overview' && <button className="button button-primary heading-action" onClick={() => openComposer(selectedAreaId)}><Plus size={16} /> Plan field visit</button>}
          </div>

          {page === 'overview' && showQuickStart && <QuickStart onDismiss={dismissQuickStart} onHelp={() => setShowHowItWorks(true)} />}

          {page === 'overview' && (
            <OverviewPage
              areas={areas} reports={reports} scored={scored} duplicateEntries={duplicateEntries}
              selectedAreaId={selectedAreaId} setSelectedAreaId={setSelectedAreaId} mapMode={mapMode} setMapMode={setMapMode}
              onCreateMission={openComposer} selectedMissionOpen={selectedMissionOpen} spatialClusterCount={serverAnalysis?.spatialClusters.length ?? 0} evaluationMetrics={serverAnalysis?.metrics ?? evaluate(areas, reports, missions, 5)} onGoEvaluation={() => setPage('evaluation')}
            />
          )}
          {page === 'reports' && <ReportsPage areas={areas} groups={duplicateGroups} reviewed={reviewed} onMarkReviewed={markReviewed} onClassify={classifyIncomingReport} onAddReport={addIncomingReport} onCreateMission={openComposer} />}
          {page === 'missions' && <MissionsPage missions={missions} areas={areas} scored={scored} onStart={updateMissionStatus} onVerify={setVerificationMission} onResolve={setResolutionMission} onCreate={openComposer} />}
          {page === 'evaluation' && <EvaluationPage areas={areas} reports={reports} missions={missions} scenarioSource={scenarioSource} apiStatus={apiStatus} serverAnalysis={serverAnalysis} canImport={scenarioAdminEnabled} onImportFile={importScenarioFile} />}
        </div>
      </main>

      {showMissionComposer && composerAreaId && (
        <MissionComposer
          area={areas.find((area) => area.id === composerAreaId)!}
          issue={issueFor(areas.find((area) => area.id === composerAreaId)!, reports)}
          score={scored.find((item) => item.area.id === composerAreaId)?.score ?? 0}
          defaultMissionType={composerMissionType}
          onClose={() => setShowMissionComposer(false)}
          onCreate={createMission}
        />
      )}
      {verificationMission && (
        <VerificationDialog
          mission={verificationMission}
          area={areas.find((area) => area.id === verificationMission.areaId)!}
          onClose={() => setVerificationMission(null)}
          onSubmit={verifyMission}
        />
      )}
      {resolutionMission && <ResolutionDialog mission={resolutionMission} area={areas.find((area) => area.id === resolutionMission.areaId)!} onClose={() => setResolutionMission(null)} onSubmit={confirmResolution} />}
      {showHowItWorks && <HowItWorksDialog onClose={() => setShowHowItWorks(false)} />}
      {toast && <div className="toast-message"><CheckCircle2 size={16} />{toast}</div>}
    </div>
  )
}

function QuickStart({ onDismiss, onHelp }: { onDismiss: () => void; onHelp: () => void }) {
  const steps = [
    ['Compare', 'Switch between complaint volume and suggested checks.'],
    ['Understand', 'Select a place to see why NagrikLens flagged it.'],
    ['Verify', 'Send a WardQuest visit and record what the team finds.'],
  ]
  return (
    <section className="quick-start">
      <div className="quick-start-head"><div><span className="quick-start-kicker">FIRST TIME HERE?</span><h2>Three steps to use this ward view</h2></div><button className="quick-dismiss" onClick={onDismiss} aria-label="Dismiss quick start"><X size={16} /></button></div>
      <div className="quick-start-steps">{steps.map(([title, description], index) => <div className="quick-step" key={title}><span className="quick-step-number">0{index + 1}</span><div><b>{title}</b><small>{description}</small></div>{index < steps.length - 1 && <ChevronRight className="quick-step-arrow" size={17} />}</div>)}</div>
      <div className="quick-start-foot"><span><ShieldCheck size={13} /> Suggestions are not confirmed issues; a field visit decides.</span><button onClick={onHelp}>Explain the whole idea <ArrowUpRight size={13} /></button></div>
    </section>
  )
}

function HowItWorksDialog({ onClose }: { onClose: () => void }) {
  const steps = [
    ['See the two views', 'The first shows where people complain. The second adds place clues like market activity, rain exposure and field observations.'],
    ['Open a suggested place', 'Read the evidence behind the suggestion. Fewer complaints alone never prove that something is broken.'],
    ['Send a WardQuest visit', 'A field team checks the place and records confirmed, not found, or needs another visit.'],
    ['Learn from verified work', 'Verified visits improve coverage. Rewards go to completed checks and verified resolutions, never to complaint volume.'],
  ]
  return (
    <div className="modal-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-card help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="dialog-top"><div><div className="panel-kicker">NAGRIKLENS IN PLAIN LANGUAGE</div><h2 id="help-title">From complaints to a fairer field check.</h2></div><button className="icon-button" onClick={onClose} aria-label="Close help"><X size={18} /></button></div>
        <div className="help-step-list">{steps.map(([title, description], index) => <div className="help-step" key={title}><span>{index + 1}</span><div><b>{title}</b><p>{description}</p></div></div>)}</div>
        <div className="help-bottom-note"><TriangleAlert size={15} /><span>NagrikLens recommends where to look. It never replaces a ward officer’s judgment.</span></div>
        <div className="dialog-actions"><button className="button button-primary" onClick={onClose}>Okay, show me the ward</button></div>
      </div>
    </div>
  )
}

function OverviewPage(props: {
  areas: Area[]
  reports: Report[]
  scored: ScoredArea[]
  duplicateEntries: number
  selectedAreaId: string
  setSelectedAreaId: (id: string) => void
  mapMode: MapMode
  setMapMode: (mode: MapMode) => void
  onCreateMission: (id: string, missionType?: MissionType) => void
  selectedMissionOpen: boolean
  spatialClusterCount: number
  evaluationMetrics: EvaluationMetrics
  onGoEvaluation: () => void
}) {
  const { areas, reports, scored, duplicateEntries, selectedAreaId, setSelectedAreaId, mapMode, setMapMode, onCreateMission, selectedMissionOpen, spatialClusterCount, evaluationMetrics, onGoEvaluation } = props
  const selected = scored.find((item) => item.area.id === selectedAreaId) ?? scored[0]
  const queue = rankAreas(scored, 'nagrik').slice(0, 4)

  return (
    <>
      <div className="metric-ribbon">
        <MetricStrip label="Complaints this week" value={String(reports.length)} detail="from all channels" icon={<Layers3 size={15} />} />
        <MetricStrip label="Possible repeats" value={String(duplicateEntries)} detail="review before merging" icon={<ListFilter size={15} />} accent="ochre" />
        <MetricStrip label="Nearby report groups" value={String(spatialClusterCount)} detail="places with reports close by" icon={<MapPin size={15} />} accent="blue" />
        <MetricStrip label="Places to check" value={String(queue.length)} detail="suggestions, not facts" icon={<Target size={15} />} accent="rust" />
      </div>

      <section className="overview-grid">
        <div className="map-panel paper-panel">
          <div className="panel-heading map-panel-heading">
            <div><div className="panel-kicker">WARD MAP</div><h2>Choose a neighbourhood to learn more.</h2></div>
            <div className="layer-switch" role="tablist" aria-label="Map layer">
              <button className={mapMode === 'volume' ? 'active' : ''} onClick={() => setMapMode('volume')} role="tab" aria-selected={mapMode === 'volume'}>Complaint map</button>
              <button className={mapMode === 'need' ? 'active' : ''} onClick={() => setMapMode('need')} role="tab" aria-selected={mapMode === 'need'}>Suggested checks</button>
            </div>
          </div>
          <div className="map-mode-explainer">
            {mapMode === 'volume'
              ? <><span className="mode-mark volume-mark" />Darker areas have more complaints. <span className="mode-caveat">Repeated complaints can make an area look busier.</span></>
              : <><span className="mode-mark need-mark" />Places with stronger independent clues appear warmer. <span className="mode-caveat">A suggestion still needs a field check.</span></>}
          </div>
          <WardMap areas={areas} scored={scored} reportMode={mapMode} selectedAreaId={selectedAreaId} onSelect={setSelectedAreaId} />
          <div className="map-footnote"><TriangleAlert size={13} /> Demo map · neighbourhoods are schematic, not live boundaries.</div>
        </div>

        <aside className="priority-rail">
          {selected && (
            <div className="selected-area-card">
              <div className="selected-topline"><span>PLACE YOU SELECTED</span><span className="confidence-tag">Map detail {Math.round(selected.confidence * 100)}%</span></div>
              <div className="selected-title-row"><div><div className="selected-code">{selected.area.code} <span>·</span> {selected.area.name}</div><h2>Possible {issueFor(selected.area, reports).toLowerCase()}</h2></div><div className="priority-block"><small>Priority · check sooner ↑</small><div className={`score-seal ${scoreTone(selected.score)}`}>{Math.round(selected.score * 100)}</div></div></div>
              <div className="evidence-heading">Why it may need a visit</div>
              <div className="evidence-list">
                {getEvidence(selected.area, selected).slice(0, 3).map((signal) => <div className="evidence-item" key={signal}><Check size={13} />{signal}</div>)}
              </div>
              <div className="selected-meta"><span><MapPin size={13} /> {selected.reports.length} complaints this week</span><span><Gauge size={13} /> Map detail {Math.round(selected.area.osmCoverage * 100)}% · estimate</span></div>
              <button className="button button-dark full-button" onClick={() => onCreateMission(selected.area.id, suggestedMissionType(selected.area, issueFor(selected.area, reports)))} disabled={selectedMissionOpen}><Plus size={15} />{selectedMissionOpen ? 'Visit already planned here' : 'Plan a field visit'}<ArrowRight size={15} /></button>
              <div className="not-verdict"><ShieldCheck size={13} /> This is a suggestion. A person checks before the city acts.</div>
            </div>
          )}

          <div className="queue-panel paper-panel">
            <div className="queue-title-row"><div><div className="panel-kicker">START HERE</div><h2>Places to check first</h2></div><span className="queue-count">0{queue.length}</span></div>
            <div className="queue-list">
              {queue.map((item, index) => (
                <button key={item.area.id} className={`queue-item ${item.area.id === selectedAreaId ? 'queue-selected' : ''}`} onClick={() => setSelectedAreaId(item.area.id)}>
                  <span className="queue-rank">0{index + 1}</span>
                  <span className="queue-copy"><b>{item.area.name}</b><small>Possible {issueFor(item.area, reports).toLowerCase()} <span>·</span> {item.reports.length} complaints</small></span>
                  <span className={`queue-score ${scoreTone(item.score)}`}>{Math.round(item.score * 100)}</span>
                </button>
              ))}
            </div>
            <button className="text-link" onClick={onGoEvaluation}>See how well these suggestions work <ArrowUpRight size={14} /></button>
          </div>
        </aside>
      </section>

      <section className="comparison-strip paper-panel">
        <div className="comparison-copy"><div className="panel-kicker">A QUICK DEMO CHECK</div><h2>Would the team find more known issues?</h2><p>Compare the first five stops in this made-up test ward.</p></div>
        <div className="comparison-stat"><span>COMPLAINTS ONLY</span><b>{percent(evaluationMetrics.baselineRecall)}</b><small>known issues found</small></div>
        <div className="comparison-arrow"><ArrowRight size={18} /></div>
        <div className="comparison-stat comparison-stat-green"><span>WITH NAGRIKLENS</span><b>{percent(evaluationMetrics.nagrikRecall)}</b><small>known issues found</small></div>
        <button className="comparison-action" onClick={onGoEvaluation}>See details <ChevronRight size={15} /></button>
      </section>
    </>
  )
}

function MetricStrip({ label, value, detail, icon, accent = 'green' }: { label: string; value: string; detail: string; icon: ReactNode; accent?: string }) {
  return <div className={`metric-strip metric-${accent}`}><span className="metric-icon">{icon}</span><div><small>{label}</small><div className="metric-value-row"><b>{value}</b><em>{detail}</em></div></div></div>
}

function ReportsPage({ areas, groups, reviewed, onMarkReviewed, onClassify, onAddReport, onCreateMission }: { areas: Area[]; groups: DuplicateGroup[]; reviewed: Record<string, boolean>; onMarkReviewed: (key: string) => void | Promise<void>; onClassify: (text: string) => Promise<ClassificationResult>; onAddReport: (input: { areaId: string; text: string; category: IssueType; severity: number; channel: Channel }) => Promise<void>; onCreateMission: (id: string, missionType?: MissionType) => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'duplicates' | 'single'>('duplicates')
  const filtered = groups.filter((group) => {
    if (filter === 'duplicates' && !group.isDuplicate) return false
    if (filter === 'single' && group.isDuplicate) return false
    const search = query.toLowerCase().trim()
    if (!search) return true
    return group.reports.some((report) => `${report.text} ${report.category} ${areas.find((area) => area.id === report.areaId)?.name ?? ''}`.toLowerCase().includes(search))
  })
  const duplicateCount = groups.filter((group) => group.isDuplicate).reduce((sum, group) => sum + group.reports.length - 1, 0)
  const openCount = groups.filter((group) => group.isDuplicate && !reviewed[group.key]).length

  return (
    <div className="reports-layout">
      <ReportIntake areas={areas} onClassify={onClassify} onAddReport={onAddReport} />
      <div className="section-intro-strip"><div className="intro-icon"><Layers3 size={19} /></div><div><b>{duplicateCount} extra reports may describe a problem already on the list.</b><span>Similar reports are grouped for a person to review. Original reports stay traceable.</span></div><div className="open-review-count"><b>{openCount}</b><small>groups<br />to review</small></div></div>
      <div className="reports-toolbar">
        <div className="filter-tabs"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All reports <span>{groups.length}</span></button><button className={filter === 'duplicates' ? 'active' : ''} onClick={() => setFilter('duplicates')}>Possible repeats <span>{groups.filter((group) => group.isDuplicate).length}</span></button><button className={filter === 'single' ? 'active' : ''} onClick={() => setFilter('single')}>Single reports</button></div>
        <label className="search-box"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search reports or locations" /><ListFilter size={14} /></label>
      </div>
      <div className="report-group-list">
        {filtered.map((group) => {
          const first = group.reports[0]
          const area = areas.find((item) => item.id === first.areaId)!
          const isReviewed = reviewed[group.key]
          return (
            <article className={`report-cluster ${isReviewed ? 'cluster-reviewed' : ''}`} key={group.key}>
              <div className="cluster-marker"><span>{group.isDuplicate ? group.reports.length : '1'}</span><i /></div>
              <div className="cluster-main">
                <div className="cluster-overline"><span className={`category-pill ${categoryClass(first.category)}`}>{first.category}</span><span>{area.code} · {area.name}</span>{group.isDuplicate && <span className="duplicate-pill"><Layers3 size={11} /> Likely same issue</span>}</div>
                <h2>{first.text}</h2>
                <div className="cluster-meta"><span><Clock3 size={13} /> {prettyDate(first.daysAgo)}</span><span><MapPin size={13} /> {area.name}</span><span>{first.channel}</span></div>
                {group.isDuplicate && <div className="duplicate-stack">{group.reports.slice(1).map((report) => <div key={report.id}><span className="stack-dash" /><span><b>{report.id}</b> {report.text}</span><small>{prettyDate(report.daysAgo)}</small></div>)}</div>}
              </div>
              <div className="cluster-actions"><div className="cluster-confidence"><span>GROUPED BY</span><b>{group.isDuplicate ? group.similarity >= 0.35 ? `${Math.round(group.similarity * 100)}% text overlap` : 'Place + time' : '—'}</b></div>{group.isDuplicate && <><button className="text-link duplicate-quest-link" onClick={() => onCreateMission(first.areaId, 'Duplicate Detective')}><Plus size={12} /> Plan Duplicate Detective visit</button><button className={`button ${isReviewed ? 'button-soft' : 'button-outline'}`} onClick={() => onMarkReviewed(group.key)}>{isReviewed ? <><CheckCircle2 size={14} /> Reviewed</> : <><Check size={14} /> Mark group reviewed</>}</button></>}</div>
            </article>
          )
        })}
        {!filtered.length && <div className="empty-state"><Search size={24} /><b>No matching reports</b><span>Try a different location, category or search phrase.</span></div>}
      </div>
      <div className="data-honesty-note"><ShieldCheck size={15} /><span><b>Review before merge.</b> Similarity groups are suggestions; the underlying citizen reports remain traceable.</span></div>
    </div>
  )
}

function ReportIntake({ areas, onClassify, onAddReport }: { areas: Area[]; onClassify: (text: string) => Promise<ClassificationResult>; onAddReport: (input: { areaId: string; text: string; category: IssueType; severity: number; channel: Channel }) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [areaId, setAreaId] = useState(areas[0]?.id ?? '')
  const [text, setText] = useState('')
  const [severity, setSeverity] = useState(3)
  const [channel, setChannel] = useState<Channel>('Sahaaya app')
  const [prediction, setPrediction] = useState<ClassificationResult | null>(null)
  const [acceptedCategory, setAcceptedCategory] = useState<IssueType>('Solid waste')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function classify() {
    setBusy(true); setError('')
    try {
      const result = await onClassify(text)
      setPrediction(result)
      setAcceptedCategory(result.category)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not classify this report.')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (!prediction) return
    setBusy(true); setError('')
    try {
      await onAddReport({ areaId, text, category: acceptedCategory, severity, channel })
      setText(''); setPrediction(null); setSeverity(3); setOpen(false)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not add this report.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={`intake-panel paper-panel ${open ? 'intake-open' : ''}`}>
      <div className="intake-heading">
        <div className="intake-icon"><Sparkles size={16} /></div>
        <div className="intake-heading-copy"><div className="panel-kicker">INCOMING REPORT · HUMAN APPROVAL REQUIRED</div><b>Suggest a category for a report</b><small>The AI suggestion is only a starting point. A person approves the category.</small></div>
        <button className="button button-outline intake-toggle" onClick={() => setOpen((value) => !value)}>{open ? 'Close intake' : <><Plus size={14} /> Try intake</>}</button>
      </div>
      {open && <div className="intake-form">
        <div className="intake-inputs">
          <label className="intake-field intake-description"><span>Issue description <em>No names, phone numbers or personal details</em></span><textarea value={text} onChange={(event) => { setText(event.target.value); setPrediction(null) }} placeholder="Example: standing water collecting beside the Cottonpet bus stop after rain" rows={3} /></label>
          <div className="intake-field-grid">
            <label className="intake-field"><span>Neighbourhood</span><select value={areaId} onChange={(event) => setAreaId(event.target.value)}>{areas.map((area) => <option key={area.id} value={area.id}>{area.code} · {area.name}</option>)}</select></label>
            <label className="intake-field"><span>How was it reported?</span><select value={channel} onChange={(event) => setChannel(event.target.value as Channel)}><option>Sahaaya app</option><option>WhatsApp</option><option>Helpline</option></select></label>
            <label className="intake-field"><span>How serious? · 1–5</span><select value={severity} onChange={(event) => setSeverity(Number(event.target.value))}>{[1, 2, 3, 4, 5].map((value) => <option key={value}>{value}</option>)}</select></label>
          </div>
        </div>
        <div className="intake-result-column">
          {!prediction ? <div className="classifier-empty"><span className="empty-spark">✳</span><b>Category suggestion appears here.</b><small>A person checks or changes it before the report enters the queue.</small></div> : <div className="classification-result"><div className="classification-result-top"><span>SUGGESTED CATEGORY</span><b>{Math.round(prediction.confidence * 100)}% model score</b></div><div className="prediction-name">{prediction.category}</div><div className="prediction-alternatives">Other possibilities: {prediction.alternatives.map((item) => `${item.category} ${Math.round(item.confidence * 100)}%`).join(' · ')}</div>{prediction.confidence < 0.5 && <div className="low-certainty">Low certainty · check the category before adding.</div>}<label className="intake-field"><span>Choose the category to save</span><select value={acceptedCategory} onChange={(event) => setAcceptedCategory(event.target.value as IssueType)}>{['Solid waste', 'Blocked drain', 'Road damage', 'Stagnant water', 'Streetlight'].map((value) => <option key={value}>{value}</option>)}</select></label><small className="model-caveat">{prediction.trainingNote}</small></div>}
          {error && <div className="intake-error">{error}</div>}
          <div className="intake-actions"><button className="button button-outline" disabled={busy || text.trim().length < 5} onClick={() => void classify()}>{busy && !prediction ? 'Thinking…' : 'Suggest a category'}</button><button className="button button-primary" disabled={busy || !prediction} onClick={() => void submit()}><Check size={14} /> Add approved report</button></div>
        </div>
      </div>}
    </section>
  )
}

function MissionsPage({ missions, areas, scored, onStart, onVerify, onResolve, onCreate }: { missions: Mission[]; areas: Area[]; scored: ScoredArea[]; onStart: (id: string, status: Mission['status']) => void; onVerify: (mission: Mission) => void; onResolve: (mission: Mission) => void; onCreate: (id: string, missionType?: MissionType) => void }) {
  const [filter, setFilter] = useState<'all' | 'active' | 'verified'>('all')
  const areaMap = new Map(areas.map((area) => [area.id, area]))
  const filtered = missions.filter((mission) => filter === 'all' || (filter === 'verified' ? mission.status === 'verified' : mission.status !== 'verified'))
  const activeCount = missions.filter((mission) => mission.status !== 'verified').length
  const verifiedCount = missions.filter((mission) => mission.status === 'verified').length
  const totalPoints = missions.reduce((total, mission) => total + (mission.pointsAwarded ?? 0), 0)
  const earnedBadges = new Set(missions.flatMap((mission) => mission.badges ?? []))

  return (
    <div className="missions-page">
      <div className="mission-summary paper-panel"><div className="mission-summary-copy"><div className="panel-kicker">WARDQUEST · FIELD VERIFICATION</div><h2>Points for verified work, never for more complaints.</h2><p>10 pts for a completed visit (confirmed or not found) · +8 for a low-access neighbourhood · +5 when a fix is independently verified. Complaints earn zero.</p></div><div className="mission-summary-counts"><div><b>{activeCount}</b><span>active</span></div><i /><div><b>{verifiedCount}</b><span>verified visits</span></div><i /><div><b>{totalPoints}</b><span>field points</span></div><i /><div><b>{earnedBadges.size}</b><span>badges</span></div></div></div>
      <div className="reports-toolbar mission-toolbar"><div className="filter-tabs"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All visits <span>{missions.length}</span></button><button className={filter === 'active' ? 'active' : ''} onClick={() => setFilter('active')}>Still to visit <span>{activeCount}</span></button><button className={filter === 'verified' ? 'active' : ''} onClick={() => setFilter('verified')}>Completed <span>{verifiedCount}</span></button></div><button className="button button-primary" onClick={() => onCreate('b1', 'Sanitation Scout')}><Plus size={15} /> Plan another visit</button></div>
      <div className="mission-list">
        {filtered.map((mission) => {
          const area = areaMap.get(mission.areaId)!
          const itemScore = scored.find((item) => item.area.id === mission.areaId)?.score ?? 0
          return <MissionCard key={mission.id} mission={mission} area={area} score={itemScore} onStart={onStart} onVerify={onVerify} onResolve={onResolve} />
        })}
        {!filtered.length && <div className="empty-state"><ClipboardCheck size={24} /><b>No missions in this filter</b><span>Create a WardQuest mission from an inspection candidate.</span></div>}
      </div>
      <div className="field-loop-note"><span className="loop-line" /><b>What the team sees improves the next list.</b><span>Visit notes update the evidence; the test labels remain separate.</span></div>
    </div>
  )
}

function MissionCard({ mission, area, score, onStart, onVerify, onResolve }: { mission: Mission; area: Area; score: number; onStart: (id: string, status: Mission['status']) => void; onVerify: (mission: Mission) => void; onResolve: (mission: Mission) => void }) {
  const missionType = mission.missionType ?? suggestedMissionType(area, issueFor(area, DEMO_REPORTS))
  const badges = mission.badges ?? []
  const statusLabel = mission.status === 'verified' ? (mission.outcome === 'confirmed' ? 'Confirmed' : 'Not found') : mission.status === 'in_progress' ? 'In the field' : 'Queued'
  return (
    <article className={`mission-card mission-${mission.status}`}>
      <div className="mission-id-col"><div className="mission-pin"><MapPin size={17} /></div><b>{mission.id}</b><small>{mission.createdLabel}</small></div>
      <div className="mission-details"><div className="mission-label-row"><span className={`status-pill status-${mission.status}`}>{mission.status === 'verified' ? <CheckCircle2 size={12} /> : mission.status === 'in_progress' ? <Activity size={12} /> : <Clock3 size={12} />}{statusLabel}</span><span className={`mission-type-pill mission-type-${missionType === 'Blind Spot Inspection' ? 'blind' : missionType === 'Duplicate Detective' ? 'duplicate' : 'sanitation'}`}>{missionType}</span><span className="mission-area-code">{area.code} · {area.name}</span></div><h3>{mission.issueType ?? 'Civic inspection'}</h3><p>{mission.note || 'Check the location and record what you observe. The evidence score is a prompt to look, not a confirmed issue.'}</p><div className="mission-meta"><span><Target size={13} /> Candidate score {Math.round(score * 100)}</span><span><Compass size={13} /> {mission.assignedTo}</span>{mission.status === 'verified' && <span className="mission-points"><Sparkles size={12} /> +{mission.pointsAwarded ?? 0} pts</span>}</div>{badges.length > 0 && <div className="mission-badges">{badges.map((badge) => <span key={badge}>{badge}</span>)}</div>}</div>
      <div className="mission-action-col">{mission.status === 'queued' && <button className="button button-outline" onClick={() => onStart(mission.id, 'in_progress')}>Start visit <ArrowRight size={14} /></button>}{mission.status === 'in_progress' && <button className="button button-dark" onClick={() => onVerify(mission)}><FileCheck2 size={14} /> Record visit</button>}{mission.status === 'verified' && mission.outcome === 'confirmed' && !mission.resolutionConfirmed && <button className="button button-outline" onClick={() => onResolve(mission)}>Confirm resolution</button>}{mission.status === 'verified' && <div className={`outcome-stamp ${mission.resolutionConfirmed ? 'outcome-good' : mission.outcome === 'confirmed' ? 'outcome-good' : 'outcome-muted'}`}>{mission.resolutionConfirmed ? 'RESOLUTION VERIFIED' : mission.outcome === 'confirmed' ? 'FIELD CONFIRMED' : 'NOT FOUND'}</div>}</div>
    </article>
  )
}

function EvaluationPage({ areas, reports, missions, scenarioSource, apiStatus, serverAnalysis, canImport, onImportFile }: { areas: Area[]; reports: Report[]; missions: Mission[]; scenarioSource: string; apiStatus: ApiStatus; serverAnalysis: AnalysisResponse | null; canImport: boolean; onImportFile: (file: File) => void | Promise<void> }) {
  const [k, setK] = useState(5)
  const fileInput = useRef<HTMLInputElement>(null)
  const [remoteAnalysis, setRemoteAnalysis] = useState<AnalysisResponse | null>(null)
  useEffect(() => {
    let active = true
    if (apiStatus !== 'connected') {
      setRemoteAnalysis(null)
      return () => { active = false }
    }
    apiRequest<AnalysisResponse>(`/api/analysis?top_k=${k}`)
      .then((result) => { if (active) setRemoteAnalysis(result) })
      .catch(() => { if (active) setRemoteAnalysis(null) })
    return () => { active = false }
  }, [apiStatus, k, areas, reports, missions])
  const currentAnalysis = remoteAnalysis?.metrics.k === k ? remoteAnalysis : serverAnalysis?.metrics.k === k ? serverAnalysis : null
  const metrics = currentAnalysis?.metrics ?? evaluate(areas, reports, missions, k)
  const scored = currentAnalysis?.scoredAreas ?? scoreAreas(areas, reports)
  const baseline = currentAnalysis?.metrics.baselineTop ?? rankAreas(scored, 'reports').slice(0, k)
  const proposed = currentAnalysis?.metrics.nagrikTop ?? rankAreas(scored, 'nagrik').slice(0, k)
  const baselineLow = Math.round(metrics.baselineLowAccessRecall * 100)
  const baselineHigh = Math.round(metrics.baselineHighAccessRecall * 100)
  const modelLow = Math.round(metrics.nagrikLowAccessRecall * 100)
  const modelHigh = Math.round(metrics.nagrikHighAccessRecall * 100)
  const hasTruth = metrics.truthCount > 0

  return (
    <div className="evaluation-page">
      <div className="evaluation-banner">
        <div className="eval-stamp"><ShieldCheck size={17} /> {scenarioSource.toUpperCase().includes('SYNTHETIC') ? 'SIMULATION ONLY' : 'IMPORTED SCENARIO'}</div>
        <p>{hasTruth ? `This demo includes ${metrics.truthCount} locations labelled with known issues.` : 'Issue labels are not mapped yet, so accuracy cannot be measured.'} A low report count is not proof of an issue. <b>{scenarioSource}</b></p>
        <div className="scenario-import-actions">
          {canImport ? <><input ref={fileInput} className="visually-hidden" type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void onImportFile(file); event.target.value = '' }} /><button className="button button-outline import-scenario-button" onClick={() => fileInput.current?.click()}><Upload size={14} /> Import canonical JSON</button></> : <span className="import-disabled-note">Import disabled on public demo</span>}
          <a className="schema-link" href="/api/scenario/schema" target="_blank" rel="noreferrer">Schema <ArrowUpRight size={12} /></a>
          <a className="schema-link" href="/organizer_import_template.json" download>Template <Download size={12} /></a>
        </div>
        <div className="k-control"><span>Inspect top</span>{[3, 5, 8].map((value) => <button key={value} className={k === value ? 'active' : ''} onClick={() => setK(value)}>{value}</button>)}</div>
      </div>
      <div className="evaluation-metrics">
        <EvalMetric label="Known issues found" baseline={metrics.baselineRecall} proposed={metrics.nagrikRecall} helper="Share of known issues included in the first stops" available={hasTruth} />
        <EvalMetric label="Accurate first stops" baseline={metrics.baselinePrecision} proposed={metrics.nagrikPrecision} helper="Share of first stops that were known issues" available={hasTruth} />
        <EvalMetric label="Coverage difference" baseline={metrics.baselineRecallGap} proposed={metrics.nagrikRecallGap} helper="Difference between places where reporting is harder or easier" invert available={hasTruth} />
        <div className="eval-metric-card"><div className="eval-metric-label">Repeat spotting <span className="info-dot">i</span></div><div className="eval-single-value">{Math.round(metrics.duplicateF1 * 100)}<small>%</small></div><div className="eval-helper">How often similar reports are grouped correctly</div><div className="mini-meter"><i style={{ width: `${Math.round(metrics.duplicateF1 * 100)}%` }} /></div></div>
      </div>

      <div className="eval-content-grid">
        <section className="paper-panel recall-panel">
          <div className="panel-heading"><div><div className="panel-kicker">NEIGHBOURHOOD COVERAGE</div><h2>Who gets missed when we follow complaints alone?</h2></div><span className="synthetic-tag">demo ward</span></div>
          <div className="coverage-legend"><span><i className="legend-square legend-muted" /> Complaints only</span><span><i className="legend-square legend-green" /> Suggested checks</span></div>
          {hasTruth ? <>
            <div className="coverage-row"><div><b>Fewer ways to report</b><small>Estimated report access below 50%</small></div><CoverageBars base={baselineLow} model={modelLow} /></div>
            <div className="coverage-row"><div><b>More ways to report</b><small>Estimated report access 50% or above</small></div><CoverageBars base={baselineHigh} model={modelHigh} /></div>
            <div className="eval-takeaway"><ArrowDownRight size={17} /><span>In this synthetic scenario, the queue improves low-access coverage because it uses field and place signals — not because low report volume is treated as an issue.</span></div>
          </> : <div className="truth-required"><TriangleAlert size={16} /> Add the organizer’s known issue labels before comparing coverage or accuracy.</div>}
        </section>
        <section className="paper-panel formula-panel">
          <div className="panel-kicker">EXPLAINABLE PRIORITY SCORE</div><h2>Show the ingredients.</h2>
          <div className="formula-line"><span>65%</span><div><b>Independent need signals</b><small>Market pressure · asset risk · rain · field observation</small></div></div>
          <div className="formula-line"><span>20%</span><div><b>Reported evidence</b><small>Severity and issue-category variety where reports exist</small></div></div>
          <div className="formula-line"><span>15%</span><div><b>Reporting gap context</b><small>Access estimate adjusts priority, never proves need</small></div></div>
          <div className="formula-caution"><TriangleAlert size={14} /> Independent evidence leads. The reporting gap is only a small adjustment.</div>
        </section>
      </div>

      <section className="paper-panel ranking-panel">
        <div className="panel-heading"><div><div className="panel-kicker">FIRST {k} PLACES · DEMO VIEW</div><h2>Compare the two lists.</h2></div><div className="ranking-legend"><span><i className="dot dot-muted" /> Complaints only</span><span><i className="dot dot-green" /> Suggested checks</span></div></div>
        <div className="ranking-tables">
          <RankingTable title="Complaints first" items={baseline} areas={areas} truthAvailable={hasTruth} isBaseline />
          <RankingTable title="Suggested checks" items={proposed} areas={areas} truthAvailable={hasTruth} />
        </div>
      </section>
    </div>
  )
}

function EvalMetric({ label, baseline, proposed, helper, invert = false, available = true }: { label: string; baseline: number; proposed: number; helper: string; invert?: boolean; available?: boolean }) {
  const delta = invert ? baseline - proposed : proposed - baseline
  return (
    <div className="eval-metric-card">
      <div className="eval-metric-label">{label}<span className="info-dot">i</span></div>
      <div className="eval-big-compare"><b>{available ? <>{Math.round(baseline * 100)}<small>%</small></> : '—'}</b><ArrowRight size={15} /><b className={available && delta >= 0 ? 'good-value' : ''}>{available ? <>{Math.round(proposed * 100)}<small>%</small></> : '—'}</b></div>
      <div className="eval-helper">{helper}</div>
      <div className="metric-mini-legend"><span>Complaints only</span><span>Suggested checks</span></div>
      <div className={`dual-meter ${available ? '' : 'meter-unavailable'}`}><i style={{ width: `${available ? Math.round(baseline * 100) : 0}%` }} /><i style={{ width: `${available ? Math.round(proposed * 100) : 0}%` }} /></div>
    </div>
  )
}

function CoverageBars({ base, model }: { base: number; model: number }) {
  return <div className="coverage-bars"><div><span>Complaints only</span><div className="bar-track"><i className="bar-muted" style={{ width: `${base}%` }} /></div><b>{base}%</b></div><div><span>Suggested checks</span><div className="bar-track"><i className="bar-green" style={{ width: `${model}%` }} /></div><b>{model}%</b></div></div>
}

function RankingTable({ title, items, areas, truthAvailable, isBaseline = false }: { title: string; items: ScoredArea[]; areas: Area[]; truthAvailable: boolean; isBaseline?: boolean }) {
  return (
    <div className="rank-table-wrap"><div className="rank-table-heading"><b>{title}</b><span>{truthAvailable ? 'Demo issue labels only' : 'Labels not provided'}</span></div><table><thead><tr><th>#</th><th>Location</th><th>Priority</th><th>Known issue?</th></tr></thead><tbody>{items.map((item, index) => { const area = areas.find((a) => a.id === item.area.id)!; return <tr key={item.area.id}><td>{String(index + 1).padStart(2, '0')}</td><td><b>{area.name}</b><small>{area.code} · report options estimate {Math.round(area.reportingAccess * 100)}%</small></td><td><span className="table-score">{Math.round(isBaseline ? item.baselineScore * 20 : item.score * 100)}</span></td><td>{area.groundTruth ? <span className="truth-yes"><CheckCircle2 size={12} /> {area.groundTruth}</span> : <span className="truth-no">{truthAvailable ? 'No known issue' : 'Unlabelled'}</span>}</td></tr> })}</tbody></table></div>
  )
}

function MissionComposer({ area, issue, score, defaultMissionType, onClose, onCreate }: { area: Area; issue: IssueType; score: number; defaultMissionType: MissionType; onClose: () => void; onCreate: (assignee: string, missionType: MissionType) => void }) {
  const [assignee, setAssignee] = useState('Field Team 03')
  const [missionType, setMissionType] = useState<MissionType>(defaultMissionType)
  return (
    <div className="modal-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-card" role="dialog" aria-modal="true" aria-labelledby="mission-dialog-title">
        <div className="dialog-top"><div><div className="panel-kicker">WARDQUEST · NEW MISSION</div><h2 id="mission-dialog-title">Send a closer look.</h2></div><button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="mission-preview"><div className="preview-score">{Math.round(score * 100)}</div><div><b>{area.code} · {area.name}</b><span>{issue} candidate · synthetic pilot scenario</span></div></div>
        <label className="form-label">WardQuest mission type<select value={missionType} onChange={(event) => setMissionType(event.target.value as MissionType)}><option>Blind Spot Inspection</option><option>Duplicate Detective</option><option>Sanitation Scout</option></select></label>
        <label className="form-label">Assign to field team<input value={assignee} onChange={(event) => setAssignee(event.target.value)} placeholder="Field Team 03" /></label>
        <div className="mission-brief"><b>{missionType}</b><p>{missionDescription(missionType)}</p><small>10 pts for verified visit · +8 for low-access coverage · +5 for verified resolution · 0 for complaints.</small></div>
        <div className="dialog-actions"><button className="button button-quiet" onClick={onClose}>Cancel</button><button className="button button-primary" onClick={() => onCreate(assignee, missionType)}><ClipboardCheck size={15} /> Create mission</button></div>
      </div>
    </div>
  )
}

function VerificationDialog({ mission, area, onClose, onSubmit }: { mission: Mission; area: Area; onClose: () => void; onSubmit: (id: string, outcome: MissionOutcome, note: string) => void }) {
  const [outcome, setOutcome] = useState<MissionOutcome>('confirmed')
  const [note, setNote] = useState('')
  return (
    <div className="modal-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-card verify-dialog" role="dialog" aria-modal="true" aria-labelledby="verify-title">
        <div className="dialog-top"><div><div className="panel-kicker">FIELD VISIT · {mission.id}</div><h2 id="verify-title">What did the team find?</h2></div><button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="verify-location"><MapPin size={15} /><b>{area.code} · {area.name}</b><span>{mission.issueType}</span></div>
        <div className="outcome-options">
          <button className={outcome === 'confirmed' ? 'selected' : ''} onClick={() => setOutcome('confirmed')}><CheckCircle2 size={17} /><b>Issue confirmed</b><small>Evidence observed at location</small></button>
          <button className={outcome === 'not_found' ? 'selected' : ''} onClick={() => setOutcome('not_found')}><Search size={17} /><b>Not found</b><small>Candidate signal should reduce</small></button>
          <button className={outcome === 'revisit' ? 'selected' : ''} onClick={() => setOutcome('revisit')}><Clock3 size={17} /><b>Needs revisit</b><small>Keep mission active</small></button>
        </div>
        <label className="form-label">Field note<textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What did the team observe? Add a short, non-identifying note." rows={3} /></label>
        <div className="dialog-actions"><button className="button button-quiet" onClick={onClose}>Cancel</button><button className="button button-primary" onClick={() => onSubmit(mission.id, outcome, note)}><FileCheck2 size={15} /> Save field result</button></div>
      </div>
    </div>
  )
}

function ResolutionDialog({ mission, area, onClose, onSubmit }: { mission: Mission; area: Area; onClose: () => void; onSubmit: (id: string, note: string) => void }) {
  const [note, setNote] = useState('')
  return (
    <div className="modal-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-card" role="dialog" aria-modal="true" aria-labelledby="resolution-title">
        <div className="dialog-top"><div><div className="panel-kicker">WARDQUEST · RESOLUTION CHECK</div><h2 id="resolution-title">Was the fix verified?</h2></div><button className="icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <div className="verify-location"><MapPin size={15} /><b>{area.code} · {area.name}</b><span>{mission.issueType}</span></div>
        <div className="resolution-explainer"><ShieldCheck size={16} /><span>This bonus is for a documented, verified resolution—not another complaint or a prediction.</span></div>
        <label className="form-label">Resolution evidence<textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What changed, and how was the fix checked?" rows={3} /></label>
        <div className="dialog-actions"><button className="button button-quiet" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={note.trim().length < 5} onClick={() => onSubmit(mission.id, note)}><CheckCircle2 size={15} /> Confirm resolution</button></div>
      </div>
    </div>
  )
}

function categoryClass(type: IssueType) {
  if (type === 'Solid waste') return 'category-waste'
  if (type === 'Blocked drain' || type === 'Stagnant water') return 'category-water'
  if (type === 'Road damage') return 'category-road'
  return 'category-light'
}

export default App
