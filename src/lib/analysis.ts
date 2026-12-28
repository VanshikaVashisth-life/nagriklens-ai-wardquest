import type { Area, IssueType, Mission, Report } from '../data/demo'

export interface ScoredArea {
  area: Area
  reports: Report[]
  needEvidence: number
  reportEvidence: number
  reportingGap: number
  score: number
  baselineScore: number
  confidence: number
}

export interface DuplicateGroup {
  key: string
  reports: Report[]
  isDuplicate: boolean
  similarity: number
}

const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n))

export function scoreAreas(areas: Area[], reports: Report[]): ScoredArea[] {
  return areas.map((area) => {
    const localReports = reports.filter((report) => report.areaId === area.id)
    const maxSeverity = localReports.length ? Math.max(...localReports.map((report) => report.severity)) / 5 : 0
    const uniqueCategories = new Set(localReports.map((report) => report.category)).size

    // The main signal is independent of complaint volume. Reporting access is a small context adjustment only.
    const needEvidence =
      area.marketPressure * 0.32 +
      area.assetRisk * 0.28 +
      area.rainExposure * 0.2 +
      area.fieldSignal * 0.2
    const reportEvidence = localReports.length
      ? clamp(maxSeverity * 0.62 + Math.min(uniqueCategories, 3) / 3 * 0.38)
      : 0
    const reportingGap = 1 - area.reportingAccess
    const score = clamp(needEvidence * 0.65 + reportEvidence * 0.2 + reportingGap * 0.15)
    const baselineScore = localReports.length
      ? localReports.length * 0.75 + maxSeverity * 0.25
      : 0
    const confidence = clamp(area.osmCoverage)

    return { area, reports: localReports, needEvidence, reportEvidence, reportingGap, score, baselineScore, confidence }
  })
}

export function getEvidence(area: Area, scored: ScoredArea): string[] {
  const signals: { label: string; strength: number }[] = [
    { label: 'A recent field note supports a closer look', strength: area.fieldSignal },
    { label: 'Busy market or high foot traffic', strength: area.marketPressure },
    { label: 'Infrastructure may be vulnerable', strength: area.assetRisk },
    { label: 'Area is exposed to heavy rain', strength: area.rainExposure },
    { label: 'Map information is available', strength: area.osmCoverage },
  ]
  const chosen = signals.filter((signal) => signal.strength >= 0.62).sort((a, b) => b.strength - a.strength).slice(0, 3)
  if (area.reportingAccess < 0.4 && scored.reports.length < 2) {
    chosen.push({ label: 'People here may be less likely to report (context only)', strength: area.reportingAccess })
  }
  if (!chosen.length) chosen.push({ label: 'Limited evidence — inspect only if capacity allows', strength: 0.2 })
  return chosen.map((signal) => signal.label)
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((word) => word.length > 2))
}

export function textJaccard(a: string, b: string): number {
  const left = tokens(a)
  const right = tokens(b)
  const intersection = [...left].filter((word) => right.has(word)).length
  const union = new Set([...left, ...right]).size
  return union ? intersection / union : 0
}

export function findDuplicateGroups(reports: Report[]): DuplicateGroup[] {
  const unseen = new Set(reports.map((report) => report.id))
  const byId = new Map(reports.map((report) => [report.id, report]))
  const groups: DuplicateGroup[] = []

  while (unseen.size) {
    const seedId = [...unseen][0]
    const seed = byId.get(seedId)!
    const stack = [seed]
    const memberIds = new Set([seed.id])
    unseen.delete(seed.id)
    let strongestSimilarity = 0

    while (stack.length) {
      const current = stack.pop()!
      for (const candidateId of [...unseen]) {
        const candidate = byId.get(candidateId)!
        const sameTopic = current.category === candidate.category
        const samePlace = current.areaId === candidate.areaId
        const closeInTime = Math.abs(current.daysAgo - candidate.daysAgo) <= 7
        const similarity = textJaccard(current.text, candidate.text)
        const likelyDuplicate = sameTopic && closeInTime && (samePlace || similarity >= 0.28) && (samePlace || similarity >= 0.42)
        if (likelyDuplicate) {
          strongestSimilarity = Math.max(strongestSimilarity, similarity)
          memberIds.add(candidate.id)
          unseen.delete(candidate.id)
          stack.push(candidate)
        }
      }
    }

    const members = [...memberIds].map((id) => byId.get(id)!).sort((a, b) => a.daysAgo - b.daysAgo)
    groups.push({
      key: members.map((report) => report.id).sort().join('-'),
      reports: members,
      isDuplicate: members.length > 1,
      similarity: strongestSimilarity,
    })
  }

  return groups.sort((a, b) => Number(b.isDuplicate) - Number(a.isDuplicate) || b.reports.length - a.reports.length)
}

