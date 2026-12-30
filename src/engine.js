import { analyzeStyle, effectiveStyle } from './style.js'
import {
  CATEGORIES,
  PUSH_PROVIDERS,
  STATUSES,
  defaultSchedule,
  hasPushCredentials,
  isPushVerified,
  pushFingerprint,
} from './state.js'
import {
  formatReportDate,
  isoWeekdayOfDate,
  isValidTime,
  localDate,
  minutesOf,
  partsInTimeZone,
} from './time.js'
import { asInt, asLine, asString, clone, hashObject, newId, normalizeBaseUrl, nowIso } from './util.js'

const LOCKED_STATUSES = new Set(['sent', 'sending', 'unknown'])
const SENDING_STALE_MS = 180_000

function fail(message, code = 'BAD_REQUEST') {
  const error = new Error(message)
  error.code = code
  return error
}

export function isLocked(day) {
  return LOCKED_STATUSES.has(day?.status)
}

export function isReportStale(state, day) {
  return Boolean(day?.report && day.report.sourceHash !== computeInputHash(state, day))
}

function assertEditable(day) {
  if (isLocked(day)) throw fail('这份报告正在推送或已经推送，不能修改。', 'LOCKED')
}

function emptyDay(date, now) {
  const stamp = nowIso(now)
  return {
    date,
    createdAt: stamp,
    inputsUpdatedAt: stamp,
    items: [],
    extra: '',
    highlights: '',
    issues: '',
    tomorrow: '',
    attendance: { expected: '', actual: '', absent: '' },
    report: null,
    status: 'new',
    attempts: 0,
    autoAttempts: 0,
    lastAttemptAt: null,
    nextAttemptAt: null,
    autoSuppressed: false,
    reviewRequired: false,
    errorCode: '',
    errorMessage: '',
    skippedReason: '',
    sentAt: null,
    sentBy: '',
    ack: null,
    lastResult: null,
    jobId: null,
    jobStartedAt: null,
    jobAuto: false,
  }
}

function timetableActual(entry) {
  const course = asLine(entry.course, 80) || '日语'
  const period = asLine(entry.period, 40)
  const topic = asLine(entry.topic, 300)
  return `${asLine(entry.className, 80)}：${course}${period ? `（${period}）` : ''}${topic ? `，${topic}` : ''}`
}

export function syncDay(state, date, now = new Date()) {
  const day = state.days[date]
  if (!day) return null
  if (isLocked(day)) return day
  const existing = new Map(day.items.map((item) => [`${item.source}:${item.sourceId}`, item]))
  const isoDay = isoWeekdayOfDate(date)
  const active = new Set()

  function upsert(key, fields) {
    active.add(key)
    const current = existing.get(key)
    if (current) {
      if (current.auto === true) Object.assign(current, fields)
      return current
    }
    const item = { id: newId('item'), source: fields.source, sourceId: fields.sourceId, ...fields, auto: true }
    day.items.push(item)
    existing.set(key, item)
    return item
  }

  for (const entry of state.timetable || []) {
    if (Number(entry.weekday) !== isoDay) continue
    const key = `timetable:${entry.id}`
    const actual = timetableActual(entry)
    upsert(key, {
      source: 'timetable',
      sourceId: entry.id,
      category: 'teaching',
      title: asLine(entry.className, 80),
      detail: actual,
      done: true,
      actual,
      course: asLine(entry.course, 80) || '日语',
      period: asLine(entry.period, 40),
      topic: asLine(entry.topic, 300),
      className: asLine(entry.className, 80),
    })
  }

  for (const flow of state.workflow || []) {
    if (flow.enabled === false) continue
    if (!Array.isArray(flow.days) || !flow.days.map(Number).includes(isoDay)) continue
    const key = `workflow:${flow.id}`
    const detail = asLine(flow.detail, 1000)
    const autoWrite = flow.autoWrite !== false
    const actual = autoWrite && flow.wording !== 'done' ? `按常规安排，${detail}` : detail
    upsert(key, {
      source: 'workflow',
      sourceId: flow.id,
      category: CATEGORIES.includes(flow.category) ? flow.category : 'other',
      title: asLine(flow.title, 120),
      detail,
      done: autoWrite,
      actual,
    })
  }

  day.items = day.items.filter((item) => {
    const key = `${item.source}:${item.sourceId}`
    return item.auto !== true || active.has(key)
  })
  return day
}

