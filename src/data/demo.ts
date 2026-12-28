export type IssueType = 'Solid waste' | 'Blocked drain' | 'Road damage' | 'Stagnant water' | 'Streetlight'
export type Channel = 'Sahaaya app' | 'WhatsApp' | 'Helpline'

export interface Area {
  id: string
  code: string
  name: string
  row: number
  col: number
  reportingAccess: number
  marketPressure: number
  assetRisk: number
  rainExposure: number
  fieldSignal: number
  osmCoverage: number
  groundTruth: IssueType | null
}

export interface Report {
  id: string
  areaId: string
  category: IssueType
  text: string
  daysAgo: number
  severity: number
  channel: Channel
  duplicateTruthGroup: string | null
}

export type MissionStatus = 'queued' | 'in_progress' | 'verified'
export type MissionOutcome = 'confirmed' | 'not_found' | 'revisit'
export type MissionType = 'Blind Spot Inspection' | 'Duplicate Detective' | 'Sanitation Scout'

export interface Mission {
  id: string
  areaId: string
  missionType: MissionType
  issueType: IssueType | null
  status: MissionStatus
  outcome: MissionOutcome | null
  assignedTo: string
  createdLabel: string
  note: string
  priority: number
  resolutionConfirmed: boolean
  resolutionNote: string
  pointsAwarded: number
  badges: string[]
}

import scenario from '../../backend/app/demo_scenario.json'

export const DEMO_AREAS = scenario.areas as Area[]
export const DEMO_REPORTS = scenario.reports as Report[]
export const INITIAL_MISSIONS = scenario.missions as Mission[]
