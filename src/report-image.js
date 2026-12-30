import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { hashObject } from './util.js'

const REPORT_IMAGE_STYLE_VERSION = 'night-sakura-svg-1'

const SERIF_STACK = "'Noto Serif CJK SC', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'SimSun', 'Microsoft YaHei UI', 'Microsoft YaHei', serif"
const SANS_STACK = "'Noto Sans CJK SC', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif"
const LATIN_STACK = "Georgia, 'Times New Roman', 'Noto Serif', serif"

const BLOSSOMS = [
  [455, 33, 0.86, 12, '#F2A8BA'], [422, 44, 0.72, -18, '#F6BDC8'], [398, 60, 0.9, 30, '#F0A2B5'],
  [362, 67, 1.04, -8, '#F4B3C1'], [331, 80, 0.92, 25, '#EE9EB4'], [302, 82, 0.72, -22, '#F7C2CB'],
  [273, 102, 0.98, 14, '#F3AABB'], [244, 121, 0.9, -28, '#F0A1B5'], [213, 137, 0.8, 20, '#F7C0C8'],
  [186, 148, 0.82, -14, '#F2A9B9'], [157, 160, 0.72, 30, '#F5B7C4'], [131, 168, 0.55, -16, '#F6BDC8'],
  [313, 43, 0.76, 12, '#F7C5CE'], [284, 37, 0.82, 34, '#EF9EB4'], [257, 58, 0.74, -25, '#F4B5C4'],
  [233, 68, 0.58, 14, '#F7C1CA'], [194, 138, 0.68, -22, '#F2A8BA'], [171, 137, 0.76, 40, '#F2A8BA'],
  [357, 101, 0.64, 10, '#F6BDC8'], [380, 111, 0.75, -12, '#F1A6B8'], [402, 119, 0.68, 25, '#F3AFBF'],
]

const PETAL_BITS = [
  [294, 192, 0.95, 20, 0.55],
  [347, 181, 0.7, -35, 0.45],
  [402, 164, 0.6, 10, 0.42],
]

const MAIN_BRANCH = [
  [503, 4, 454, 20, 411, 48, 365, 64],
  [365, 64, 322, 79, 281, 99, 244, 126],
  [244, 126, 214, 148, 183, 160, 146, 170],
]

const THIN_BRANCHES = [
  { width: 4.5, curve: [366, 64, 347, 47, 321, 38, 288, 33] },
  { width: 4.5, curve: [294, 94, 278, 75, 252, 59, 226, 51] },
  { width: 4.0, curve: [211, 143, 182, 134, 163, 134, 135, 140] },
  { width: 4.0, curve: [333, 77, 353, 96, 374, 107, 398, 117] },
]

function escXml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function charWidthUnits(ch) {
  const code = ch.codePointAt(0) || 0
  if (code <= 0x20) return 0.32
  if (code < 0x7f) {
    if ('ilI1|.,:;!`\'"'.includes(ch)) return 0.36
    if ('mwMW@#%&'.includes(ch)) return 0.78
    return 0.56
  }
  if (code >= 0x3000 && code <= 0x9fff) return 1.02
  if (code >= 0xff00 && code <= 0xffef) return 1.02
  return 0.9
}

function measureTextWidth(text, fontSize) {
  let units = 0
  for (const ch of String(text || '')) units += charWidthUnits(ch)
  return units * fontSize
}

function wrapText(text, fontSize, maxWidth) {
  const lines = []
  const paragraphs = String(text || '').replaceAll('\r', '').split('\n')
  for (const paragraph of paragraphs) {
    let remaining = paragraph
    if (!remaining.length) {
      lines.push('')
      continue
    }
    while (remaining.length > 0) {
      const chars = Array.from(remaining)
      let width = 0
      let fit = 0
      for (let i = 0; i < chars.length; i++) {
        const w = charWidthUnits(chars[i]) * fontSize
        if (width + w <= maxWidth) {
          width += w
          fit = i + 1
        } else {
          break
        }
      }
      if (fit < 1) fit = 1
      if (fit >= chars.length) {
        lines.push(remaining)
        break
      }
      let breakAt = fit
      const prefix = chars.slice(0, fit).join('')
      const openParen = prefix.indexOf('（')
      if (openParen >= Math.ceil(fit * 0.45)) {
        breakAt = openParen
      } else {
        for (let i = fit - 1; i >= Math.ceil(fit * 0.55); i--) {
          if ('；，。、：'.includes(chars[i])) {
            breakAt = i + 1
            break
          }
        }
      }
      lines.push(chars.slice(0, breakAt).join('').trimEnd())
      remaining = chars.slice(breakAt).join('').trimStart()
    }
  }
  return lines
}