export function ensureDay(state, date, now = new Date()) {
  if (!state.days[date]) state.days[date] = emptyDay(date, now)
  if (!state.days[date].attendance || typeof state.days[date].attendance !== 'object') {
    state.days[date].attendance = { expected: '', actual: '', absent: '' }
  }
  return syncDay(state, date, now)
}

export function computeInputHash(state, day) {
  const style = effectiveStyle(state.style)
  return hashObject({
    date: day.date,
    items: day.items.map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.detail,
      category: item.category,
      done: Boolean(item.done),
      actual: item.actual || '',
    })),
    extra: day.extra || '',
    highlights: day.highlights || '',
    issues: day.issues || '',
    tomorrow: day.tomorrow || '',
    attendance: attendanceOf(day),
    profile: state.profile,
    style,
  })
}

function splitField(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•·]\s+|\d{1,2}[.、．)]\s*|[（(]\d{1,2}[）)]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*)/, '').trim())
    .filter(Boolean)
}

function attendanceOf(day) {
  const source = day?.attendance && typeof day.attendance === 'object' ? day.attendance : {}
  return {
    expected: asLine(source.expected, 20),
    actual: asLine(source.actual, 20),
    absent: asString(source.absent, 300).trim(),
  }
}

function attendanceText(day) {
  const { expected, actual, absent } = attendanceOf(day)
  if (!expected && !actual && !absent) return ''
  const parts = []
  if (expected) parts.push(`应到${expected}人`)
  if (actual) parts.push(`实到${actual}人`)
  if (absent) {
    parts.push(/^(无|没有|无缺勤|0)[。.]?$/.test(absent.trim()) ? '无缺勤' : `缺勤：${absent}`)
  } else if (expected && actual && expected === actual) {
    parts.push('无缺勤')
  }
  return parts.join('，')
}

function trimSentence(text) {
  return String(text || '').trim().replace(/[。．.!！?？；;，,\s]+$/g, '').trim()
}

function closeSentence(text) {
  const value = trimSentence(text)
  return value ? `${value}。` : ''
}

function timetableKind(item) {
  const course = asLine(item.course, 80)
  const raw = asString(item.actual, 2000) || asString(item.detail, 1000)
  const text = `${course} ${raw}`
  if (/监考/.test(text)) return 'invigilation'
  if (/一对一/.test(text)) return 'one'
  if (/晚自习/.test(text)) return 'evening-study'
  if (/晚读/.test(text)) return 'evening-reading'
  if (/早读|早自习/.test(text)) return 'morning-reading'
  return 'regular'
}

const TIMETABLE_LABELS = {
  regular: '日语正课',
  one: '一对一辅导',
  'morning-reading': '早读',
  'evening-reading': '晚读',
  'evening-study': '晚自习',
  invigilation: '监考',
}

function periodText(item) {
  const period = asLine(item.period, 40).split(/\s+/)[0].trim()
  if (period) {
    const match = period.match(/^([上下])午(\d+)$/)
    return match ? `${match[1]}午第${match[2]}节` : period
  }
  const raw = asString(item.actual, 2000) || asString(item.detail, 1000)
  const match = raw.match(/[（(]([^，,）)]+)[，,][^）)]*[）)]/)
  return match ? match[1].trim() : ''
}

