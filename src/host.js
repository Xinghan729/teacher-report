import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuth } from './auth.js'
import {
  acknowledgeUnknown,
  applyTransportResult,
  autoTick,
  ensureDay,
  generateReport,
  prepareManualSend,
  saveDayInputs,
  saveExamples,
  saveProfile,
  saveSettings,
  saveTimetable,
  saveWorkflow,
  setPushVerified,
  setReportText,
  skipDay,
  statusLabel,
  viewDay,
} from './engine.js'
import { buildShareLinks, createPushTransport } from './push.js'
import { ensureReportImage, reportImageDigest } from './report-image.js'
import { STATUSES, isPushVerified, normalizeState } from './state.js'
import { JsonStore, resolveDataDirectory, stateFilePath } from './store.js'
import { styleSummary } from './style.js'
import { TIME_ZONE, localDate, partsInTimeZone } from './time.js'
import { asLine, asString, clone, normalizeBaseUrl, nowIso } from './util.js'

const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url))
const MAX_BODY_BYTES = 2 * 1024 * 1024

const CATEGORY_LABELS = {
  teaching: '教学工作',
  student: '学生与班级工作',
  research: '教研与学习',
  other: '其他工作',
  highlights: '工作亮点',
  issues: '问题与反思',
  tomorrow: '明日安排',
}

function requestError(message, code = 'BAD_REQUEST', status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function requireDate(payload, fallback) {
  const date = payload?.date ?? fallback
  if (!validDate(date)) throw requestError('日期格式应为 YYYY-MM-DD。', 'BAD_DATE')
  return date
}

function reportImageUrl(date, table) {
  if (!table) return ''
  return `/api/report-image?date=${encodeURIComponent(date)}&v=${reportImageDigest(table)}`
}

function httpStatusFor(error) {
  if (Number.isInteger(error?.status)) return error.status
  if (['LOCKED', 'SENDING', 'SENT', 'UNKNOWN', 'BAD_STATE'].includes(error?.code)) return 409
  return 400
}

function writeJson(res, status, value, extraHeaders = {}) {
  if (res.headersSent) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw requestError('请求内容过大。', 'TOO_LARGE', 413)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw requestError('请求内容不是有效的 JSON。', 'BAD_JSON')
  }
}

function serveFile(res, relativePath, contentType) {
  let body
  try {
    body = fs.readFileSync(path.join(WEB_ROOT, relativePath))
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
    return
  }
  res.writeHead(200, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'",
  })
  res.end(body)
}

function escHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderSharePage({ date, title, dateLabel, targetGroup, imageUrl, reportText }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escHtml(title)} · ${escHtml(date)}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 16px 14px 40px;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #241b27; color: #f8eee6;
    }
    .wrap { max-width: 680px; margin: 0 auto; }
    .head { margin-bottom: 12px; }
    .kicker { font-size: 12px; color: #e0a2b2; letter-spacing: 0.08em; }
    h1 { margin: 4px 0 4px; font-size: 20px; color: #fffaf5; }
    .sub { font-size: 13px; color: #d3bcc6; }
    .group-bar {
      margin: 12px 0; padding: 10px 14px; border-radius: 12px;
      background: rgba(251, 233, 238, 0.12); border: 1px solid rgba(224, 162, 178, 0.3);
      font-size: 14px; color: #fde8ed;
    }
    .group-bar strong { color: #fff; }
    .tip {
      margin: 0 0 12px; font-size: 13px; color: #e8cfd7;
      display: flex; align-items: center; gap: 6px;
    }
    .img-card {
      background: #332030; border-radius: 16px; overflow: hidden;
      box-shadow: 0 16px 36px rgba(0,0,0,0.45);
    }
    .img-card img { display: block; width: 100%; height: auto; -webkit-touch-callout: default; }
    .actions {
      display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 14px;
    }
    .btn {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 12px 14px; border-radius: 12px; border: 0; font-size: 15px; font-weight: 600;
      text-decoration: none; cursor: pointer; text-align: center;
    }
    .btn-primary { background: #d4869b; color: #241b27; }
    .btn-ghost { background: rgba(255,250,245,0.12); color: #fffaf5; border: 1px solid rgba(255,250,245,0.2); }
    .btn-wide { grid-column: 1 / -1; }
    details {
      margin-top: 16px; background: rgba(255,250,245,0.06);
      border-radius: 12px; padding: 10px 14px;
    }
    summary { cursor: pointer; font-size: 13px; color: #e0c8d0; }
    pre {
      white-space: pre-wrap; word-break: break-word; font-size: 13px;
      color: #f3e4e9; margin: 10px 0 0; line-height: 1.6;
    }
    .toast {
      position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
      background: #fffaf5; color: #3c2533; padding: 10px 18px; border-radius: 99px;
      font-size: 13px; font-weight: 600; box-shadow: 0 8px 24px rgba(0,0,0,0.4);
      display: none;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head">
      <div class="kicker">夜桜の便り · 每日工作汇报</div>
      <h1>${escHtml(title)}</h1>
      <div class="sub">${escHtml(dateLabel)}</div>
    </div>
    ${targetGroup ? `<div class="group-bar">待转发目标群：<strong>${escHtml(targetGroup)}</strong></div>` : ''}
    <p class="tip">👆 微信内<strong>长按下方图片</strong>即可直接「转发给朋友 / 微信群」或「保存到手机」。</p>
    <div class="img-card">
      <img id="report-img" src="${escHtml(imageUrl)}" alt="今日工作汇报表格图片">
    </div>
    <div class="actions">
      <button class="btn btn-primary" type="button" id="share-btn">一键分享图片</button>
      <a class="btn btn-ghost" href="${escHtml(imageUrl)}" download="教师工作汇报-${escHtml(date)}.png">保存原图 PNG</a>
      <button class="btn btn-ghost" type="button" id="copy-btn">复制备用文字</button>
      <a class="btn btn-ghost" href="/?date=${encodeURIComponent(date)}">修改出勤 / 内容</a>
    </div>
    <details>
      <summary>查看纯文本备用稿</summary>
      <pre id="report-text">${escHtml(reportText)}</pre>
    </details>
  </div>
  <div class="toast" id="toast"></div>
  <script>
    (function () {
      var toastEl = document.getElementById('toast');
      function show(msg) {
        toastEl.textContent = msg;
        toastEl.style.display = 'block';
        setTimeout(function () { toastEl.style.display = 'none'; }, 3000);
      }
      var shareBtn = document.getElementById('share-btn');
      shareBtn.addEventListener('click', async function () {
        try {
          var imgUrl = document.getElementById('report-img').src;
          var resp = await fetch(imgUrl);
          var blob = await resp.blob();
          var file = new File([blob], '教师工作汇报-${escHtml(date)}.png', { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: '${escHtml(title)}' });
            return;
          }
          show('当前浏览器不支持直接分享，请长按图片转发或点「保存原图」。');
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          show('请长按上方图片转发到微信群。');
        }
      });
      document.getElementById('copy-btn').addEventListener('click', async function () {
        var text = document.getElementById('report-text').textContent || '';
        try {
          await navigator.clipboard.writeText(text);
          show('备用文字已复制');
        } catch {
          show('请手动长按下方文字复制');
        }
      });
    })();
  </script>
</body>
</html>`
}

export function createRuntime(options = {}) {
  const dataDir = options.dataDir || resolveDataDirectory()
  const store = new JsonStore(stateFilePath(dataDir), { now: options.now })
  const state = store.state
  const nowFn = options.now || (() => new Date())
  const auth = options.auth || createAuth({
    dataDir,
    password: options.authPassword ?? process.env.AUTH_PASSWORD ?? '',
    secret: options.authSecret ?? process.env.AUTH_SECRET ?? '',
  })
  const envPublicUrl = normalizeBaseUrl(options.publicUrl ?? process.env.PUBLIC_URL ?? '')
  const transport = options.transport || createPushTransport({ fetch: options.fetch })
  const renderImage = options.renderImage || ensureReportImage

  let chain = Promise.resolve()
  let closed = false
  let tickInFlight = false
  const info = {
    lastTickAt: null,
    lastTickError: null,
    lastTickOutcome: null,
    lastPushCheck: null,
  }

  function enqueue(fn) {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }

  function effectivePublicUrl() {
    return normalizeBaseUrl(state.settings.push?.publicUrl || envPublicUrl)
  }

  async function deliverJob(job) {
    const day = state.days[job.date]
    const table = day?.report?.table
    let digest = ''
    if (table) {
      try {
        const rendered = await renderImage({ dataDir, date: job.date, table })
        digest = rendered.digest
      } catch (error) {
        return {
          ok: false,
          verified: false,
          uncertain: false,
          code: 'REPORT_IMAGE_FAILED',
          message: asLine(error?.message || error, 500),
        }
      }
    }
    const sig = auth.signShareDate(job.date)
    const links = buildShareLinks(effectivePublicUrl(), job.date, sig, digest)
    return transport.send(job, state.settings.push, links)
  }

  function buildSnapshot(date, now) {
    const iso = now.toISOString()
    const parts = partsInTimeZone(now, TIME_ZONE)
    const today = parts.date
    const selected = date || today
    const day = viewDay(state, selected)
    const recent = Object.values(state.days)
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 21)
      .map((entry) => ({
        date: entry.date,
        status: entry.status,
        statusLabel: statusLabel(entry.status),
        sentAt: entry.sentAt,
        hasReport: Boolean(entry.report),
        errorCode: entry.errorCode || '',
        errorMessage: entry.errorMessage || '',
        skippedReason: entry.skippedReason || '',
      }))
    const sig = auth.signShareDate(selected)
    const sharePath = `/share/${encodeURIComponent(selected)}?sig=${encodeURIComponent(sig)}`
    return {
      ok: true,
      data: {
        date: selected,
        today,
        day,
        profile: clone(state.profile),
        timetable: clone(state.timetable),
        workflow: clone(state.workflow),
        examples: clone(state.examples),
        style: styleSummary(state.style),
        settings: clone(state.settings),
        recent,
        now: { iso, date: today, hm: parts.hm, weekday: parts.weekday, timeZone: TIME_ZONE },
        runtime: {
          lastTickAt: info.lastTickAt,
          lastTickError: info.lastTickError,
          lastTickOutcome: info.lastTickOutcome,
          lastPushCheck: info.lastPushCheck,
          dataWarning: store.warning,
          authEnabled: auth.enabled,
          envPublicUrl,
          effectivePublicUrl: effectivePublicUrl(),
        },
        reportImageUrl: reportImageUrl(selected, day?.report?.table || null),
        sharePath,
        statusLabels: Object.fromEntries(STATUSES.map((status) => [status, statusLabel(status)])),
        categoryLabels: CATEGORY_LABELS,
      },
    }
  }

  function ensureAndMaybeSave(date, now) {
    const had = Boolean(state.days[date])
    const countBefore = had ? state.days[date].items.length : 0
    const previousStatus = had ? state.days[date].status : null
    const day = ensureDay(state, date, now)
    const changed = !had || day.items.length !== countBefore || day.status !== previousStatus
    if (changed) store.save(state)
    return day
  }

  async function getSnapshot(payload = {}) {
    return enqueue(() => {
      const now = nowFn()
      const date = requireDate(payload, localDate(now, TIME_ZONE))
      ensureAndMaybeSave(date, now)
      return buildSnapshot(date, now)
    })
  }

  async function getReportImage(selectedDate) {
    return enqueue(async () => {
      const now = nowFn()
      const date = requireDate({ date: selectedDate }, localDate(now, TIME_ZONE))
      const day = ensureAndMaybeSave(date, now)
      const table = day.report?.table
      if (!table) throw requestError('请先生成今日报告，再查看图片。', 'NO_REPORT_IMAGE', 404)
      try {
        return await renderImage({ dataDir, date, table })
      } catch (error) {
        if (error?.code === 'REPORT_IMAGE_FAILED') throw error
        const failure = new Error(String(error?.message || error))
        failure.code = 'REPORT_IMAGE_FAILED'
        failure.status = 500
        throw failure
      }
    })
  }

  async function getShareData(selectedDate) {
    return enqueue(async () => {
      const now = nowFn()
      const date = requireDate({ date: selectedDate }, localDate(now, TIME_ZONE))
      const day = ensureAndMaybeSave(date, now)
      if (!day.report) {
        generateReport(state, date, now)
        store.save(state)
      }
      const table = day.report?.table
      let digest = ''
      if (table) {
        const rendered = await renderImage({ dataDir, date, table })
        digest = rendered.digest
      }
      return {
        date,
        title: table?.title || state.profile.title || '每日工作汇报',
        dateLabel: table?.dateLabel || date,
        targetGroup: state.settings.targetGroup || '',
        reportText: day.report?.text || '',
        digest,
        hasImage: Boolean(table),
      }
    })
  }

  async function testPush(selectedDate) {
    return enqueue(async () => {
      const now = nowFn()
      const push = state.settings.push
      let result
      try {
        result = await transport.verify(push, state.settings.targetGroup)
      } catch (error) {
        result = { ok: false, verified: false, code: 'PUSH_TEST_FAILED', message: String(error?.message || error) }
      }
      const ok = Boolean(result?.ok && result?.verified)
      info.lastPushCheck = {
        at: nowIso(nowFn()),
        mode: 'verify',
        ok,
        verified: ok,
        code: asLine(result?.code, 80),
        message: asLine(result?.message, 500),
      }
      if (ok) {
        setPushVerified(state, now)
        store.save(state)
        const fallback = localDate(nowFn(), TIME_ZONE)
        const selected = selectedDate ? requireDate({ date: selectedDate }, fallback) : fallback
        return buildSnapshot(selected, nowFn())
      }
      state.settings.push.verified = null
      store.save(state)
      throw requestError(result?.message || '测试推送失败，请检查密钥是否正确。', result?.code || 'PUSH_TEST_FAILED', 409)
    })
  }

  async function sendNow(payload) {
    return enqueue(async () => {
      const now = nowFn()
      const date = requireDate(payload, localDate(now, TIME_ZONE))
      const { job } = prepareManualSend(state, date, now)
      store.save(state)
      let result
      try {
        result = await deliverJob(job)
      } catch (error) {
        result = { ok: false, verified: false, uncertain: true, code: 'TRANSPORT_EXCEPTION', message: String(error?.message || error) }
      }
      const finishedAt = nowFn()
      applyTransportResult(state, date, job.id, result, finishedAt, { auto: false })
      store.save(state)
      info.lastPushCheck = {
        at: finishedAt.toISOString(),
        mode: 'send',
        ok: result?.ok === true && result?.verified === true,
        verified: result?.verified === true,
        code: asLine(result?.code, 80),
        message: asLine(result?.message, 500),
      }
      return buildSnapshot(date, finishedAt)
    })
  }

  function mutate(actionFn) {
    return enqueue(() => {
      const now = nowFn()
      const selected = actionFn(now)
      store.save(state)
      return buildSnapshot(selected || localDate(nowFn(), TIME_ZONE), nowFn())
    })
  }

  async function dispatch(action, payload = {}) {
    if (typeof action !== 'string') throw requestError('缺少操作类型。', 'BAD_ACTION')
    switch (action) {
      case 'saveProfile':
        return mutate(() => { saveProfile(state, payload); return payload.date })
      case 'saveSettings':
        return mutate(() => { saveSettings(state, payload); return payload.date })
      case 'saveTimetable':
        return mutate((now) => { saveTimetable(state, payload.entries, now); return payload.date })
      case 'saveWorkflow':
        return mutate((now) => { saveWorkflow(state, payload.entries, now); return payload.date })
      case 'saveExamples':
        return mutate(() => { saveExamples(state, payload.examples); return payload.date })
      case 'saveDay':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          saveDayInputs(state, date, payload, now)
          return date
        })
      case 'generateReport':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          generateReport(state, date, now)
          return date
        })
      case 'saveReport':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          setReportText(state, date, asString(payload.text, 12000), now)
          return date
        })
      case 'skipDay':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          skipDay(state, date, now)
          return date
        })
      case 'acknowledgeUnknown':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          acknowledgeUnknown(state, date, payload.result, now)
          return date
        })
      case 'syncDay':
        return mutate((now) => {
          const date = requireDate(payload, localDate(now, TIME_ZONE))
          ensureDay(state, date, now)
          return date
        })
      case 'testPush':
        return testPush(payload.date)
      case 'sendNow':
        return sendNow(payload)
      case 'importState':
        return mutate((now) => {
          const incoming = payload.state
          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
            throw requestError('导入的数据文件格式不正确。', 'BAD_IMPORT')
          }
          const normalized = normalizeState(incoming, now)
          // 保留当前已配置的推送密钥（如果导入文件里没有密钥）
          if (!normalized.settings.push.serverchanKey && state.settings.push.serverchanKey) {
            normalized.settings.push.serverchanKey = state.settings.push.serverchanKey
          }
          if (!normalized.settings.push.pushplusToken && state.settings.push.pushplusToken) {
            normalized.settings.push.pushplusToken = state.settings.push.pushplusToken
          }
          if (!normalized.settings.push.publicUrl && state.settings.push.publicUrl) {
            normalized.settings.push.publicUrl = state.settings.push.publicUrl
          }
          if (!normalized.settings.push.verified && state.settings.push.verified) {
            normalized.settings.push.verified = state.settings.push.verified
          }
          Object.assign(state, normalized)
          return payload.date
        })
      case 'refresh':
        return getSnapshot(payload)
      default:
        throw requestError(`不支持的操作：${action}`, 'UNKNOWN_ACTION')
    }
  }

  async function tickOnce() {
    if (tickInFlight || closed) return null
    tickInFlight = true
    try {
      const step = await enqueue(async () => {
        const now = nowFn()
        const result = await autoTick(
          state,
          now,
          (job) => deliverJob(job),
          async () => store.save(state)
        )
        info.lastTickAt = now.toISOString()
        info.lastTickOutcome = result?.outcome || null
        if (result?.outcome === 'sent-attempted') {
          info.lastPushCheck = {
            at: nowIso(nowFn()),
            mode: 'send',
            ok: result.result?.ok === true && result.result?.verified === true,
            verified: result.result?.verified === true,
            code: asLine(result.result?.code, 80),
            message: asLine(result.result?.message, 500),
          }
        }
        if (result?.changed && result.outcome !== 'sent-attempted') store.save(state)
        return result
      })
      info.lastTickError = null
      return step
    } catch (error) {
      info.lastTickError = String(error?.message || error)
      return { outcome: 'tick-error', error: info.lastTickError }
    } finally {
      tickInFlight = false
    }
  }

  function dispose() {
    closed = true
  }

  return {
    dataDir,
    store,
    state,
    auth,
    getSnapshot,
    getReportImage,
    getShareData,
    dispatch,
    tickOnce,
    dispose,
    transport,
    info,
    isPushVerified: () => isPushVerified(state.settings.push),
  }
}

export function createHandler(runtime, log = () => {}) {
  return async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = url.pathname

      if (req.method === 'GET' && pathname === '/healthz') {
        writeJson(res, 200, { ok: true, time: new Date().toISOString() })
        return
      }

      // 静态前端资源（始终可访问，前端负责显示登录框）
      if (req.method === 'GET' && (pathname === '/' || pathname === '/app' || pathname === '/app/')) {
        serveFile(res, 'index.html', 'text/html; charset=utf-8')
        return
      }
      if (req.method === 'GET' && pathname === '/assets/app.js') {
        serveFile(res, 'app.js', 'text/javascript; charset=utf-8')
        return
      }
      if (req.method === 'GET' && pathname === '/assets/styles.css') {
        serveFile(res, 'styles.css', 'text/css; charset=utf-8')
        return
      }

      // 签名分享路由（微信内直接查看高清图片与一键转发页）
      const shareImageMatch = /^\/share\/(\d{4}-\d{2}-\d{2})\/image\.png$/.exec(pathname)
      if (req.method === 'GET' && shareImageMatch) {
        const date = shareImageMatch[1]
        const sig = url.searchParams.get('sig') || ''
        if (!runtime.auth.verifyShareDate(date, sig)) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Forbidden')
          return
        }
        const rendered = await runtime.getReportImage(date)
        const image = fs.readFileSync(rendered.path)
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': image.length,
          'cache-control': 'public, max-age=300',
          'x-content-type-options': 'nosniff',
        })
        res.end(image)
        return
      }

      const sharePageMatch = /^\/share\/(\d{4}-\d{2}-\d{2})$/.exec(pathname)
      if (req.method === 'GET' && sharePageMatch) {
        const date = sharePageMatch[1]
        const sig = url.searchParams.get('sig') || ''
        if (!runtime.auth.verifyShareDate(date, sig)) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('分享链接无效或已过期。')
          return
        }
        const shareData = await runtime.getShareData(date)
        const imageUrl = `/share/${encodeURIComponent(date)}/image.png?sig=${encodeURIComponent(sig)}${shareData.digest ? `&v=${encodeURIComponent(shareData.digest)}` : ''}`
        const html = renderSharePage({ ...shareData, imageUrl })
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(html)
        return
      }

      // 登录与登出接口
      if (pathname === '/api/auth/login') {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 POST。' } })
          return
        }
        const body = await readJson(req)
        if (!runtime.auth.verifyPassword(body?.password)) {
          writeJson(res, 401, { ok: false, error: { code: 'BAD_PASSWORD', message: '访问密码不正确。' } })
          return
        }
        writeJson(res, 200, { ok: true }, { 'set-cookie': runtime.auth.sessionCookieHeader(req) })
        return
      }
      if (pathname === '/api/auth/logout') {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 POST。' } })
          return
        }
        writeJson(res, 200, { ok: true }, { 'set-cookie': runtime.auth.clearCookieHeader() })
        return
      }

      // 以下 API 均需鉴权（若启用了 AUTH_PASSWORD）
      if (!runtime.auth.isAuthenticated(req)) {
        writeJson(res, 401, { ok: false, error: { code: 'AUTH_REQUIRED', message: '请先输入访问密码。' } })
        return
      }

      if (pathname === '/api/report-image') {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 GET。' } })
          return
        }
        const date = url.searchParams.get('date') || undefined
        const rendered = await runtime.getReportImage(date)
        let image
        try {
          image = fs.readFileSync(rendered.path)
        } catch {
          throw requestError('汇报图片文件已不在，请重新生成报告。', 'REPORT_IMAGE_MISSING', 404)
        }
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': image.length,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        })
        res.end(image)
        return
      }

      if (pathname === '/api/backup') {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 GET。' } })
          return
        }
        const body = JSON.stringify(runtime.state, null, 2)
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="teacher-report-state-${localDate(new Date(), TIME_ZONE)}.json"`,
          'cache-control': 'no-store',
        })
        res.end(body)
        return
      }

      if (pathname === '/api/state') {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 GET。' } })
          return
        }
        const date = url.searchParams.get('date') || undefined
        writeJson(res, 200, await runtime.getSnapshot({ date }))
        return
      }

      if (pathname === '/api/action') {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '请使用 POST。' } })
          return
        }
        if (req.headers['x-teacher-report'] !== '1') {
          writeJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: '缺少同源请求标记。' } })
          return
        }
        const body = await readJson(req)
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw requestError('请求格式不正确。', 'BAD_JSON')
        writeJson(res, 200, await runtime.dispatch(body.action, body.payload && typeof body.payload === 'object' ? body.payload : {}))
        return
      }

      writeJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个页面。' } })
    } catch (error) {
      const status = httpStatusFor(error)
      if (status >= 500) log(String(error?.stack || error))
      writeJson(res, status, {
        ok: false,
        error: { code: error?.code || 'INTERNAL', message: String(error?.message || '操作失败') },
      })
    }
  }
}
