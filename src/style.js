const DEFAULT_HEADINGS = {
  teaching: '教学工作',
  student: '学生与班级工作',
  research: '教研与学习',
  other: '其他工作',
  highlights: '工作亮点',
  issues: '问题与反思',
  tomorrow: '明日安排',
}

const DEFAULT_ORDER = ['teaching', 'student', 'research', 'other', 'highlights', 'issues', 'tomorrow']

const HEADING_RULES = [
  ['highlights', /亮点|成效|收获|成果/],
  ['issues', /问题|反思|不足|改进/],
  ['tomorrow', /明日|明天|下一步|计划|安排/],
  ['research', /教研|备课|培训|学习|专业/],
  ['student', /学生|班级|班务|德育|家校|辅导|班主任/],
  ['teaching', /教学|课堂|授课|课程/],
  ['other', /其他|行政|事务|活动|综合|临时|日常/],
]

export const STYLE_DEFAULTS = Object.freeze({
  title: '日语教师每日工作汇报',
  dateStyle: 'cn',
  includeWeekday: true,
  weekdayStyle: 'long',
  opening: '各位领导、老师：',
  closing: '以上是今日工作汇报，请审阅。',
  headingNumbering: 'none',
  order: DEFAULT_ORDER,
  headings: DEFAULT_HEADINGS,
  listStyle: 'dash',
})

function normalizeLines(text) {
  return String(text ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function categoryForHeading(label) {
  const compact = label.replace(/[\s*#：:]/g, '')
  if (!compact || compact.length > 18) return null
  if (/[。；;！!？?]$/.test(compact)) return null
  if (/^(完成|开展|参加|组织|批改|辅导|沟通|处理|整理|准备|听评)/.test(compact)) return null
  for (const [category, pattern] of HEADING_RULES) {
    if (pattern.test(compact)) return category
  }
  return null
}

function parseHeading(rawLine) {
  let line = rawLine.replace(/^#{1,6}\s*/, '').trim()
  let numbering = 'none'
  let body = line

  let m
  if ((m = /^[一二三四五六七八九十百]+\s*[、.．]\s*(.+)$/.exec(line))) {
    numbering = 'cn'
    body = m[1]
  } else if ((m = /^[（(][一二三四五六七八九十]+[）)]\s*(.+)$/.exec(line))) {
    numbering = 'paren'
    body = m[1]
  } else if ((m = /^\d{1,2}\s*[、.．)]\s*(.+)$/.exec(line))) {
    numbering = 'num'
    body = m[1]
  } else if ((m = /^[（(]\d{1,2}[）)]\s*(.+)$/.exec(line))) {
    numbering = 'paren'
    body = m[1]
  } else if ((m = /^[①②③④⑤⑥⑦⑧⑨⑩]\s*(.+)$/.exec(line))) {
    numbering = 'circle'
    body = m[1]
  }

  body = body.replace(/^\*\*(.+?)\*\*\s*[：:]?$/, '$1').replace(/[：:]$/, '').trim()
  const category = categoryForHeading(body)
  if (!category) return null
  return { category, label: body, numbering }
}

function listStyleOfLine(line) {
  if (/^\d{1,2}\s*[.、．)]\s+/.test(line) || /^\d{1,2}[、．)]\s*\S/.test(line)) return 'numbered'
  if (/^[（(]\d{1,2}[）)]\s*/.test(line)) return 'paren'
  if (/^[①②③④⑤⑥⑦⑧⑨⑩]\s*/.test(line)) return 'circle'
  if (/^[-*•·]\s+/.test(line)) return 'dash'
  return null
}

function mostCommon(values, fallback) {
  if (!values.length) return fallback
  const counts = new Map()
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1)
  let best = values[0]
  let bestCount = -1
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && values.indexOf(value) < values.indexOf(best))) {
      best = value
      bestCount = count
    }
  }
  return best
}

function mostCommonKey(counts, fallback) {
  let best = fallback
  let bestCount = -1
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  return best
}

function dateInfo(lines) {
  const nearTop = lines.slice(0, 5)
  for (const line of nearTop) {
    if (!/(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}[-/]\d{1,2}[-/]\d{1,2})/.test(line)) continue
    let dateStyle = 'cn'
    if (/\d{4}-\d{1,2}-\d{1,2}/.test(line)) dateStyle = 'iso'
    else if (/\d{4}\/\d{1,2}\/\d{1,2}/.test(line)) dateStyle = 'slash'
    const includeWeekday = /星期[一二三四五六日天]|周[一二三四五六日天]/.test(line)
    const shortMatch = /周[一二三四五六日天]/.test(line) && !/星期/.test(line)
    return { dateStyle, includeWeekday, weekdayStyle: shortMatch ? 'short' : 'long', line }
  }
  return null
}