function reportContentForItem(item) {
  if (item.source === 'timetable' && item.auto === true) {
    const topic = asLine(item.topic, 300)
    if (topic) return trimSentence(topic)
  }
  const raw = asString(item.actual, 2000).trim() || asString(item.detail, 1000).trim() || asLine(item.title, 120)
  return splitField(raw).map((piece) => {
    let text = piece.trim()
    if (item.source === 'timetable') {
      const bracketColon = text.match(/[)）]\s*[：:]\s*/)
      if (bracketColon) {
        text = text.slice(bracketColon.index + bracketColon[0].length)
      } else {
        const colon = text.indexOf('：')
        if (colon >= 0) text = text.slice(colon + 1).trim()
      }
      text = text.replace(/^(?:日语)?(?:早读|早自习|晚读|晚自习)\s*[（(][^）)]*[）)]\s*[，,：:]?\s*/, '')
      text = text.replace(/^日语\s*[（(][^）)]*[）)]\s*[，,：:]?\s*/, '')
    } else {
      const title = asLine(item.title, 120)
      if (title && text.startsWith(title)) {
        const rest = text.slice(title.length).replace(/^[\s：:，,、；;]+/, '').trim()
        if (rest) text = rest
      }
    }
    return trimSentence(text)
  }).filter(Boolean).join('；')
}

export function buildReportModel(state, day) {
  const style = effectiveStyle(state.style)
  const title = asLine(state.profile.title, 100) || asLine(style.title, 100) || '日语教师每日工作汇报'
  const dateLabel = formatReportDate(day.date, style)
  const rows = []
  const groups = new Map()

  function pushTimetableGroup(kind) {
    if (groups.has(kind)) return groups.get(kind)
    const row = { label: TIMETABLE_LABELS[kind] || '日语课程', detail: '', status: '已完成' }
    const group = { row, parts: [], periods: [] }
    rows.push(row)
    groups.set(kind, group)
    return group
  }

  for (const item of day.items || []) {
    if (!item.done) continue
    if (item.source === 'timetable') {
      const kind = timetableKind(item)
      const group = pushTimetableGroup(kind)
      const content = reportContentForItem(item)
      if (content && !group.parts.includes(content)) group.parts.push(content)
      if (kind === 'one') {
        const period = periodText(item)
        if (period && !group.periods.includes(period)) group.periods.push(period)
      }
      continue
    }
    const content = reportContentForItem(item)
    if (content) rows.push({ label: asLine(item.title, 120) || '工作', detail: closeSentence(content), status: '已完成' })
  }

  for (const [kind, group] of groups) {
    let detail = group.parts.join('；')
    if (kind === 'one' && group.periods.length) detail += `（${group.periods.join('、')}）`
    group.row.detail = closeSentence(detail)
  }

  const supplements = [
    ['其他工作', day.extra],
    ['工作亮点', day.highlights],
    ['问题与反思', day.issues],
    ['明日安排', day.tomorrow],
  ]
  for (const [label, value] of supplements) {
    const detail = closeSentence(splitField(value).map(trimSentence).filter(Boolean).join('；'))
    if (detail) rows.push({ label, detail, status: '—' })
  }

  return {
    version: 1,
    title,
    dateLabel,
    rows,
    attendance: attendanceText(day),
  }
}

export function buildReportText(state, day) {
  const model = buildReportModel(state, day)
  const cell = (value) => String(value || '').replace(/[\t\r\n]+/g, ' ').trim()
  const lines = [model.title, model.dateLabel, '']
  if (model.rows.length) {
    lines.push('序号\t工作项目\t工作内容\t完成情况')
    model.rows.forEach((row, index) => {
      lines.push(`${index + 1}\t${cell(row.label)}\t${cell(row.detail)}\t${cell(row.status)}`)
    })
  }
  if (model.attendance) lines.push('', `学生出勤：${model.attendance}`)
  return { text: lines.join('\n').trim(), empty: model.rows.length === 0, bulletCount: model.rows.length, table: model }
}

function setDraftAfterFix(day) {
  if (['new', 'blocked', 'skipped'].includes(day.status) && ['', 'empty_report', 'stale_report'].includes(day.errorCode || '')) {
    day.status = 'draft'
    day.errorCode = ''
    day.errorMessage = ''
    day.reviewRequired = false
    day.skippedReason = ''
    day.nextAttemptAt = null
  }
}

