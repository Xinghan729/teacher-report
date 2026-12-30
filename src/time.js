const formatterCache = new Map()

function formatter(timeZone) {
  let f = formatterCache.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timeZone, f)
  }
  return f
}

export const TIME_ZONE = 'Asia/Shanghai'
export const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
export const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六']

export function isValidTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

export function minutesOf(value) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}

export function partsInTimeZone(date = new Date(), timeZone = TIME_ZONE) {
  const parts = {}
  for (const part of formatter(timeZone).formatToParts(new Date(date))) {
    if (part.type !== 'literal') parts[part.type] = part.value
  }
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  const hour = Number(parts.hour)
  const minute = Number(parts.minute)
  const second = Number(parts.second)
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const hm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return { year, month, day, hour, minute, second, weekday, date: dateKey, hm, minutes: hour * 60 + minute }
}

export function localDate(date = new Date(), timeZone = TIME_ZONE) {
  return partsInTimeZone(date, timeZone).date
}

export function weekdayOfDate(dateString) {
  const [y, m, d] = dateString.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

// 周一=1 … 周日=7，与设置页中的星期选择一致。
export function isoWeekdayOfDate(dateString) {
  const day = weekdayOfDate(dateString)
  return day === 0 ? 7 : day
}

export function formatCnDate(dateString) {
  const [y, m, d] = dateString.split('-').map(Number)
  return `${y}年${m}月${d}日`
}

export function formatReportDate(dateString, style = {}) {
  const [y, m, d] = dateString.split('-').map(Number)
  const wd = weekdayOfDate(dateString)
  let base
  if (style.dateStyle === 'iso') base = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  else if (style.dateStyle === 'slash') base = `${y}/${m}/${d}`
  else base = `${y}年${m}月${d}日`
  if (style.includeWeekday !== false) base += ` ${style.weekdayStyle === 'short' ? `周${WEEKDAY_SHORT[wd]}` : WEEKDAY_CN[wd]}`
  return base
}

export function shiftDate(dateString, days) {
  const [y, m, d] = dateString.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}