export function analyzeStyle(examples) {
  const texts = (examples || []).map((item) => normalizeLines(item.text)).filter((lines) => lines.length)
  if (!texts.length) return null

  const sourceCount = texts.length
  const dateLines = []
  const openingCandidates = []
  const closingCandidates = []
  const titleCandidates = []
  const headingCandidates = new Map()
  const headingOrder = []
  const headingNumberingCounts = { cn: 0, num: 0, paren: 0, circle: 0, none: 0 }
  const listCounts = { numbered: 0, dash: 0, paren: 0, circle: 0 }

  for (const lines of texts) {
    const headingSet = new Set()
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseHeading(lines[i])
      if (!parsed) continue
      if (i === 0 && parsed.numbering === 'none') continue
      if (parsed.numbering === 'num' && !parsed.label.includes('工作') && !parsed.label.includes('安排') && !parsed.label.includes('计划')) continue
      headingSet.add(lines[i])
      headingNumberingCounts[parsed.numbering] += 1
      const current = headingCandidates.get(parsed.category) || new Map()
      current.set(parsed.label, (current.get(parsed.label) || 0) + 1)
      headingCandidates.set(parsed.category, current)
      if (!headingOrder.includes(parsed.category)) headingOrder.push(parsed.category)
    }

    for (const line of lines) {
      if (headingSet.has(line)) continue
      const ls = listStyleOfLine(line)
      if (ls) listCounts[ls] += 1
    }

    const d = dateInfo(lines)
    if (d) dateLines.push(d)

    for (const line of lines.slice(0, 7)) {
      if (headingSet.has(line) || listStyleOfLine(line)) continue
      if (/^(各位|尊敬的|亲爱的|同事们|大家|大家好)/.test(line) && (line.length <= 80)) openingCandidates.push(line)
      else if (/[：:]$/.test(line) && line.length <= 40) openingCandidates.push(line)
    }
    for (const line of lines.slice(-4)) {
      if (/以上|谢谢|请审阅|请批评指正|汇报完毕|敬请/.test(line) && line.length <= 100) closingCandidates.push(line)
    }

    const first = lines[0]
    if (
      first.length <= 28 &&
      !/[。；;！!？?]$/.test(first) &&
      !/[：:]$/.test(first) &&
      !/(\d{4}\s*年|\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}[-/]\d{1,2}[-/]\d{1,2})/.test(first) &&
      !(parseHeading(first) && parseHeading(first).numbering !== 'none')
    ) titleCandidates.push(first)
  }

  const headings = {}
  for (const [category, candidates] of headingCandidates) headings[category] = mostCommonKey(candidates, DEFAULT_HEADINGS[category])

  const order = [...headingOrder]
  for (const category of DEFAULT_ORDER) if (!order.includes(category)) order.push(category)

  let listStyle = 'dash'
  let maxListCount = 0
  for (const key of ['numbered', 'dash', 'paren', 'circle']) {
    if (listCounts[key] > maxListCount) {
      maxListCount = listCounts[key]
      listStyle = key
    }
  }

  let headingNumbering = 'none'
  let maxHeadingCount = 0
  for (const key of ['cn', 'num', 'paren', 'circle']) {
    if (headingNumberingCounts[key] > maxHeadingCount) {
      maxHeadingCount = headingNumberingCounts[key]
      headingNumbering = key
    }
  }

  const date = dateLines.length ? dateLines[0] : null
  const title = titleCandidates.length >= Math.ceil(sourceCount / 2) ? mostCommon(titleCandidates, STYLE_DEFAULTS.title) : STYLE_DEFAULTS.title
  const opening = mostCommon(openingCandidates, STYLE_DEFAULTS.opening)
  const closing = mostCommon(closingCandidates, STYLE_DEFAULTS.closing)

  return {
    sourceCount,
    title,
    dateStyle: date?.dateStyle || STYLE_DEFAULTS.dateStyle,
    includeWeekday: date ? date.includeWeekday : STYLE_DEFAULTS.includeWeekday,
    weekdayStyle: date?.weekdayStyle || STYLE_DEFAULTS.weekdayStyle,
    opening,
    closing,
    headingNumbering,
    order,
    headings,
    listStyle,
  }
}

export function effectiveStyle(style) {
  if (!style) return { ...STYLE_DEFAULTS, headings: { ...DEFAULT_HEADINGS }, order: [...DEFAULT_ORDER] }
  return {
    ...STYLE_DEFAULTS,
    ...style,
    headings: { ...DEFAULT_HEADINGS, ...(style.headings || {}) },
    order: style.order?.length ? style.order : [...DEFAULT_ORDER],
  }
}

export function styleSummary(style) {
  if (!style) return null
  const eff = effectiveStyle(style)
  const numberingLabel = { cn: '一、二、三', num: '1. 2. 3.', paren: '（一）（二）', circle: '①②③', none: '不加编号' }[eff.headingNumbering] || '不加编号'
  const listLabel = { dash: '短横线', numbered: '数字编号', paren: '括号编号', circle: '圆圈编号' }[eff.listStyle] || '短横线'
  return {
    sourceCount: style.sourceCount || 0,
    title: eff.title,
    dateStyle: eff.dateStyle === 'iso' ? 'YYYY-MM-DD' : eff.dateStyle === 'slash' ? 'YYYY/M/D' : 'YYYY年M月D日',
    includeWeekday: eff.includeWeekday,
    opening: eff.opening,
    closing: eff.closing,
    headingNumbering: numberingLabel,
    listStyle: listLabel,
    sections: eff.order.map((category) => ({ category, heading: eff.headings[category] || DEFAULT_HEADINGS[category] })),
  }
}

export { DEFAULT_HEADINGS, DEFAULT_ORDER }
