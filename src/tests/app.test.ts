import type { On, PluginOptions, ProcessRunResult, SessionUsage } from 'claude-code'
import { describe, expect, mock, test, type Engine } from 'claude-code/testing'
import { buildAppRows } from '../hooks/app'
import { parseWorktreeName } from '../hooks/paths'
import { resolveSettings } from '../hooks/settings'
import { buildLines, type Snapshot } from '../hooks/widgets'

const NOW = Date.parse('2026-01-01T00:00:00Z')
const MINUTE = 60_000
const IN_2H_25M = '2026-01-01T02:25:00Z'

function snapshot(over: Partial<Snapshot> = {}, percents: { context?: number; fiveH?: number } = {}): Snapshot {
  return {
    usage: {
      context: { tokens: 80_000, window: 200_000, percent: percents.context ?? 40 },
      rateLimits: [{ kind: 'five_hour', percentUsed: percents.fiveH ?? 12.9, resetsAt: IN_2H_25M }],
      cost: { usd: 1.234 },
      promptCache: { isWarm: true, expiresAt: NOW + 48 * MINUTE, ttl: '1h' },
    },
    model: 'claude-opus-5-5',
    root: '/work/cc-usage',
    branch: 'main',
    worktree: '',
    repoSlug: null,
    homes: [],
    language: 'en',
    now: NOW,
    ...over,
  }
}

const rowsOf = (s: Snapshot, options: PluginOptions = {}) => buildAppRows(s, resolveSettings(options))

