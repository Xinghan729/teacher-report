import { asLine, normalizeBaseUrl } from './util.js'

const DEFAULT_TIMEOUT_MS = 15_000

function serverchanEndpoint(sendKey) {
  const key = String(sendKey || '').trim()
  // Server酱³ (sctp<uid>t...) 使用专属域名 https://<uid>.push.ft07.com/send/<key>.send
  const sc3 = /^sctp(\d+)t/i.exec(key)
  if (sc3) return `https://${sc3[1]}.push.ft07.com/send/${encodeURIComponent(key)}.send`
  return `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`
}

function escHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function buildMarkdownBody(job, links) {
  const lines = []
  if (job.targetGroup) {
    lines.push(`> **待转发目标群**：\`${job.targetGroup}\``)
    lines.push('')
  }
  if (links.imageUrl) {
    lines.push(`![今日工作汇报](${links.imageUrl})`)
    lines.push('')
    lines.push('长按上方「夜樱笺」图片即可直接转发到微信群。')
    lines.push('')
  }
  if (links.shareUrl) {
    lines.push(`👉 [打开手机快捷页（保存高清图 / 修改出勤）](${links.shareUrl})`)
    lines.push('')
  }
  if (job.table && Array.isArray(job.table.rows) && job.table.rows.length) {
    lines.push('| 序号 | 工作项目 | 工作内容 | 完成情况 |')
    lines.push('| :---: | :--- | :--- | :---: |')
    job.table.rows.forEach((row, idx) => {
      const cell = (v) => String(v || '').replaceAll('|', '｜').replace(/\s+/g, ' ').trim()
      lines.push(`| ${String(idx + 1).padStart(2, '0')} | ${cell(row.label)} | ${cell(row.detail)} | ${cell(row.status)} |`)
    })
    if (job.table.attendance) {
      lines.push('')
      lines.push(`**学生出勤**：${job.table.attendance}`)
    }
  } else if (job.message) {
    lines.push('```text')
    lines.push(job.message)
    lines.push('```')
  }
  if (!links.imageUrl) {
    lines.push('')
    lines.push('*提示：在「推送设置」填写公网访问地址（PUBLIC_URL）后，推送消息将直接内嵌「夜樱笺」表格图片与免密直达链接。*')
  }
  return lines.join('\n')
}

function buildHtmlBody(job, links) {
  const parts = []
  parts.push('<div style="font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',\'Microsoft YaHei\',sans-serif;color:#3c2533;line-height:1.6;">')
  if (job.targetGroup) {
    parts.push(`<p style="margin:0 0 12px;padding:10px 12px;background:#fbe9ee;border-radius:8px;font-size:14px;"><strong>待转发目标群：</strong>${escHtml(job.targetGroup)}</p>`)
  }
  if (links.imageUrl) {
    parts.push(`<p style="margin:0 0 10px;"><img src="${escHtml(links.imageUrl)}" alt="今日工作汇报" style="width:100%;max-width:640px;border-radius:12px;display:block;"/></p>`)
    parts.push('<p style="margin:0 0 14px;font-size:13px;color:#886678;">长按上方「夜樱笺」图片可直接转发到微信群。</p>')
  }
  if (links.shareUrl) {
    parts.push(`<p style="margin:0 0 16px;"><a href="${escHtml(links.shareUrl)}" style="display:inline-block;padding:10px 16px;background:#81465a;color:#fff;text-decoration:none;border-radius:8px;font-size:14px;">打开手机快捷页（保存高清图 / 修改出勤）</a></p>`)
  }
  if (job.table && Array.isArray(job.table.rows) && job.table.rows.length) {
    parts.push('<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:12px;">')
    parts.push('<thead><tr style="background:#f9e7eb;color:#81465a;"><th style="padding:6px;border:1px solid #ebd5dc;">序号</th><th style="padding:6px;border:1px solid #ebd5dc;text-align:left;">项目</th><th style="padding:6px;border:1px solid #ebd5dc;text-align:left;">内容</th><th style="padding:6px;border:1px solid #ebd5dc;">情况</th></tr></thead><tbody>')
    job.table.rows.forEach((row, idx) => {
      parts.push(`<tr><td style="padding:6px;border:1px solid #f1dfe5;text-align:center;">${String(idx + 1).padStart(2, '0')}</td><td style="padding:6px;border:1px solid #f1dfe5;"><strong>${escHtml(row.label)}</strong></td><td style="padding:6px;border:1px solid #f1dfe5;">${escHtml(row.detail)}</td><td style="padding:6px;border:1px solid #f1dfe5;text-align:center;">${escHtml(row.status)}</td></tr>`)
    })
    parts.push('</tbody></table>')
    if (job.table.attendance) {
      parts.push(`<p style="margin:0 0 10px;padding:8px 12px;background:#3f2435;color:#f8eee6;border-radius:8px;font-size:13px;"><strong>学生出勤：</strong>${escHtml(job.table.attendance)}</p>`)
    }
  } else if (job.message) {
    parts.push(`<pre style="white-space:pre-wrap;background:#fffaf5;padding:12px;border:1px solid #ebd5dc;border-radius:8px;font-size:13px;">${escHtml(job.message)}</pre>`)
  }
  if (!links.imageUrl) {
    parts.push('<p style="font-size:12px;color:#8a7a82;">提示：在「推送设置」填写公网访问地址（PUBLIC_URL）后，推送消息将直接内嵌「夜樱笺」表格图片。</p>')
  }
  parts.push('</div>')
  return parts.join('')
}

async function fetchJsonWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: res.status, ok: res.ok, json, text }
  } finally {
    clearTimeout(timer)
  }
}

