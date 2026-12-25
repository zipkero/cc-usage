// 터미널이 아닌 화면(데스크톱 앱 등)에 그릴 항목을 만든다.
// 이 화면들은 비례폭 글꼴로 그려 글자 막대와 칸 수 줄 맞춤이 어긋나므로, 막대는 register.ts가 Box로 그린다.
// $·런타임 import 없는 순수 계층이라 테스트가 직접 import한다.
import type { ThemeKey } from 'claude-code'
import { formatTimeRemaining } from './i18n'
import type { Settings } from './settings'
import { percentRole, tokenRole } from './themes'
import { formatTokens, promptCacheStatus, RATE_LIMIT_KINDS, renderWidget, type Snapshot } from './widgets'

// color가 없으면 흐린 기본 글자색이다
export type AppMeter = {
  kind: 'meter'
  // 컨텍스트는 이름 없이 막대와 숫자만 보인다
  label: string
  // null이면 아직 값이 없다
  percent: number | null
  // 막대를 채울 정수 퍼센트(0–100)
  fill: number
  // 막대 전체 폭(칸)
  width: number
  color?: ThemeKey
  // 퍼센트 뒤에 붙는 글자(컨텍스트는 토큰 수, 한도는 리셋까지 남은 시간). 보일 것이 없으면 빈 문자열이다
  note: string
  noteColor?: ThemeKey
}

export type AppText = { kind: 'text'; text: string; color?: ThemeKey }

export type AppItem = AppMeter | AppText

// 테마 표 대신 엔진의 테마 키를 쓴다 — 앱의 라이트·다크 모드를 따라가는 색은 이것뿐이다
const LEVEL_COLORS = { safe: 'success', secondary: undefined, warning: 'warning', danger: 'error' } as const

// 퍼센트 단계 색(초록·경고·오류)과 겹치지 않는 색이다
const COST_COLOR: ThemeKey = 'suggestion'

export function buildAppRows(s: Snapshot, settings: Settings): AppItem[][] {
  return settings.appLines
    .map((ids) =>
      ids.flatMap((id): AppItem[] => {
        if (settings.disabled.has(id)) return []
        if (id === 'context') {
          if (!s.usage) return []
          const { percent, tokens } = s.usage.context
          // 터미널처럼 퍼센트가 아직 없으면 토큰 수도 보이지 않는다
          if (percent === undefined || tokens === undefined) return [meter('', percent ?? null, '', settings.appBarWidth)]
          const noteColor = LEVEL_COLORS[tokenRole(tokens)]
          return [{ ...meter('', percent, formatTokens(tokens), settings.appBarWidth), ...(noteColor && { noteColor }) }]
        }
        if (id === 'promptCache') {
          const cache = promptCacheStatus(s)
          return cache ? [{ kind: 'text', text: cache.text, ...(cache.isLow && { color: LEVEL_COLORS.warning }) }] : []
        }
        const def = RATE_LIMIT_KINDS[id]
        if (def) {
          const rl = s.usage?.rateLimits.find((r) => r.kind === def.kind)
          if (!rl) return []
          const remaining = rl.resetsAt ? formatTimeRemaining(Date.parse(rl.resetsAt) - s.now, s.language) : ''
          return [meter(def.label(s.language), Math.floor(rl.percentUsed), remaining && '(' + remaining + ')', settings.appLimitBarWidth)]
        }
        const text = renderWidget(id, s, settings)?.map((p) => p.text).join('')
        return text ? [{ kind: 'text', text, ...(id === 'cost' && { color: COST_COLOR }) }] : []
      }),
    )
    .filter((row) => row.length > 0)
}

function meter(label: string, percent: number | null, note: string, width: number): AppMeter {
  const color = percent === null ? undefined : LEVEL_COLORS[percentRole(percent)]
  return {
    kind: 'meter',
    label,
    percent,
    fill: Math.min(100, Math.max(0, Math.round(percent ?? 0))),
    width,
    ...(color && { color }),
    note,
  }
}