function fmt(n) {
  return Number(n.toFixed(2))
}

function bezierPath(curves, left, top, scale) {
  const segs = []
  for (let i = 0; i < curves.length; i++) {
    const [x1, y1, x2, y2, x3, y3, x4, y4] = curves[i]
    const p1x = fmt(left + x1 * scale)
    const p1y = fmt(top + y1 * scale)
    const p2x = fmt(left + x2 * scale)
    const p2y = fmt(top + y2 * scale)
    const p3x = fmt(left + x3 * scale)
    const p3y = fmt(top + y3 * scale)
    const p4x = fmt(left + x4 * scale)
    const p4y = fmt(top + y4 * scale)
    if (i === 0) segs.push(`M ${p1x} ${p1y}`)
    segs.push(`C ${p2x} ${p2y}, ${p3x} ${p3y}, ${p4x} ${p4y}`)
  }
  return segs.join(' ')
}

export function reportImageDigest(table) {
  return hashObject({ style: REPORT_IMAGE_STYLE_VERSION, table }).slice(0, 20)
}

export function reportImagePath(dataDir, date, table) {
  return path.join(dataDir, 'report-images', `report-${date}-${reportImageDigest(table)}.png`)
}

/**
 * 将表格式日报渲染为「夜樱笺」风格 SVG（1200px 宽），跨平台完全一致。
 */
