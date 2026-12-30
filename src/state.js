import { analyzeStyle } from './style.js'
import { hashObject, newId, normalizeBaseUrl, nowIso } from './util.js'

export const CATEGORIES = ['teaching', 'student', 'research', 'other', 'highlights', 'issues', 'tomorrow']
export const WORK_CATEGORIES = ['teaching', 'student', 'research', 'other']
export const STATUSES = ['new', 'draft', 'sending', 'sent', 'failed', 'unknown', 'skipped', 'blocked']
export const PUSH_PROVIDERS = ['serverchan', 'pushplus']

export function defaultSchedule() {
  return {
    enabled: false,
    draftTime: '19:30',
    sendTime: '20:00',
    cutoffTime: '20:15',
    retryMinutes: 5,
    maxAttempts: 3,
    weekdays: [1, 2, 3, 4, 5],
  }
}

export function defaultPush() {
  return {
    provider: 'serverchan',
    serverchanKey: '',
    pushplusToken: '',
    pushplusTopic: '',
    publicUrl: '',
    verified: null,
  }
}

export function pushFingerprint(push) {
  const p = push && typeof push === 'object' ? push : {}
  const provider = PUSH_PROVIDERS.includes(p.provider) ? p.provider : 'serverchan'
  if (provider === 'pushplus') {
    return hashObject({
      provider,
      token: String(p.pushplusToken || '').trim(),
      topic: String(p.pushplusTopic || '').trim(),
    }).slice(0, 24)
  }
  return hashObject({
    provider: 'serverchan',
    key: String(p.serverchanKey || '').trim(),
  }).slice(0, 24)
}

export function hasPushCredentials(push) {
  if (!push || typeof push !== 'object') return false
  if (push.provider === 'pushplus') return Boolean(String(push.pushplusToken || '').trim())
  return Boolean(String(push.serverchanKey || '').trim())
}

export function isPushVerified(push) {
  if (!hasPushCredentials(push)) return false
  const v = push.verified
  if (!v || typeof v !== 'object') return false
  return v.provider === push.provider && v.fingerprint === pushFingerprint(push)
}

function defaultWorkflow() {
  return [
    { id: newId('wf'), title: '早读与出勤', detail: '组织早读，检查出勤和学生状态', days: [1, 2, 3, 4, 5], category: 'student', enabled: true, autoWrite: true, wording: 'plan' },
    { id: newId('wf'), title: '备课与教学准备', detail: '整理课件、学案和课堂练习', days: [1, 2, 3, 4, 5], category: 'teaching', enabled: true, autoWrite: true, wording: 'plan' },
    { id: newId('wf'), title: '作业批改与反馈', detail: '批改作业并记录共性问题', days: [1, 2, 3, 4, 5], category: 'teaching', enabled: true, autoWrite: true, wording: 'plan' },
    { id: newId('wf'), title: '学生答疑与辅导', detail: '利用课间或课后时间为学生答疑', days: [1, 2, 3, 4, 5], category: 'student', enabled: true, autoWrite: true, wording: 'plan' },
    { id: newId('wf'), title: '教研与集体备课', detail: '参加教研活动并记录要点', days: [1, 2, 3, 4, 5], category: 'research', enabled: true, autoWrite: true, wording: 'plan' },
    { id: newId('wf'), title: '家校沟通', detail: '反馈学生学习情况', days: [1, 2, 3, 4, 5], category: 'student', enabled: true, autoWrite: true, wording: 'plan' },
  ]
}

export function defaultState(now = new Date()) {
  const stamp = nowIso(now)
  return {
    schema: 2,
    createdAt: stamp,
    updatedAt: stamp,
    profile: { teacherName: '', title: '', opening: '', closing: '' },
    timetable: [],
    workflow: defaultWorkflow(),
    examples: [],
    style: null,
    settings: {
      targetGroup: '',
      groupVerified: null,
      schedule: defaultSchedule(),
      push: defaultPush(),
    },
    days: {},
    meta: {
      lastTickAt: null,
      lastTickError: null,
      lastSchedulerMessage: '',
    },
  }
}

function sanitizeWeekdays(value, fallback) {
  if (!Array.isArray(value)) return fallback
  const set = new Set(value.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))
  return [...set].sort((a, b) => a - b)
}

function normalizePush(value) {
  const base = defaultPush()
  if (!value || typeof value !== 'object') return base
  const provider = PUSH_PROVIDERS.includes(value.provider) ? value.provider : base.provider
  const push = {
    provider,
    serverchanKey: typeof value.serverchanKey === 'string' ? value.serverchanKey.trim() : '',
    pushplusToken: typeof value.pushplusToken === 'string' ? value.pushplusToken.trim() : '',
    pushplusTopic: typeof value.pushplusTopic === 'string' ? value.pushplusTopic.trim() : '',
    publicUrl: normalizeBaseUrl(value.publicUrl || ''),
    verified: value.verified && typeof value.verified === 'object' ? {
      provider: String(value.verified.provider || ''),
      fingerprint: String(value.verified.fingerprint || ''),
      verifiedAt: String(value.verified.verifiedAt || ''),
    } : null,
  }
  return push
}

export function normalizeState(value, now = new Date()) {
  const base = defaultState(now)
  if (!value || typeof value !== 'object') return base
  const state = {
    ...base,
    ...value,
    profile: { ...base.profile, ...(value.profile || {}) },
    settings: {
      ...base.settings,
      ...(value.settings || {}),
      schedule: { ...base.settings.schedule, ...(value.settings?.schedule || {}) },
      push: normalizePush(value.settings?.push),
    },
    timetable: Array.isArray(value.timetable) ? value.timetable : [],
    workflow: Array.isArray(value.workflow) ? value.workflow : base.workflow,
    examples: Array.isArray(value.examples) ? value.examples : [],
    days: value.days && typeof value.days === 'object' ? value.days : {},
    meta: { ...base.meta, ...(value.meta || {}) },
    schema: 2,
  }
  state.settings.schedule.weekdays = sanitizeWeekdays(state.settings.schedule.weekdays, base.settings.schedule.weekdays)
  if (!value.style && state.examples.length) state.style = analyzeStyle(state.examples)
  return state
}
