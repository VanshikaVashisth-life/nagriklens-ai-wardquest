import { describe, expect, it } from 'vitest'
import { DEMO_AREAS, DEMO_REPORTS, INITIAL_MISSIONS } from '../data/demo'
import { evaluate, findDuplicateGroups, rankAreas, scoreAreas } from './analysis'

describe('NagrikLens synthetic evaluation', () => {
  it('ranks independently evidenced low-reporting issue locations ahead of the reports-only baseline', () => {
    const scores = scoreAreas(DEMO_AREAS, DEMO_REPORTS)
    const baseline = rankAreas(scores, 'reports').slice(0, 5)
    const proposal = rankAreas(scores, 'nagrik').slice(0, 5)
    const truth = new Set(DEMO_AREAS.filter((area) => area.groundTruth).map((area) => area.id))
    const baselineHits = baseline.filter((item) => truth.has(item.area.id)).length
    const proposalHits = proposal.filter((item) => truth.has(item.area.id)).length

    expect(proposalHits).toBeGreaterThan(baselineHits)
  })

  it('reduces the low-access versus high-access recall gap in the demo scenario', () => {
    const result = evaluate(DEMO_AREAS, DEMO_REPORTS, INITIAL_MISSIONS, 5)
    expect(result.nagrikRecallGap).toBeLessThan(result.baselineRecallGap)
  })

  it('groups the known duplicate reports without treating every quiet area as an issue', () => {
    const groups = findDuplicateGroups(DEMO_REPORTS)
    expect(groups.filter((group) => group.isDuplicate)).toHaveLength(4)
    const f1 = evaluate(DEMO_AREAS, DEMO_REPORTS, INITIAL_MISSIONS).duplicateF1
    expect(f1).toBeGreaterThan(0.85)
    expect(f1).toBeLessThan(1)
  })
})
