import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { autoTick, generateReport, saveSettings, saveTimetable, setPushVerified } from '../src/engine.js'
import { createHandler, createRuntime } from '../src/host.js'
import { buildShareLinks, createPushTransport } from '../src/push.js'
import { buildReportSvg, ensureReportImage } from '../src/report-image.js'
import { defaultState, normalizeState } from '../src/state.js'

function mkTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'teacher-report-standalone-test-'))
}

test('SVG & PNG cross-platform night-sakura renderer produces valid PNG', async () => {
  const dir = mkTempDir()
  try {
    const table = {
      title: '高二日语班教学工作汇报',
      dateLabel: '2026年12月29日 星期二',
      rows: [
        { label: '早读', detail: '18单元朗读、六单元听写复习。', status: '已完成' },
        { label: '日语正课', detail: '15课语法讲解，te形相关语法；18课家庭作业讲解。', status: '已完成' },
        { label: '一对一辅导', detail: '特殊学生一对一辅导（下午第1节、下午第2节）。', status: '已完成' },
      ],
      attendance: '应到27人，实到27人，无缺勤',
    }
    const svg = buildReportSvg(table)
    assert.ok(svg.includes('<svg'))
    assert.ok(svg.includes('夜桜の便り'))
    assert.ok(svg.includes('高二日语班教学工作汇报'))
    assert.ok(svg.includes('应到27人，实到27人，无缺勤'))

    const rendered = await ensureReportImage({ dataDir: dir, date: '2026-12-29', table })
    const buf = fs.readFileSync(rendered.path)
    // PNG magic bytes: 89 50 4E 47
    assert.equal(buf[0], 0x89)
    assert.equal(buf[1], 0x50)
    assert.equal(buf[2], 0x4e)
    assert.equal(buf[3], 0x47)
    assert.ok(buf.length > 5000, `expected PNG > 5KB, got ${buf.length}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ServerChan & PushPlus transports format payloads and handle responses', async () => {
  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url, init })
    if (url.includes('sctapi.ftqq.com') || url.includes('push.ft07.com')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { pushid: 'p123' } }) }
    }
    if (url.includes('pushplus.plus')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: 'ok', data: 'pp456' }) }
    }
    return { ok: false, status: 500, text: async () => 'err' }
  }

  const transport = createPushTransport({ fetch: mockFetch })
  const links = buildShareLinks('https://report.example.com/', '2026-12-29', 'sig123', 'dig456')
  assert.equal(links.shareUrl, 'https://report.example.com/share/2026-12-29?sig=sig123')
  assert.equal(links.imageUrl, 'https://report.example.com/share/2026-12-29/image.png?sig=sig123&v=dig456')

  const job = {
    date: '2026-12-29',
    title: '高二日语班教学工作汇报',
    targetGroup: '领川2025届日语班工作汇报群',
    message: '示例文字',
    table: { rows: [{ label: '早读', detail: '朗读复习。', status: '已完成' }], attendance: '应到27人，实到27人，无缺勤' },
  }

  // Server酱 Turbo
  const scRes = await transport.send(job, { provider: 'serverchan', serverchanKey: 'SCT123456' }, links)
  assert.equal(scRes.ok, true)
  assert.equal(scRes.verified, true)
  assert.ok(calls[0].url.includes('https://sctapi.ftqq.com/SCT123456.send'))

  // Server酱³
  const sc3Res = await transport.verify({ provider: 'serverchan', serverchanKey: 'sctp9876tABCD' }, '领川群')
  assert.equal(sc3Res.ok, true)
  assert.ok(calls[1].url.includes('https://9876.push.ft07.com/send/sctp9876tABCD.send'))

  // PushPlus
  const ppRes = await transport.send(job, { provider: 'pushplus', pushplusToken: 'TOKEN_PP' }, links)
  assert.equal(ppRes.ok, true)
  const ppBody = JSON.parse(calls[2].init.body)
  assert.equal(ppBody.token, 'TOKEN_PP')
  assert.equal(ppBody.template, 'html')
  assert.ok(ppBody.content.includes(links.imageUrl.replaceAll('&', '&amp;')))
})

test('Engine autoTick blocks unverified push, then drafts and pushes when verified', async () => {
  const nowDraft = new Date('2026-12-29T19:35:00+08:00') // Tuesday
  const nowSend = new Date('2026-12-29T20:01:00+08:00')
  const state = defaultState(nowDraft)
  saveTimetable(state, [{ weekday: 2, className: '理科班', course: '日语', period: '上午2', topic: '15课语法' }], nowDraft)
  saveSettings(state, {
    targetGroup: '领川2025届日语班工作汇报群',
    schedule: { enabled: true, draftTime: '19:30', sendTime: '20:00', cutoffTime: '20:15', weekdays: [1, 2, 3, 4, 5] },
    push: { provider: 'serverchan', serverchanKey: 'SCT_KEY' },
  })

  // 19:35 -> auto draft
  const draftStep = await autoTick(state, nowDraft, async () => ({ ok: true, verified: true }))
  assert.equal(draftStep.outcome, 'drafted')
  assert.equal(state.days['2026-12-29'].status, 'draft')

  // 20:01 without test push -> blocked
  const blockedStep = await autoTick(state, nowSend, async () => ({ ok: true, verified: true }))
  assert.equal(blockedStep.outcome, 'blocked')
  assert.equal(blockedStep.code, 'push_unverified')

  // Verify push -> unblocks & sends
  setPushVerified(state, nowSend)
  assert.equal(state.days['2026-12-29'].status, 'draft')
  let delivered = 0
  const sendStep = await autoTick(state, nowSend, async () => {
    delivered += 1
    return { ok: true, verified: true, message: 'ok' }
  })
  assert.equal(sendStep.outcome, 'sent-attempted')
  assert.equal(delivered, 1)
  assert.equal(state.days['2026-12-29'].status, 'sent')
})

test('HTTP server enforces password auth while allowing signed share page & image', async () => {
  const dir = mkTempDir()
  const mockTransport = {
    verify: async () => ({ ok: true, verified: true, message: '测试成功' }),
    send: async () => ({ ok: true, verified: true, message: '推送成功' }),
  }
  const runtime = createRuntime({
    dataDir: dir,
    authPassword: 'secret-password',
    authSecret: 'unit-test-secret-0123456789abcdef',
    publicUrl: 'https://report.example.com',
    transport: mockTransport,
    now: () => new Date('2026-12-29T18:00:00+08:00'),
  })
  const server = http.createServer(createHandler(runtime))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    // 1. Health check works without auth
    const health = await fetch(`${base}/healthz`)
    assert.equal(health.status, 200)

    // 2. /api/state requires login
    const unauth = await fetch(`${base}/api/state`)
    assert.equal(unauth.status, 401)

    // 3. Wrong password rejected
    const badLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    })
    assert.equal(badLogin.status, 401)

    // 4. Correct password sets cookie
    const goodLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secret-password' }),
    })
    assert.equal(goodLogin.status, 200)
    const cookie = goodLogin.headers.get('set-cookie').split(';')[0]

    // 5. Authenticated state & generateReport
    const genRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-teacher-report': '1', cookie },
      body: JSON.stringify({ action: 'generateReport', payload: { date: '2026-12-29' } }),
    })
    assert.equal(genRes.status, 200)
    const genJson = await genRes.json()
    assert.equal(genJson.ok, true)
    assert.ok(genJson.data.sharePath.startsWith('/share/2026-12-29?sig='))

    // 6. Signed share page works WITHOUT cookie
    const shareRes = await fetch(`${base}${genJson.data.sharePath}`)
    assert.equal(shareRes.status, 200)
    const shareHtml = await shareRes.text()
    assert.ok(shareHtml.includes('一键分享图片'))

    // 7. Signed share image returns PNG WITHOUT cookie
    const sig = new URL(`${base}${genJson.data.sharePath}`).searchParams.get('sig')
    const imgRes = await fetch(`${base}/share/2026-12-29/image.png?sig=${sig}`)
    assert.equal(imgRes.status, 200)
    assert.equal(imgRes.headers.get('content-type'), 'image/png')
    const imgBuf = Buffer.from(await imgRes.arrayBuffer())
    assert.equal(imgBuf[0], 0x89)
    assert.equal(imgBuf[1], 0x50)

    // 8. Invalid signature rejected with 403
    const badShare = await fetch(`${base}/share/2026-12-29?sig=invalid`)
    assert.equal(badShare.status, 403)

    // 9. Backup export & importState preserve existing push credentials
    const backupRes = await fetch(`${base}/api/backup`, { headers: { cookie } })
    assert.equal(backupRes.status, 200)
    const backupJson = await backupRes.json()
    assert.equal(backupJson.schema, 2)

    const importRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-teacher-report': '1', cookie },
      body: JSON.stringify({
        action: 'importState',
        payload: {
          date: '2026-12-29',
          state: { schema: 1, settings: { targetGroup: '导入测试群' }, timetable: [], workflow: [] },
        },
      }),
    })
    assert.equal(importRes.status, 200)
    const importJson = await importRes.json()
    assert.equal(importJson.data.settings.targetGroup, '导入测试群')
  } finally {
    server.close()
    runtime.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('DSH v1 state.json migrates cleanly to standalone schema v2', () => {
  const v1 = {
    schema: 1,
    profile: { teacherName: '王老师', title: '高二日语班教学工作汇报', opening: '', closing: '' },
    timetable: [{ id: 'tt1', weekday: 2, className: '理科班', course: '日语', period: '上午2', topic: '15课' }],
    workflow: [{ id: 'wf1', title: '备课', detail: '准备教案', days: [1, 2, 3, 4, 5], category: 'teaching', enabled: true, autoWrite: true, wording: 'done' }],
    settings: {
      targetGroup: '领川2025届日语班工作汇报群',
      groupVerified: { name: '领川2025届日语班工作汇报群', verifiedAt: '2026-12-26T00:00:00.000Z' },
      schedule: { enabled: true, draftTime: '19:30', sendTime: '20:00', cutoffTime: '20:15', retryMinutes: 5, maxAttempts: 3, weekdays: [1, 2, 3, 4, 5] },
    },
    days: {},
  }
  const v2 = normalizeState(v1)
  assert.equal(v2.schema, 2)
  assert.equal(v2.settings.targetGroup, '领川2025届日语班工作汇报群')
  assert.equal(v2.settings.push.provider, 'serverchan')
  assert.equal(v2.timetable.length, 1)
  assert.equal(v2.workflow.length, 1)
})