describe('buildAppRows', () => {
  test('기본 배치는 사용량만, 50% 이하는 success 색으로 만든다', () => {
    expect(rowsOf(snapshot())).toEqual([
      [
        { kind: 'text', text: 'cache 48m' },
        { kind: 'meter', label: '', percent: 40, fill: 40, width: 7, color: 'success', note: '80K' },
        { kind: 'meter', label: '5h', percent: 12, fill: 12, width: 5, color: 'success', note: '(2h 25m)' },
        { kind: 'text', text: '$1.23', color: 'suggestion' },
      ],
    ])
  })

  for (const [percent, color] of [
    [50, 'success'],
    [51, 'warning'],
    [80, 'warning'],
    [81, 'error'],
  ] as const) {
    test(`한도 ${percent}%의 색은 ${color}이고 남은 시간은 늘 붙는다`, () => {
      expect(rowsOf(snapshot({}, { fiveH: percent }), { appLayout: 'R' })).toEqual([
        [
          {
            kind: 'meter',
            label: '5h',
            percent,
            fill: percent,
            width: 5,
            color,
            note: '(2h 25m)',
          },
        ],
      ])
    })
  }

  test('한국어 라벨과 남은 시간', () => {
    const [row] = rowsOf(snapshot({ language: 'ko' }, { fiveH: 60 }), { appLayout: 'CR' })
    expect(row!.map((i) => (i.kind === 'meter' ? [i.label, i.note] : []))).toEqual([
      ['', '80K'],
      ['5시간', '(2시간 25분)'],
    ])
  })

  test('100%를 넘으면 숫자는 그대로, 막대는 가득 찬 만큼만 채운다', () => {
    expect(rowsOf(snapshot({}, { fiveH: 130 }), { appLayout: 'R' })[0]![0]).toMatchObject({ percent: 130, fill: 100 })
  })

  test('컨텍스트 토큰 수의 색은 퍼센트와 따로 터미널과 같은 경계로 정한다', () => {
    const noteOf = (tokens: number) => {
      const usage = { context: { tokens, window: 1_000_000, percent: 10 }, rateLimits: [] } as never
      const item = rowsOf(snapshot({ usage }), { appLayout: 'C' })[0]![0]!
      return item.kind === 'meter' ? [item.note, item.color, item.noteColor] : []
    }
    expect(noteOf(255_999)[2]).toBeUndefined()
    expect(noteOf(256_000)[2]).toBe('warning')
    expect(noteOf(512_000)[2]).toBe('error')
    expect(noteOf(512_000)[1]).toBe('success')
  })

  test('worktree 위젯은 worktree 이름 (브랜치), worktree가 아니면 브랜치만, 둘 다 없으면 생략이다', () => {
    const textOf = (over: Partial<Snapshot>) => rowsOf(snapshot(over), { appLayout: 'W' })
    expect(textOf({ worktree: 'fix-band', branch: 'claude/fix-band' })).toEqual([[{ kind: 'text', text: 'fix-band (claude/fix-band)' }]])
    expect(textOf({ worktree: 'fix-band', branch: '' })).toEqual([[{ kind: 'text', text: 'fix-band' }]])
    expect(textOf({})).toEqual([[{ kind: 'text', text: 'main' }]])
    expect(textOf({ branch: '' })).toEqual([])
  })

  test('캐시 위젯은 남은 시간을, 수명의 20% 이하면 warning 색으로, 만료되면 cache expired를 보이고 늘 영어다', () => {
    const itemOf = (promptCache: SessionUsage['promptCache'], language: 'en' | 'ko' = 'en') => {
      const usage = { context: { window: 200_000 }, rateLimits: [], promptCache }
      return rowsOf(snapshot({ usage, language }), { appLayout: 'K' })[0]?.[0]
    }
    const hour = (left: number) => ({ isWarm: true, expiresAt: NOW + left, ttl: '1h' }) as const
    expect(itemOf(hour(12 * MINUTE + 1))).toEqual({ kind: 'text', text: 'cache 12m' })
    expect(itemOf(hour(12 * MINUTE))).toEqual({ kind: 'text', text: 'cache 12m', color: 'warning' })
    expect(itemOf({ ...hour(2 * MINUTE), ttl: '5m' })).toEqual({ kind: 'text', text: 'cache 2m' })
    expect(itemOf({ ...hour(MINUTE - 1), ttl: '5m' })).toEqual({ kind: 'text', text: 'cache <1m', color: 'warning' })
    expect(itemOf(hour(0))).toEqual({ kind: 'text', text: 'cache expired', color: 'warning' })
    expect(itemOf({ isWarm: false, expiresAt: NOW - 1, ttl: '1h' })).toEqual({ kind: 'text', text: 'cache expired', color: 'warning' })
    expect(itemOf(hour(48 * MINUTE), 'ko')).toEqual({ kind: 'text', text: 'cache 48m' })
    expect(itemOf(hour(-1), 'ko')).toEqual({ kind: 'text', text: 'cache expired', color: 'warning' })
    expect(itemOf({ isWarm: false, ttl: '1h' })).toBeUndefined()
    expect(itemOf(undefined)).toBeUndefined()
  })

  test('터미널도 layout에 K를 넣으면 캐시 위젯을 그린다', () => {
    const lines = buildLines(snapshot(), resolveSettings({ layout: 'K' }))
    expect(lines.map((line) => line.map((p) => p.text).join(''))).toEqual(['cache 48m'])
  })

  test('첫 응답 전에는 컨텍스트 값이 없고, 사용량이 없으면 줄도 없다', () => {
    const usage = { context: { tokens: undefined, window: 200_000, percent: undefined }, rateLimits: [] } as never
    expect(rowsOf(snapshot({ usage }), { appLayout: 'C' })).toEqual([[{ kind: 'meter', label: '', percent: null, fill: 0, width: 7, note: '' }]])
    expect(rowsOf(snapshot({ usage: null }))).toEqual([])
  })

  test('appLayout의 줄과 순서를 따르고 disabledWidgets는 뺀다', () => {
    const rows = rowsOf(snapshot(), { appLayout: 'NM|C$', disabledWidgets: 'C' })
    expect(rows).toEqual([
      [
        { kind: 'text', text: 'cc-usage (main)' },
        { kind: 'text', text: '◆ claude-opus-5-5' },
      ],
      [{ kind: 'text', text: '$1.23', color: 'suggestion' }],
    ])
  })
})

const USAGE: SessionUsage = {
  startedAt: 0,
  context: { tokens: 80_000, window: 200_000, percent: 40 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 12 },
    { kind: 'seven_day', percentUsed: 62 },
  ],
  cost: { usd: 1.23 },
  promptCache: { isWarm: false, expiresAt: 0, ttl: '1h' },
}

