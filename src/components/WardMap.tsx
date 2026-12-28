import { MapPinned } from 'lucide-react'
import type { Area } from '../data/demo'
import type { ScoredArea } from '../lib/analysis'

interface WardMapProps {
  areas: Area[]
  scored: ScoredArea[]
  reportMode: 'volume' | 'need'
  selectedAreaId: string
  onSelect: (areaId: string) => void
}

function polygonPath(x: number, y: number, width: number, height: number) {
  return `M ${x + 7} ${y + 3} L ${x + width - 13} ${y} L ${x + width} ${y + 12} L ${x + width - 4} ${y + height - 9} L ${x + 16} ${y + height} L ${x} ${y + height - 16} Z`
}

function cellFill(score: number, mode: 'volume' | 'need') {
  if (mode === 'volume') {
    if (score > 2.4) return '#59786c'
    if (score > 1.4) return '#98ad9f'
    if (score > 0.4) return '#cbd4ca'
    return '#ebe9df'
  }
  if (score > 0.69) return '#c26c4c'
  if (score > 0.61) return '#d69b59'
  if (score > 0.52) return '#e8d59e'
  return '#e8e9df'
}

export default function WardMap({ areas, scored, reportMode, selectedAreaId, onSelect }: WardMapProps) {
  const scoreById = new Map(scored.map((item) => [item.area.id, item]))
  const width = 163
  const height = 119
  const xStart = 27
  const yStart = 51
  const xGap = 184
  const yGap = 144

  return (
    <div className="ward-map-wrap">
      <svg className="ward-map" viewBox="0 0 780 500" role="img" aria-label="Schematic ward map with selectable neighbourhoods">
        <path className="map-road" d="M 10 188 C 145 171 258 203 385 187 S 646 174 772 191" />
        <path className="map-road map-road-secondary" d="M 220 26 C 212 126 233 255 214 475" />
        <path className="map-road map-road-secondary" d="M 584 26 C 568 137 601 306 579 477" />
        <text className="map-road-label" x="343" y="190">MARKET SPINE</text>
        <text className="map-north" x="738" y="40">N ↑</text>

        {areas.map((area) => {
          const item = scoreById.get(area.id)
          if (!item) return null
          const x = xStart + area.col * xGap
          const y = yStart + area.row * yGap
          const score = reportMode === 'volume' ? item.baselineScore : item.score
          const fill = cellFill(score, reportMode)
          const selected = area.id === selectedAreaId
          const localReports = item.reports.length
          return (
            <g
              key={area.id}
              className={`map-cell ${selected ? 'is-selected' : ''}`}
              role="button"
              aria-label={`${area.name}, ${localReports} reports, ${Math.round(item.score * 100)} priority score`}
              tabIndex={0}
              onClick={() => onSelect(area.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') onSelect(area.id)
              }}
            >
              <path d={polygonPath(x, y, width, height)} fill={fill} className="map-cell-shape" />
              <text x={x + 13} y={y + 25} className={`map-cell-code ${selected ? 'selected-text' : ''}`}>{area.code}</text>
              <text x={x + 13} y={y + 48} className={`map-cell-name ${selected ? 'selected-text' : ''}`}>
                {area.name.length > 19 ? `${area.name.slice(0, 18)}…` : area.name}
              </text>
              {reportMode === 'volume' ? (
                <g>
                  <circle cx={x + width - 25} cy={y + 26} r="13" className={`report-count ${localReports > 1 ? 'report-count-hot' : ''}`} />
                  <text x={x + width - 25} y={y + 30} textAnchor="middle" className="report-count-text">{localReports}</text>
                </g>
              ) : (
                <g>
                  <circle cx={x + width - 25} cy={y + 26} r="13" className="priority-dot" />
                  <text x={x + width - 25} y={y + 30} textAnchor="middle" className="priority-dot-text">{Math.round(item.score * 100)}</text>
                </g>
              )}
              <text x={x + 13} y={y + height - 13} className="map-cell-footnote">
                {area.reportingAccess < 0.4 ? 'fewer reports' : area.reportingAccess > 0.7 ? 'more reports' : 'some reports'}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="map-bottomline">
          <span className="schematic-note"><MapPinned size={13} /> Example ward · 12 neighbourhoods</span>
        <span className="map-scale">
          <i className={reportMode === 'volume' ? 'scale-volume' : 'scale-low'} />
          {reportMode === 'volume' ? 'Fewer complaints' : 'Lower priority'}
          <span className="scale-separator">—</span>
          <i className={reportMode === 'volume' ? 'scale-volume-high' : 'scale-high'} />
          {reportMode === 'volume' ? 'More complaints' : 'Check sooner'}
        </span>
      </div>
    </div>
  )
}