async function sendViaServerChan(fetchImpl, pushConfig, title, desp, shortText, timeoutMs) {
  const key = String(pushConfig.serverchanKey || '').trim()
  if (!key) {
    return { ok: false, verified: false, uncertain: false, code: 'NO_PUSH_KEY', message: '未填写 Server酱 SendKey。' }
  }
  const url = serverchanEndpoint(key)
  const params = new URLSearchParams()
  params.set('title', title.slice(0, 32))
  params.set('desp', desp)
  if (shortText) params.set('short', shortText.slice(0, 64))
  try {
    const resp = await fetchJsonWithTimeout(fetchImpl, url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: params.toString(),
    }, timeoutMs)
    const code = resp.json?.code
    if (resp.ok && (code === 0 || code === '0')) {
      return {
        ok: true,
        verified: true,
        uncertain: false,
        code: '',
        message: '已通过 Server酱推送到微信。',
        ack: { provider: 'serverchan', pushid: resp.json?.data?.pushid || '' },
      }
    }
    const detail = asLine(resp.json?.message || resp.json?.info || resp.text || `HTTP ${resp.status}`, 300)
    return {
      ok: false,
      verified: false,
      uncertain: false,
      code: 'SERVERCHAN_ERROR',
      message: `Server酱推送失败：${detail}`,
    }
  } catch (error) {
    const aborted = error?.name === 'AbortError'
    return {
      ok: false,
      verified: false,
      uncertain: aborted,
      code: aborted ? 'PUSH_TIMEOUT' : 'NETWORK_ERROR',
      message: aborted
        ? 'Server酱请求超时，手机是否收到不确定，请打开微信确认。'
        : `连接 Server酱失败：${asLine(error?.message || error, 300)}`,
    }
  }
}

async function sendViaPushPlus(fetchImpl, pushConfig, title, htmlContent, timeoutMs) {
  const token = String(pushConfig.pushplusToken || '').trim()
  if (!token) {
    return { ok: false, verified: false, uncertain: false, code: 'NO_PUSH_KEY', message: '未填写 PushPlus Token。' }
  }
  const payload = {
    token,
    title: title.slice(0, 60),
    content: htmlContent,
    template: 'html',
  }
  if (pushConfig.pushplusTopic) payload.topic = String(pushConfig.pushplusTopic).trim()
  try {
    const resp = await fetchJsonWithTimeout(fetchImpl, 'https://www.pushplus.plus/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
    }, timeoutMs)
    const code = resp.json?.code
    if (resp.ok && (code === 200 || code === '200')) {
      return {
        ok: true,
        verified: true,
        uncertain: false,
        code: '',
        message: '已通过 PushPlus 推送到微信。',
        ack: { provider: 'pushplus', data: resp.json?.data || '' },
      }
    }
    const detail = asLine(resp.json?.msg || resp.text || `HTTP ${resp.status}`, 300)
    return {
      ok: false,
      verified: false,
      uncertain: false,
      code: 'PUSHPLUS_ERROR',
      message: `PushPlus 推送失败：${detail}`,
    }
  } catch (error) {
    const aborted = error?.name === 'AbortError'
    return {
      ok: false,
      verified: false,
      uncertain: aborted,
      code: aborted ? 'PUSH_TIMEOUT' : 'NETWORK_ERROR',
      message: aborted
        ? 'PushPlus 请求超时，手机是否收到不确定，请打开微信确认。'
        : `连接 PushPlus 失败：${asLine(error?.message || error, 300)}`,
    }
  }
}

export function buildShareLinks(publicUrl, date, sig, imageDigest) {
  const base = normalizeBaseUrl(publicUrl)
  if (!base || !date || !sig) return { shareUrl: '', imageUrl: '' }
  const q = `sig=${encodeURIComponent(sig)}`
  const v = imageDigest ? `&v=${encodeURIComponent(imageDigest)}` : ''
  return {
    shareUrl: `${base}/share/${encodeURIComponent(date)}?${q}`,
    imageUrl: `${base}/share/${encodeURIComponent(date)}/image.png?${q}${v}`,
  }
}

export function createPushTransport(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS

  async function verify(pushConfig, targetGroup = '') {
    const title = '教师汇报 · 推送通道测试成功'
    const hint = targetGroup ? `待转发目标群：${targetGroup}` : '可在设置中填写待转发的微信群名称'
    if (pushConfig.provider === 'pushplus') {
      const html = `<div style="font-family:-apple-system,sans-serif;color:#3c2533;line-height:1.6;"><p><strong>微信推送通道已连通！</strong></p><p>${escHtml(hint)}</p><p style="color:#886678;font-size:13px;">每日到点后，系统会自动生成「夜樱笺」表格图片并推送到你的微信，点开即可一键保存或转发进群。</p></div>`
      return sendViaPushPlus(fetchImpl, pushConfig, title, html, timeoutMs)
    }
    const md = `**微信推送通道已连通！**\n\n- ${hint}\n- 每日到点后，系统会自动生成「夜樱笺」表格图片并推送到你的微信，点开即可一键转发进群。`
    return sendViaServerChan(fetchImpl, pushConfig, title, md, '教师汇报推送通道测试成功', timeoutMs)
  }

  async function send(job, pushConfig, links = { shareUrl: '', imageUrl: '' }) {
    const title = `${job.title || '每日工作汇报'}（${job.date}）`
    const shortText = job.targetGroup
      ? `请转发至：${job.targetGroup}`
      : '今日工作汇报已生成，点开查看图片'
    if (pushConfig.provider === 'pushplus') {
      const html = buildHtmlBody(job, links)
      return sendViaPushPlus(fetchImpl, pushConfig, title, html, timeoutMs)
    }
    const md = buildMarkdownBody(job, links)
    return sendViaServerChan(fetchImpl, pushConfig, title, md, shortText, timeoutMs)
  }

  return { verify, send }
}