export function buildReportSvg(table) {
  const rows = Array.isArray(table?.rows) ? table.rows : []
  const title = String(table?.title || '工作汇报').trim() || '工作汇报'
  const dateLabel = String(table?.dateLabel || '').trim()
  const attendance = String(table?.attendance || '').trim()

  const width = 1200
  const cardX = 30
  const cardTop = 30
  const cardW = 1140
  const innerX = 82
  const innerW = 1036

  const titleSize = title.length > 22 ? 40 : 48
  const titleLines = wrapText(title, titleSize, 680)
  const titleLineH = Math.ceil(titleSize * 1.24)
  const titleH = titleLines.length * titleLineH

  const kickerY = 77
  const kickerH = 22
  const titleY = kickerY + kickerH + 4
  const dateY = titleY + titleH + 6
  const dateH = 28
  const sectionY = dateY + dateH + 16
  const sectionH = 20

  const indexW = 67.2
  const labelW = 283.3
  const detailW = 554.2
  const statusW = innerW - indexW - labelW - detailW
  const tableHeadH = 53.5
  const labelInnerW = labelW - 24
  const detailInnerW = detailW - 24
  const tableY = sectionY + sectionH + 10

  const labelFontSize = 23.5
  const detailFontSize = 22.5
  const labelLineH = 33
  const detailLineH = 32

  const rowLayouts = []
  let bodyH = 0
  if (rows.length === 0) {
    rowLayouts.push({ height: 78, empty: true })
    bodyH = 78
  } else {
    for (const row of rows) {
      const labelLines = wrapText(String(row?.label || ''), labelFontSize, labelInnerW)
      const detailLines = wrapText(String(row?.detail || ''), detailFontSize, detailInnerW)
      const labelH = labelLines.length * labelLineH
      const detailH = detailLines.length * detailLineH
      const rowH = Math.max(67.3, Math.max(labelH, detailH) + 30.5)
      rowLayouts.push({
        height: rowH,
        empty: false,
        labelLines,
        detailLines,
        status: String(row?.status || ''),
      })
      bodyH += rowH
    }
  }

  const tableH = tableHeadH + bodyH
  const attendanceH = attendance ? 61.7 : 0
  let contentBottom = tableY + tableH
  if (attendanceH > 0) contentBottom += 24 + attendanceH
  const cardH = Math.ceil(Math.max(540, contentBottom - cardTop + 36))
  const height = Math.round(cardTop + cardH + 38)

  const branchLeft = cardX + cardW - 18 - 466
  const branchTop = cardTop - 15
  const branchScale = 466 / 480

  const svg = []
  svg.push(`<?xml version="1.0" encoding="UTF-8"?>`)
  svg.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`)
  svg.push(`<defs>`)
  svg.push(`  <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">`)
  svg.push(`    <stop offset="0%" stop-color="#241B27"/>`)
  svg.push(`    <stop offset="100%" stop-color="#392234"/>`)
  svg.push(`  </linearGradient>`)
  svg.push(`  <radialGradient id="glowGrad" cx="50%" cy="50%" r="50%">`)
  svg.push(`    <stop offset="0%" stop-color="#8A4C69" stop-opacity="0.37"/>`)
  svg.push(`    <stop offset="100%" stop-color="#412634" stop-opacity="0"/>`)
  svg.push(`  </radialGradient>`)
  svg.push(`  <linearGradient id="attGrad" x1="0%" y1="0%" x2="100%" y2="15%">`)
  svg.push(`    <stop offset="0%" stop-color="#3F2435"/>`)
  svg.push(`    <stop offset="100%" stop-color="#5A3046"/>`)
  svg.push(`  </linearGradient>`)
  svg.push(`  <clipPath id="cardClip"><rect x="${cardX}" y="${cardTop}" width="${cardW}" height="${cardH}" rx="28" ry="28"/></clipPath>`)
  svg.push(`  <clipPath id="tableClip"><rect x="${innerX}" y="${fmt(tableY)}" width="${innerW}" height="${fmt(tableH)}" rx="17" ry="17"/></clipPath>`)
  svg.push(`</defs>`)

  // Backdrop & soft upper-right glow
  svg.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="url(#bgGrad)"/>`)
  svg.push(`<ellipse cx="945" cy="160" rx="425" ry="410" fill="url(#glowGrad)"/>`)

  // Layered soft card shadow
  svg.push(`<rect x="${cardX - 12}" y="${cardTop + 25}" width="${cardW + 24}" height="${cardH + 16}" rx="40" ry="40" fill="#000000" fill-opacity="0.17"/>`)
  svg.push(`<rect x="${cardX - 4}" y="${cardTop + 18}" width="${cardW + 8}" height="${cardH + 10}" rx="32" ry="32" fill="#000000" fill-opacity="0.25"/>`)

  // Paper sheet
  svg.push(`<rect x="${cardX}" y="${cardTop}" width="${cardW}" height="${cardH}" rx="28" ry="28" fill="#FFFAF5" stroke="#E8D8DD" stroke-width="1"/>`)

  svg.push(`<g clip-path="url(#cardClip)">`)

  // Pale moon behind sakura branch
  svg.push(`  <circle cx="${fmt(cardX + cardW - 75)}" cy="${fmt(cardTop + 45)}" r="200" fill="#FDE8ED"/>`)

  // Sakura main & thin branches
  svg.push(`  <path d="${bezierPath(MAIN_BRANCH, branchLeft, branchTop, branchScale)}" fill="none" stroke="#6A3E4C" stroke-width="${fmt(7 * branchScale)}" stroke-linecap="round" stroke-linejoin="round"/>`)
  for (const stem of THIN_BRANCHES) {
    svg.push(`  <path d="${bezierPath([stem.curve], branchLeft, branchTop, branchScale)}" fill="none" stroke="#6A3E4C" stroke-width="${fmt(stem.width * branchScale)}" stroke-linecap="round" stroke-linejoin="round"/>`)
  }

  // Sakura blossoms
  for (const [bxRaw, byRaw, bsRaw, rot, color] of BLOSSOMS) {
    const bx = fmt(branchLeft + bxRaw * branchScale)
    const by = fmt(branchTop + byRaw * branchScale)
    const bs = bsRaw * branchScale
    svg.push(`  <g transform="translate(${bx} ${by})">`)
    for (let p = 0; p < 5; p++) {
      const deg = fmt(rot + 72 * p)
      svg.push(`    <ellipse cx="0" cy="${fmt(-16 * bs)}" rx="${fmt(9.5 * bs)}" ry="${fmt(16 * bs)}" fill="${color}" transform="rotate(${deg})"/>`)
    }
    svg.push(`    <circle cx="0" cy="0" r="${fmt(4.4 * bs)}" fill="#B9617A"/>`)
    svg.push(`    <circle cx="0" cy="0" r="${fmt(1.7 * bs)}" fill="#F8E0A5"/>`)
    svg.push(`  </g>`)
  }

  // Floating petals
  for (const [pxRaw, pyRaw, psRaw, rot, alpha] of PETAL_BITS) {
    const px = fmt(branchLeft + pxRaw * branchScale)
    const py = fmt(branchTop + pyRaw * branchScale)
    const ps = psRaw * branchScale
    svg.push(`  <ellipse cx="0" cy="0" rx="${fmt(6 * ps)}" ry="${fmt(10 * ps)}" fill="#EC9FB2" fill-opacity="${alpha}" transform="translate(${px} ${py}) rotate(${rot})"/>`)
  }

  // Kicker
  svg.push(`  <line x1="${innerX}" y1="${kickerY + 11}" x2="${innerX + 23}" y2="${kickerY + 11}" stroke="#D4869B" stroke-width="1.5"/>`)
  const kickerX = innerX + 33
  svg.push(`  <text x="${kickerX}" y="${kickerY + 15}" font-family="${SERIF_STACK}" font-size="14" font-weight="700" fill="#AD657A">夜桜の便り</text>`)
  svg.push(`  <text x="${kickerX + 86}" y="${kickerY + 15}" font-family="${LATIN_STACK}" font-size="11.5" fill="#BB8B9A" letter-spacing="0.8">SAKURA · DAILY NOTE</text>`)

  // Title
  titleLines.forEach((line, idx) => {
    const y = titleY + titleSize * 0.92 + idx * titleLineH
    svg.push(`  <text x="${innerX}" y="${fmt(y)}" font-family="${SERIF_STACK}" font-size="${titleSize}" font-weight="700" fill="#3C2533">${escXml(line)}</text>`)
  })

  // Date + suffix
  const dateWidth = measureTextWidth(dateLabel, 20)
  svg.push(`  <text x="${innerX}" y="${fmt(dateY + 20)}" font-family="${SERIF_STACK}" font-size="20" fill="#886678">${escXml(dateLabel)}</text>`)
  svg.push(`  <text x="${fmt(innerX + dateWidth + 14)}" y="${fmt(dateY + 20)}" font-family="${SERIF_STACK}" font-size="12" fill="#C4A3AD">はる</text>`)

  // Section header
  svg.push(`  <text x="${innerX}" y="${fmt(sectionY + 14)}" font-family="${SERIF_STACK}" font-size="13" font-weight="700" fill="#8E5267">今日の記録</text>`)
  svg.push(`  <text x="${innerX + innerW}" y="${fmt(sectionY + 14)}" text-anchor="end" font-family="${LATIN_STACK}" font-size="10.5" fill="#BCA2A8" letter-spacing="0.8">UNDER THE SAKURA · 2026</text>`)

  // Table clipped group
  svg.push(`  <g clip-path="url(#tableClip)">`)
  svg.push(`    <rect x="${innerX}" y="${fmt(tableY)}" width="${innerW}" height="${fmt(tableH)}" fill="#FFFDFA"/>`)
  svg.push(`    <rect x="${innerX}" y="${fmt(tableY)}" width="${innerW}" height="${fmt(tableHeadH)}" fill="#F9E7EB"/>`)

  const headTextY = fmt(tableY + tableHeadH / 2 + 6)
  svg.push(`    <text x="${fmt(innerX + indexW / 2)}" y="${headTextY}" text-anchor="middle" font-family="${SERIF_STACK}" font-size="17" font-weight="700" fill="#81465A">序号</text>`)
  svg.push(`    <text x="${fmt(innerX + indexW + 12)}" y="${headTextY}" font-family="${SERIF_STACK}" font-size="17" font-weight="700" fill="#81465A">工作项目</text>`)
  svg.push(`    <text x="${fmt(innerX + indexW + labelW + 12)}" y="${headTextY}" font-family="${SERIF_STACK}" font-size="17" font-weight="700" fill="#81465A">工作内容</text>`)
  svg.push(`    <text x="${fmt(innerX + indexW + labelW + detailW + statusW / 2)}" y="${headTextY}" text-anchor="middle" font-family="${SERIF_STACK}" font-size="17" font-weight="700" fill="#81465A">完成情况</text>`)

  let cursorY = tableY + tableHeadH
  rowLayouts.forEach((layout, rowIndex) => {
    const rowH = layout.height
    const rowBg = rowIndex % 2 === 0 ? '#FFFDFA' : '#FFF9F8'
    svg.push(`    <rect x="${innerX}" y="${fmt(cursorY)}" width="${innerW}" height="${fmt(rowH)}" fill="${rowBg}"/>`)
    svg.push(`    <line x1="${innerX}" y1="${fmt(cursorY)}" x2="${innerX + innerW}" y2="${fmt(cursorY)}" stroke="#F1DFE5" stroke-width="1"/>`)

    if (layout.empty) {
      svg.push(`    <text x="${fmt(innerX + innerW / 2)}" y="${fmt(cursorY + rowH / 2 + 8)}" text-anchor="middle" font-family="${SERIF_STACK}" font-size="${detailFontSize}" fill="#8A7A82">暂无工作内容</text>`)
    } else {
      const idxText = String(rowIndex + 1).padStart(2, '0')
      svg.push(`    <text x="${fmt(innerX + indexW / 2)}" y="${fmt(cursorY + rowH / 2 + 6.5)}" text-anchor="middle" font-family="${LATIN_STACK}" font-size="19" font-style="italic" fill="#C28697">${idxText}</text>`)

      const labelBlockH = layout.labelLines.length * labelLineH
      const labelStartY = cursorY + (rowH - labelBlockH) / 2 + labelLineH * 0.74
      layout.labelLines.forEach((line, i) => {
        svg.push(`    <text x="${fmt(innerX + indexW + 12)}" y="${fmt(labelStartY + i * labelLineH)}" font-family="${SERIF_STACK}" font-size="${labelFontSize}" font-weight="700" fill="#402936">${escXml(line)}</text>`)
      })

      const detailBlockH = layout.detailLines.length * detailLineH
      const detailStartY = cursorY + (rowH - detailBlockH) / 2 + detailLineH * 0.74
      layout.detailLines.forEach((line, i) => {
        svg.push(`    <text x="${fmt(innerX + indexW + labelW + 12)}" y="${fmt(detailStartY + i * detailLineH)}" font-family="${SERIF_STACK}" font-size="${detailFontSize}" fill="#51424A">${escXml(line)}</text>`)
      })

      const statusText = layout.status || '—'
      const statusTextW = Math.max(24, measureTextWidth(statusText, 16))
      const pillPad = 10
      const dotD = 6
      const dotGap = 6
      const pillW = statusTextW + pillPad * 2 + dotD + dotGap + 4
      const pillH = 30
      const statusColX = innerX + indexW + labelW + detailW
      const pillX = statusColX + (statusW - pillW) / 2
      const pillY = cursorY + (rowH - pillH) / 2
      const isDone = /完成/.test(statusText)
      const pillBg = isDone ? '#FBE9EE' : '#F0EDF2'
      const dotColor = isDone ? '#D38AA0' : '#B8ADBC'
      const textColor = isDone ? '#A6556F' : '#847587'

      svg.push(`    <rect x="${fmt(pillX)}" y="${fmt(pillY)}" width="${fmt(pillW)}" height="${pillH}" rx="15" ry="15" fill="${pillBg}"/>`)
      svg.push(`    <circle cx="${fmt(pillX + pillPad + dotD / 2)}" cy="${fmt(pillY + pillH / 2)}" r="${dotD / 2}" fill="${dotColor}"/>`)
      svg.push(`    <text x="${fmt(pillX + pillPad + dotD + dotGap)}" y="${fmt(pillY + pillH / 2 + 5.5)}" font-family="${SANS_STACK}" font-size="16" font-weight="700" fill="${textColor}">${escXml(statusText)}</text>`)
    }
    cursorY += rowH
  })

  svg.push(`  </g>`)
  svg.push(`  <rect x="${innerX}" y="${fmt(tableY)}" width="${innerW}" height="${fmt(tableH)}" rx="17" ry="17" fill="none" stroke="#EBD5DC" stroke-width="1"/>`)

  // Deep-plum attendance band
  if (attendanceH > 0) {
    const attY = tableY + tableH + 24
    const attCenterY = fmt(attY + attendanceH / 2 + 7)
    svg.push(`  <rect x="${innerX}" y="${fmt(attY)}" width="${innerW}" height="${fmt(attendanceH)}" rx="14" ry="14" fill="url(#attGrad)"/>`)
    svg.push(`  <rect x="${innerX + 20}" y="${fmt(attY + (attendanceH - 28) / 2)}" width="4" height="28" rx="2" ry="2" fill="#E0A2B2"/>`)
    svg.push(`  <text x="${innerX + 38}" y="${attCenterY}" font-family="${SERIF_STACK}" font-size="20" font-weight="700" fill="#F1C6D1">学生出勤</text>`)
    svg.push(`  <line x1="${innerX + 134}" y1="${fmt(attY + 20)}" x2="${innerX + 134}" y2="${fmt(attY + attendanceH - 20)}" stroke="#FFEBEB" stroke-opacity="0.25" stroke-width="1"/>`)
    svg.push(`  <text x="${innerX + 156}" y="${attCenterY}" font-family="${SERIF_STACK}" font-size="20.5" fill="#F8EEE6">${escXml(attendance)}</text>`)
  }

  svg.push(`</g>`)
  svg.push(`</svg>`)
  return svg.join('\n')
}

function discoverFontFiles(customDir) {
  const files = []
  const candidates = []
  if (customDir) candidates.push(customDir)
  if (process.env.FONT_DIR) candidates.push(process.env.FONT_DIR)
  for (const dir of candidates) {
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (/\.(ttf|otf|ttc)$/i.test(entry)) files.push(path.join(dir, entry))
      }
    } catch {
      // Ignore missing font dir.
    }
  }
  return files
}

/**
 * 跨平台渲染「夜樱笺」PNG 图片并按内容摘要缓存。
 */
export async function ensureReportImage(options) {
  const { dataDir, date, table } = options
  const finalPath = reportImagePath(dataDir, date, table)
  const digest = reportImageDigest(table)

  try {
    const existing = await fsp.stat(finalPath)
    if (existing.isFile() && existing.size > 1000) return { path: finalPath, digest }
  } catch {
    // Render below.
  }

  await fsp.mkdir(path.dirname(finalPath), { recursive: true })
  const svg = buildReportSvg(table)
  const fontFiles = discoverFontFiles(options.fontDir)
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      loadSystemFonts: true,
      fontFiles,
      defaultFontFamily: 'Noto Serif CJK SC',
    },
  })
  const pngBuffer = resvg.render().asPng()
  if (!pngBuffer || pngBuffer.length < 1000) {
    const error = new Error('生成汇报图片失败：渲染器没有输出有效图片。')
    error.code = 'REPORT_IMAGE_FAILED'
    error.status = 500
    throw error
  }
  const tempPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`
  await fsp.writeFile(tempPath, pngBuffer)
  await fsp.rename(tempPath, finalPath)
  return { path: finalPath, digest }
}