export function generateReport(state, date, now = new Date()) {
  const day = ensureDay(state, date, now)
  assertEditable(day)
  const built = buildReportText(state, day)
  day.report = {
    text: built.text,
    generatedAt: nowIso(now),
    edited: false,
    sourceHash: computeInputHash(state, day),
    empty: built.empty,
    table: built.table,
  }
  setDraftAfterFix(day)
  return day
}

export function setReportText(state, date, text, now = new Date()) {
  const day = ensureDay(state, date, now)
  assertEditable(day)
  if (!day.report) throw fail('请先生成报告草稿。', 'NO_DRAFT')
  day.report.text = asString(text, 12000)
  day.report.edited = true
  day.report.sourceHash = computeInputHash(state, day)
  day.report.empty = !day.report.text.trim()
  day.report.table = null
  setDraftAfterFix(day)
  return day
}

export function saveDayInputs(state, date, patch, now = new Date()) {
  const day = ensureDay(state, date, now)
  assertEditable(day)
  if (Array.isArray(patch.items)) {
    const byId = new Map(day.items.map((item) => [item.id, item]))
    for (const update of patch.items) {
      const item = byId.get(update?.id)
      if (!item) continue
      let changed = false
      if (typeof update.done === 'boolean' && update.done !== item.done) {
        item.done = update.done
        changed = true
      }
      if (typeof update.actual === 'string') {
        const actual = asString(update.actual, 2000)
        if (actual !== item.actual) {
          item.actual = actual
          changed = true
        }
      }
      if (changed) item.auto = false
    }
  }
  for (const field of ['extra', 'highlights', 'issues', 'tomorrow']) {
    if (typeof patch[field] === 'string') day[field] = asString(patch[field], 4000)
  }
  if (patch.attendance && typeof patch.attendance === 'object' && !Array.isArray(patch.attendance)) {
    const next = attendanceOf(day)
    for (const field of ['expected', 'actual']) {
      if (typeof patch.attendance[field] === 'string') next[field] = asString(patch.attendance[field], 20).trim()
    }
    if (typeof patch.attendance.absent === 'string') next.absent = asString(patch.attendance.absent, 300).trim()
    day.attendance = next
  }
  day.inputsUpdatedAt = nowIso(now)
  return day
}

export function saveProfile(state, patch) {
  for (const field of ['teacherName', 'title', 'opening', 'closing']) {
    if (typeof patch[field] === 'string') state.profile[field] = asString(patch[field], field === 'teacherName' || field === 'title' ? 100 : 400)
  }
  return state.profile
}

export function saveSettings(state, patch) {
  const incoming = patch?.schedule && typeof patch.schedule === 'object' ? patch.schedule : {}
  const next = { ...state.settings.schedule, ...incoming }
  for (const key of ['draftTime', 'sendTime', 'cutoffTime']) {
    if (!isValidTime(next[key])) throw fail('时间格式应为 HH:MM。', 'BAD_TIME')
  }
  if (minutesOf(next.draftTime) > minutesOf(next.sendTime)) throw fail('起草时间不能晚于推送时间。', 'BAD_TIME')
  if (minutesOf(next.sendTime) >= minutesOf(next.cutoffTime)) throw fail('最晚截止时间必须晚于推送时间。', 'BAD_TIME')
  next.retryMinutes = asInt(next.retryMinutes, 5, 1, 120)
  next.maxAttempts = asInt(next.maxAttempts, 3, 1, 10)
  if (!Array.isArray(next.weekdays)) next.weekdays = [...state.settings.schedule.weekdays]
  next.weekdays = [...new Set(next.weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b)
  next.enabled = Boolean(next.enabled)
  if (next.enabled && !next.weekdays.length) throw fail('开启自动推送时至少选择一天。', 'BAD_WEEKDAYS')
  state.settings.schedule = next

  if (typeof patch.targetGroup === 'string') {
    state.settings.targetGroup = asLine(patch.targetGroup, 200)
  }

  if (patch.push && typeof patch.push === 'object') {
    const prevFp = pushFingerprint(state.settings.push)
    const prevProvider = state.settings.push.provider
    const nextPush = { ...state.settings.push }
    if (typeof patch.push.provider === 'string' && PUSH_PROVIDERS.includes(patch.push.provider)) {
      nextPush.provider = patch.push.provider
    }
    if (typeof patch.push.serverchanKey === 'string') nextPush.serverchanKey = asLine(patch.push.serverchanKey, 200)
    if (typeof patch.push.pushplusToken === 'string') nextPush.pushplusToken = asLine(patch.push.pushplusToken, 200)
    if (typeof patch.push.pushplusTopic === 'string') nextPush.pushplusTopic = asLine(patch.push.pushplusTopic, 100)
    if (typeof patch.push.publicUrl === 'string') {
      const rawUrl = patch.push.publicUrl.trim()
      if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
        throw fail('公网访问地址应以 http:// 或 https:// 开头。', 'BAD_URL')
      }
      nextPush.publicUrl = normalizeBaseUrl(rawUrl)
    }
    const nextFp = pushFingerprint(nextPush)
    if (nextFp !== prevFp || nextPush.provider !== prevProvider) {
      nextPush.verified = null
    }
    state.settings.push = nextPush
  }

  return state.settings
}