const PROPS = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 20,
  bodyColumns: 200,
  scroll: { offset: 0, bodyRows: 20 },
  view: {},
}

test('git-dir이 공용 git-dir과 다를 때만 worktree 이름을 뽑는다', () => {
  expect(parseWorktreeName('/r/.git/worktrees/x\n/r/.git\n/wt/fix-band\n')).toBe('fix-band')
  expect(parseWorktreeName('/r/.git\n/r/.git\n/r\n')).toBe('')
  expect(parseWorktreeName('')).toBe('')
})

test('데스크톱도 appLayout에 W를 넣으면 연결된 worktree의 이름과 브랜치를 그린다', { options: { appLayout: 'WC' } }, async ($, on) => {
  on('process.run', async (_$, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv[1] === 'branch' ? 'claude/fix-band\n' : '/r/.git/worktrees/x\n/r/.git\n/wt/fix-band\n',
      stderr: '',
    } as ProcessRunResult,
  }))
  const drawn = await drawnOn($, on, 'desktop')
  expect(drawn).toContain('"fix-band (claude/fix-band)"')
  expect(drawn.indexOf('fix-band')).toBeLessThan(drawn.indexOf('40%'))
})

async function drawnOn($: Engine, on: On, surface: 'terminal' | 'desktop') {
  mock.clock(on)
  mock.env(on, {})
  on('session.usage', async () => ({ value: USAGE }))
  on('session.model', async () => ({ value: 'claude-opus-5-5' }))
  on('session.root', async () => ({ value: '/work/cc-usage' }))
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/cc-usage', surface, isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'cc-usage-mod', surface, component: 'AbovePrompt', props: PROPS })
  return JSON.stringify(await ui.drawn())
}

test('데스크톱은 글자 막대 없이 Box 막대와 앱 테마 색으로 그린다', async ($, on) => {
  const drawn = await drawnOn($, on, 'desktop')
  for (const ch of ['█', '░', '◆', 'Context']) expect(drawn).not.toContain(ch)
  for (const part of ['"40%"', '"62%"', '"success"', '"warning"', '"suggestion"', '"promptBorder"', '$1.23', 'cache expired']) expect(drawn).toContain(part)
})

test('데스크톱의 구분자는 항목 사이에만 있다', async ($, on) => {
  expect((await drawnOn($, on, 'desktop')).split('│').length - 1).toBe(4)
})

test('데스크톱도 separator 설정을 따른다', { options: { separator: 'space' } }, async ($, on) => {
  expect(await drawnOn($, on, 'desktop')).not.toContain('│')
})

test('앱 막대 폭은 컨텍스트 7, 한도 5가 기본이고 잘못된 값이면 기본값으로 돌아간다', () => {
  expect(resolveSettings({}).appBarWidth).toBe(7)
  expect(resolveSettings({ appBarWidth: 3, contextBarWidth: 12 }).appBarWidth).toBe(3)
  expect(resolveSettings({}).appLimitBarWidth).toBe(5)
  for (const w of [0, 41, 2.5]) {
    expect(resolveSettings({ appBarWidth: w }).appBarWidth).toBe(7)
    expect(resolveSettings({ appLimitBarWidth: w }).appLimitBarWidth).toBe(5)
  }
})

test('데스크톱 막대 폭은 컨텍스트와 한도가 각자의 설정을 따른다', { options: { appBarWidth: 3, appLimitBarWidth: 2, contextBarWidth: 12 } }, async ($, on) => {
  const drawn = await drawnOn($, on, 'desktop')
  expect(drawn.split('"width":3').length - 1).toBe(1)
  expect(drawn.split('"width":2').length - 1).toBe(2)
  expect(drawn).not.toContain('"width":12')
})

test('터미널은 글자 막대와 구분자를 그대로 쓴다', async ($, on) => {
  const drawn = await drawnOn($, on, 'terminal')
  expect(drawn).toContain('█')
  expect(drawn).not.toContain('promptBorder')
})