function pairKey(a: string, b: string): string {
  return [a, b].sort().join('::')
}

function duplicateF1(reports: Report[], groups: DuplicateGroup[]): number {
  const truthPairs = new Set<string>()
  const predictedPairs = new Set<string>()
  const truthGroups = new Map<string, string[]>()
  for (const report of reports) {
    if (!report.duplicateTruthGroup) continue
    const list = truthGroups.get(report.duplicateTruthGroup) ?? []
    list.push(report.id)
    truthGroups.set(report.duplicateTruthGroup, list)
  }
  for (const ids of truthGroups.values()) {
    for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) truthPairs.add(pairKey(ids[i], ids[j]))
  }
  for (const group of groups.filter((item) => item.isDuplicate)) {
    const ids = group.reports.map((report) => report.id)
    for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) predictedPairs.add(pairKey(ids[i], ids[j]))
  }
  if (!truthPairs.size && !predictedPairs.size) return 1
  const truePositive = [...predictedPairs].filter((pair) => truthPairs.has(pair)).length
  const precision = predictedPairs.size ? truePositive / predictedPairs.size : 0
  const recall = truthPairs.size ? truePositive / truthPairs.size : 0
  return precision + recall ? (2 * precision * recall) / (precision + recall) : 0
}

function ranking(scored: ScoredArea[], kind: 'nagrik' | 'reports'): ScoredArea[] {
  return [...scored].sort((a, b) => {
    const difference = kind === 'nagrik' ? b.score - a.score : b.baselineScore - a.baselineScore
    return difference || a.area.name.localeCompare(b.area.name)
  })
}

export interface EvaluationMetrics {
  k: number
  truthCount: number
  baselinePrecision: number
  baselineRecall: number
  nagrikPrecision: number
  nagrikRecall: number
  baselineLowAccessRecall: number
  baselineHighAccessRecall: number
  nagrikLowAccessRecall: number
  nagrikHighAccessRecall: number
  baselineRecallGap: number
  nagrikRecallGap: number
  duplicateF1: number
  verifiedRate: number
  baselineTop: ScoredArea[]
  nagrikTop: ScoredArea[]
}

function groupRecallAtK(top: ScoredArea[], all: ScoredArea[], truthIds: Set<string>, isLowAccess: boolean): number {
  const group = all.filter((item) => (item.area.reportingAccess < 0.5) === isLowAccess && truthIds.has(item.area.id))
  if (!group.length) return 0
  return group.filter((item) => top.some((ranked) => ranked.area.id === item.area.id)).length / group.length
}

export function evaluate(areas: Area[], reports: Report[], missions: Mission[], k = 5): EvaluationMetrics {
  const scored = scoreAreas(areas, reports)
  const baselineTop = ranking(scored, 'reports').slice(0, k)
  const nagrikTop = ranking(scored, 'nagrik').slice(0, k)
  const truthIds = new Set(areas.filter((area) => area.groundTruth !== null).map((area) => area.id))
  const baselineHits = baselineTop.filter((item) => truthIds.has(item.area.id)).length
  const nagrikHits = nagrikTop.filter((item) => truthIds.has(item.area.id)).length
  const lowBase = groupRecallAtK(baselineTop, scored, truthIds, true)
  const highBase = groupRecallAtK(baselineTop, scored, truthIds, false)
  const lowNagrik = groupRecallAtK(nagrikTop, scored, truthIds, true)
  const highNagrik = groupRecallAtK(nagrikTop, scored, truthIds, false)
  const completed = missions.filter((mission) => mission.status === 'verified').length
  const verifiedRate = missions.length ? completed / missions.length : 0
  return {
    k,
    truthCount: truthIds.size,
    baselinePrecision: baselineHits / k,
    baselineRecall: truthIds.size ? baselineHits / truthIds.size : 0,
    nagrikPrecision: nagrikHits / k,
    nagrikRecall: truthIds.size ? nagrikHits / truthIds.size : 0,
    baselineLowAccessRecall: lowBase,
    baselineHighAccessRecall: highBase,
    nagrikLowAccessRecall: lowNagrik,
    nagrikHighAccessRecall: highNagrik,
    baselineRecallGap: Math.abs(lowBase - highBase),
    nagrikRecallGap: Math.abs(lowNagrik - highNagrik),
    duplicateF1: duplicateF1(reports, findDuplicateGroups(reports)),
    verifiedRate,
    baselineTop,
    nagrikTop,
  }
}

export function rankAreas(scored: ScoredArea[], kind: 'nagrik' | 'reports'): ScoredArea[] {
  return ranking(scored, kind)
}

export function getOutcomeLabel(type: IssueType | null): string {
  return type ?? 'No known issue in test set'
}