export function saveTimetable(state, entries, now = new Date()) {
  if (!Array.isArray(entries)) throw fail('课表数据格式不正确。', 'BAD_TIMETABLE')
  if (entries.length > 200) throw fail('课表条目过多。', 'BAD_TIMETABLE')
  state.timetable = entries.map((entry) => ({
    id: asLine(entry.id, 80) || newId('tt'),
    weekday: asInt(entry.weekday, 1, 1, 7),
    className: asLine(entry.className, 80),
    course: asLine(entry.course, 80) || '日语',
    period: asLine(entry.period, 40),
    topic: asLine(entry.topic, 300),
  })).filter((entry) => entry.className)
  const today = localDate(now)
  if (state.days[today]) syncDay(state, today, now)
  for (const date of Object.keys(state.days)) {
    if (date !== today && !isLocked(state.days[date])) syncDay(state, date, now)
  }
  return state.timetable
}

export function saveWorkflow(state, entries, now = new Date()) {
  if (!Array.isArray(entries)) throw fail('工作流程数据格式不正确。', 'BAD_WORKFLOW')
  if (entries.length > 100) throw fail('工作流程条目过多。', 'BAD_WORKFLOW')
  state.workflow = entries.map((entry) => ({
    id: asLine(entry.id, 80) || newId('wf'),
    title: asLine(entry.title, 120),
    detail: asString(entry.detail, 1000),
    days: [...new Set((Array.isArray(entry.days) ? entry.days : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b),
    category: CATEGORIES.includes(entry.category) ? entry.category : 'other',
    enabled: entry.enabled !== false,
    autoWrite: entry.autoWrite !== false,
    wording: entry.wording === 'done' ? 'done' : 'plan',
  })).filter((entry) => entry.title)
  const today = localDate(now)
  if (state.days[today]) syncDay(state, today, now)
  for (const date of Object.keys(state.days)) {
    if (date !== today && !isLocked(state.days[date])) syncDay(state, date, now)
  }
  return state.workflow
}

export function saveExamples(state, examples) {
  if (!Array.isArray(examples)) throw fail('报告示例格式不正确。', 'BAD_EXAMPLES')
  if (examples.length > 5) throw fail('最多保存 5 份示例。', 'BAD_EXAMPLES')
  state.examples = examples.map((example) => ({
    id: asLine(example.id, 80) || newId('ex'),
    title: asLine(example.title, 100) || '未命名示例',
    text: asString(example.text, 12000),
  })).filter((example) => example.text.trim())
  state.style = analyzeStyle(state.examples)
  return state.style
}

export function setPushVerified(state, now = new Date()) {
  const push = state.settings.push
  if (!hasPushCredentials(push)) throw fail('请先填写推送密钥，再进行测试。', 'NO_PUSH_KEY')
  push.verified = {
    provider: push.provider,
    fingerprint: pushFingerprint(push),
    verifiedAt: nowIso(now),
  }
  for (const day of Object.values(state.days)) {
    if (day.status === 'blocked' && ['push_unconfigured', 'push_unverified'].includes(day.errorCode)) {
      day.status = 'draft'
      day.errorCode = ''
      day.errorMessage = ''
      day.reviewRequired = false
    }
  }
  return push.verified
}

function pushProblem(state) {
  const push = state.settings.push
  if (!hasPushCredentials(push)) {
    return { code: 'push_unconfigured', message: '还没有配置微信推送密钥（Server酱 / PushPlus）。请先在「推送设置」填写并测试。' }
  }
  if (!isPushVerified(push)) {
    return { code: 'push_unverified', message: '推送通道尚未测试通过，请先在「推送设置」点击「保存并测试推送」。' }
  }
  return null
}

function sendPreconditionProblem(state, day) {
  const problem = pushProblem(state)
  if (problem) return problem
  if (!day.report) return { code: 'no_draft', message: '还没有报告草稿，请先生成。' }
  if (isReportStale(state, day)) return { code: 'stale_report', message: '今天的内容有更新，请重新生成报告后再推送。' }
  if (day.report.empty === true || !day.report.text.trim()) {
    return { code: 'empty_report', message: '报告内容为空，请填写今日工作并重新生成。' }
  }
  return null
}

function markBlocked(day, code, message) {
  day.status = 'blocked'
  day.errorCode = code
  day.errorMessage = message
  day.reviewRequired = true
  day.nextAttemptAt = null
}

export function skipDay(state, date, now = new Date()) {
  const day = ensureDay(state, date, now)
  if (isLocked(day)) throw fail('正在推送或已经推送的报告不能跳过。', 'LOCKED')
  day.status = 'skipped'
  day.skippedReason = '已手动跳过今日自动推送。'
  day.nextAttemptAt = null
  day.reviewRequired = false
  day.errorCode = ''
  day.errorMessage = ''
  return day
}

export function acknowledgeUnknown(state, date, result, now = new Date()) {
  const day = state.days[date]
  if (!day || day.status !== 'unknown') throw fail('这份报告不在“结果待确认”状态。', 'BAD_STATE')
  if (result === 'sent') {
    day.status = 'sent'
    day.sentAt = nowIso(now)
    day.sentBy = 'manual_confirmation'
    day.errorCode = ''
    day.errorMessage = ''
    day.reviewRequired = false
    day.nextAttemptAt = null
    return day
  }
  if (result !== 'not_sent') throw fail('请选择确认已收到或确认未收到。', 'BAD_REQUEST')
  day.status = 'failed'
  day.autoSuppressed = true
  day.errorCode = 'confirmed_not_sent'
  day.errorMessage = '已人工确认未收到；自动推送已停止，可以手动重新推送。'
  day.reviewRequired = false
  day.nextAttemptAt = null
  return day
}

export function prepareManualSend(state, date, now = new Date()) {
  const day = ensureDay(state, date, now)
  if (day.status === 'sending') throw fail('这份报告正在推送，请稍候。', 'SENDING')
  if (day.status === 'sent') throw fail('这份报告已经推送到手机。', 'SENT')
  if (day.status === 'unknown') throw fail('上次推送结果未知，请先确认手机是否已收到。', 'UNKNOWN')
  const problem = sendPreconditionProblem(state, day)
  if (problem) throw fail(problem.message, problem.code)

  const jobId = newId('job')
  day.attempts += 1
  day.status = 'sending'
  day.jobId = jobId
  day.jobStartedAt = nowIso(now)
  day.jobAuto = false
  day.lastAttemptAt = nowIso(now)
  day.nextAttemptAt = null
  day.errorCode = ''
  day.errorMessage = ''
  day.reviewRequired = false
  const job = {
    id: jobId,
    date,
    targetGroup: state.settings.targetGroup,
    title: day.report.table?.title || state.profile.title || '每日工作汇报',
    dateLabel: day.report.table?.dateLabel || date,
    message: day.report.text,
    table: day.report.table || null,
    attempt: day.attempts,
    auto: false,
  }
  return { day, job }
}

export function applyTransportResult(state, date, jobId, rawResult, now = new Date(), { auto = false } = {}) {
  const day = state.days[date]
  if (!day || day.status !== 'sending' || day.jobId !== jobId) {
    return { applied: false, reason: 'stale_result' }
  }
  const result = rawResult && typeof rawResult === 'object' ? rawResult : {}
  const resultInfo = {
    at: nowIso(now),
    ok: Boolean(result.ok),
    verified: Boolean(result.verified),
    code: asLine(result.code, 80),
    message: asLine(result.message, 500),
  }
  day.lastResult = resultInfo
  day.jobId = null
  day.jobStartedAt = null
  day.jobAuto = false

  const sureSuccess = result.ok === true && result.verified === true
  if (sureSuccess) {
    day.status = 'sent'
    day.sentAt = nowIso(now)
    day.sentBy = auto ? 'auto' : 'manual'
    day.ack = result.ack || null
    day.errorCode = ''
    day.errorMessage = ''
    day.reviewRequired = false
    day.nextAttemptAt = null
    return { applied: true, status: 'sent' }
  }

  const uncertain = result.uncertain === true || (result.ok === true && result.verified !== true)
  day.errorCode = asLine(result.code, 80) || (uncertain ? 'VERIFY_FAILED' : 'PUSH_FAILED')
  day.errorMessage = asLine(result.message, 500) || (uncertain ? '推送后无法确认结果，请查看手机微信。' : '推送失败')

  if (uncertain) {
    day.status = 'unknown'
    day.reviewRequired = true
    day.nextAttemptAt = null
    return { applied: true, status: 'unknown' }
  }

  day.status = 'failed'
  day.reviewRequired = false
  const schedule = state.settings.schedule
  const nowParts = partsInTimeZone(now)
  const minutesLeft = minutesOf(schedule.cutoffTime) - nowParts.minutes
  const canRetry = auto && day.autoAttempts < schedule.maxAttempts && minutesLeft > 0 && schedule.retryMinutes < minutesLeft
  if (auto) {
    if (canRetry) {
      day.nextAttemptAt = new Date(now.getTime() + schedule.retryMinutes * 60_000).toISOString()
    } else {
      day.status = 'skipped'
      day.nextAttemptAt = null
      day.skippedReason = day.autoAttempts >= schedule.maxAttempts
        ? `自动重试已达 ${schedule.maxAttempts} 次上限。`
        : `失败后已没有足够时间在 ${schedule.cutoffTime} 前重试。`
    }
  } else {
    day.nextAttemptAt = new Date(now.getTime() + schedule.retryMinutes * 60_000).toISOString()
  }
  return { applied: true, status: day.status, nextAttemptAt: day.nextAttemptAt }
}

function markSkippedAtCutoff(day) {
  day.status = 'skipped'
  day.skippedReason = day.skippedReason || '已过自动推送截止时间，未自动推送。'
  day.reviewRequired = false
  day.nextAttemptAt = null
}

export function beginAutoTick(state, now = new Date()) {
  const schedule = state.settings.schedule
  if (!schedule.enabled) return { outcome: 'disabled' }
  const date = localDate(now)
  if (!schedule.weekdays.includes(isoWeekdayOfDate(date))) return { outcome: 'off-day' }
  const parts = partsInTimeZone(now)
  if (parts.minutes < minutesOf(schedule.draftTime)) return { outcome: 'before-draft' }

  const day = ensureDay(state, date, now)
  const sendMin = minutesOf(schedule.sendTime)
  const cutoffMin = minutesOf(schedule.cutoffTime)

  if (day.status === 'sending') {
    const started = day.jobStartedAt ? Date.parse(day.jobStartedAt) : 0
    if (now.getTime() - started >= SENDING_STALE_MS) {
      day.status = 'unknown'
      day.errorCode = 'INTERRUPTED'
      day.errorMessage = '上次推送在中途中断，结果未知；不会自动重发，请查看手机确认。'
      day.reviewRequired = true
      return { outcome: 'interrupted', changed: true }
    }
    return { outcome: 'sending' }
  }

  if (parts.minutes > cutoffMin) {
    if (!['sent', 'unknown', 'skipped'].includes(day.status)) {
      markSkippedAtCutoff(day)
      return { outcome: 'cutoff-closed', changed: true, date }
    }
    return { outcome: 'already-closed' }
  }

  if (!day.report || (isReportStale(state, day) && day.report.edited !== true)) {
    generateReport(state, date, now)
    if (parts.minutes < sendMin) return { outcome: 'drafted', date, changed: true }
  }

  if (parts.minutes < sendMin) return { outcome: 'before-send' }
  if (['sent', 'unknown', 'skipped', 'blocked'].includes(day.status)) return { outcome: day.status }
  if (day.autoSuppressed) return { outcome: 'auto-suppressed' }
  if (day.status === 'failed' && day.nextAttemptAt && now.getTime() < Date.parse(day.nextAttemptAt)) return { outcome: 'waiting-retry' }
  if (day.autoAttempts >= schedule.maxAttempts) {
    markSkippedAtCutoff(day)
    day.skippedReason = `自动重试已达 ${schedule.maxAttempts} 次上限。`
    return { outcome: 'attempts-exhausted', changed: true, date }
  }

  const problem = sendPreconditionProblem(state, day)
  if (problem) {
    markBlocked(day, problem.code, problem.message)
    return { outcome: 'blocked', code: problem.code, changed: true, date }
  }

  const jobId = newId('job')
  day.autoAttempts += 1
  day.attempts += 1
  day.status = 'sending'
  day.jobId = jobId
  day.jobStartedAt = nowIso(now)
  day.jobAuto = true
  day.lastAttemptAt = nowIso(now)
  day.nextAttemptAt = null
  return {
    outcome: 'send',
    changed: true,
    date,
    job: {
      id: jobId,
      date,
      targetGroup: state.settings.targetGroup,
      title: day.report.table?.title || state.profile.title || '每日工作汇报',
      dateLabel: day.report.table?.dateLabel || date,
      message: day.report.text,
      table: day.report.table || null,
      attempt: day.attempts,
      auto: true,
    },
  }
}

export async function autoTick(state, now, deliver, persist) {
  const step = beginAutoTick(state, now)
  if (step.outcome !== 'send') return step
  await persist?.()
  let result
  try {
    result = await deliver(step.job)
  } catch (error) {
    result = { ok: false, uncertain: true, verified: false, code: 'TRANSPORT_EXCEPTION', message: String(error?.message || error) }
  }
  const applied = applyTransportResult(state, step.date, step.job.id, result, new Date(), { auto: true })
  await persist?.()
  return { ...step, outcome: 'sent-attempted', applied, result }
}

export function statusLabel(status) {
  switch (status) {
    case 'new': return '待填写'
    case 'draft': return '草稿'
    case 'sending': return '推送中'
    case 'sent': return '已推送到手机'
    case 'failed': return '推送失败'
    case 'unknown': return '结果待确认'
    case 'skipped': return '已跳过'
    case 'blocked': return '需要处理'
    default: return status || '未知'
  }
}

export function viewDay(state, date) {
  const day = state.days[date]
  if (!day) return null
  return {
    ...clone(day),
    stale: isReportStale(state, day),
    locked: isLocked(day),
    hasReport: Boolean(day.report),
    reportEmpty: day.report ? day.report.empty === true || !day.report.text.trim() : true,
    pushVerified: isPushVerified(state.settings.push),
  }
}

export { defaultSchedule, STATUSES }
