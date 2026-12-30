(function () {
  'use strict'

  const WD = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']
  const CATEGORY = {
    teaching: '教学',
    student: '学生与班级',
    research: '教研',
    other: '其他',
    highlights: '工作亮点',
    issues: '问题与反思',
    tomorrow: '明日安排',
  }
  const TABS = [
    ['today', '今日'],
    ['examples', '示例与资料'],
    ['timetable', '课表'],
    ['workflow', '固定流程'],
    ['settings', '推送设置'],
    ['history', '历史记录'],
  ]
  const STATUS_TONE = {
    new: 'muted', draft: 'amber', sending: 'blue', sent: 'green',
    failed: 'red', unknown: 'purple', skipped: 'grey', blocked: 'red',
  }
  const OUTCOME_LABEL = {
    disabled: '自动推送未开启',
    'off-day': '今天不是推送日',
    'before-draft': '还没到出稿时间',
    'before-send': '等待推送时间',
    'waiting-retry': '等待自动重试',
    drafted: '已自动生成草稿',
    'sent-attempted': '已尝试推送',
    sent: '已推送到手机',
    blocked: '推送前被拦下',
    'auto-suppressed': '自动推送已停止',
    'attempts-exhausted': '自动重试次数已用完',
    'cutoff-closed': '已过最晚截止时间',
    'already-closed': '今日任务已结束',
  }
  const PROVIDER_LABEL = {
    serverchan: 'Server酱（微信推送）',
    pushplus: 'PushPlus（微信推送）',
  }

  const app = document.getElementById('app')
  const state = {
    loading: true,
    authRequired: false,
    loginError: '',
    loginBusy: false,
    error: null,
    data: null,
    draft: null,
    tab: 'today',
    date: null,
    dirtyTabs: new Set(),
    busy: null,
    toast: null,
    toastTimer: null,
    modal: null,
    snapshotSignature: '',
  }

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESC[ch])
  }

  function id(prefix) {
    return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  }

  function pad2(n) {
    return String(n).padStart(2, '0')
  }

  function dateParts(date) {
    const bits = String(date || '').split('-').map(Number)
    const y = bits[0]
    const m = bits[1]
    const d = bits[2]
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7
    return { y, m, d, wd }
  }

  function addDays(date, delta) {
    const d = new Date(date + 'T00:00:00Z')
    d.setUTCDate(d.getUTCDate() + delta)
    return d.toISOString().slice(0, 10)
  }

  function dateLabel(date) {
    const p = dateParts(date)
    return p.m + '月' + p.d + '日'
  }

  function weekdayList(days) {
    const list = Array.from(new Set((days || []).map(Number))).sort((a, b) => a - b)
    if (!list.length) return '未选择'
    if (list.length === 7) return '每天'
    if (list.length === 5 && list.every((n) => n >= 1 && n <= 5)) return '工作日'
    if (list.length === 6 && list.every((n) => n >= 1 && n <= 6)) return '周一至周六'
    if (list.length === 2 && list.includes(6) && list.includes(7)) return '周末'
    return list.map((n) => WD[n] || n).join('、')
  }

  function zoneClock(iso) {
    if (!iso) return ''
    try {
      const text = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(iso))
      return text === '24:00' ? '00:00' : text
    } catch {
      return ''
    }
  }

  function zoneDateTime(iso) {
    if (!iso) return ''
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(iso))
    } catch {
      return ''
    }
  }

  function shorten(text, n) {
    const value = String(text || '')
    return value.length > n ? value.slice(0, n) + '…' : value
  }

  function setPath(obj, path, value) {
    const keys = path.split('.')
    let cur = obj
    for (let i = 0; i < keys.length - 1; i += 1) {
      if (cur == null) return
      cur = cur[keys[i]]
    }
    if (cur != null) cur[keys[keys.length - 1]] = value
  }

  // ---------------------------------------------------------------------------
  // Network
  // ---------------------------------------------------------------------------

  async function request(url, options) {
    let res
    try {
      res = await fetch(url, Object.assign({ cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } }, options || {}))
    } catch {
      throw new Error('无法连接教师汇报服务，请检查网络或服务是否在线。')
    }
    let body = null
    try { body = await res.json() } catch { body = null }
    if (res.status === 401 && body && body.error && body.error.code === 'AUTH_REQUIRED') {
      state.authRequired = true
      state.loading = false
      render()
      const err = new Error('请先输入访问密码。')
      err.code = 'AUTH_REQUIRED'
      throw err
    }
    if (!res.ok || !body || body.ok === false) {
      const error = new Error((body && body.error && body.error.message) || ('请求失败（' + res.status + '）'))
      error.code = body && body.error && body.error.code
      throw error
    }
    return body
  }

  function act(name, payload) {
    return request('/api/action', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-teacher-report': '1' },
      body: JSON.stringify({ action: name, payload: payload || {} }),
    })
  }

  function getSnapshot(date) {
    return request('/api/state' + (date ? '?date=' + encodeURIComponent(date) : ''))
  }

  // ---------------------------------------------------------------------------
  // Draft + snapshot
  // ---------------------------------------------------------------------------

  function buildDraft() {
    const d = state.data
    const push = d.settings.push || {}
    return {
      today: {
        items: (d.day.items || []).map((item) => ({
          id: item.id, source: item.source, sourceId: item.sourceId, category: item.category,
          title: item.title || '', detail: item.detail || '', done: Boolean(item.done),
          actual: item.actual || '', auto: Boolean(item.auto),
        })),
        extra: d.day.extra || '', highlights: d.day.highlights || '',
        issues: d.day.issues || '', tomorrow: d.day.tomorrow || '',
        attendance: Object.assign({ expected: '', actual: '', absent: '' }, d.day.attendance || {}),
        reportText: d.day.report ? (d.day.report.text || '') : '',
      },
      profile: Object.assign({ teacherName: '', title: '', opening: '', closing: '' }, d.profile),
      examples: (d.examples || []).map((ex) => ({ id: ex.id, title: ex.title || '', text: ex.text || '' })),
      timetable: (d.timetable || []).map((entry) => Object.assign({}, entry)),
      workflow: (d.workflow || []).map((flow) => Object.assign({}, flow, { days: Array.isArray(flow.days) ? flow.days.slice() : [] })),
      settings: {
        targetGroup: d.settings.targetGroup || '',
        schedule: Object.assign({}, d.settings.schedule, {
          weekdays: Array.isArray(d.settings.schedule.weekdays) ? d.settings.schedule.weekdays.slice() : [],
        }),
        push: {
          provider: push.provider || 'serverchan',
          serverchanKey: push.serverchanKey || '',
          pushplusToken: push.pushplusToken || '',
          pushplusTopic: push.pushplusTopic || '',
          publicUrl: push.publicUrl || '',
        },
      },
    }
  }

  function useSnapshot(response, options) {
    if (!response || !response.ok || !response.data) throw new Error('服务返回了无法识别的数据。')
    const opts = options || {}
    const full = opts.replaceAll === true || !state.draft
    state.authRequired = false
    state.data = response.data
    state.snapshotSignature = snapshotSignature(response.data)
    state.date = response.data.date
    state.loading = false
    state.error = null
    if (full) {
      state.draft = buildDraft()
      state.dirtyTabs.clear()
    } else {
      const fresh = buildDraft()
      for (const part of opts.refresh || []) {
        state.draft[part] = fresh[part]
        state.dirtyTabs.delete(part)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Toast, modal, busy
  // ---------------------------------------------------------------------------

  function renderToast() {
    const root = document.getElementById('toast-root')
    if (!root) return
    if (!state.toast) { root.innerHTML = ''; return }
    const t = state.toast
    root.innerHTML = '<div class="toast toast-' + esc(t.type) + '" role="' + (t.type === 'error' ? 'alert' : 'status') + '">' +
      '<span class="toast-dot" aria-hidden="true"></span>' +
      '<span class="toast-text">' + esc(t.message) + '</span>' +
      '<button class="toast-x" type="button" data-action="dismiss-toast" aria-label="关闭提示">×</button>' +
      '</div>'
  }

  function showToast(message, type, ms) {
    if (state.toastTimer) clearTimeout(state.toastTimer)
    state.toast = { message, type: type || 'info' }
    renderToast()
    state.toastTimer = setTimeout(function () {
      state.toast = null
      state.toastTimer = null
      renderToast()
    }, ms || 4200)
  }

  function renderOverlay() {
    const root = document.getElementById('overlay-root')
    if (!root) return
    if (state.busy) {
      root.innerHTML = '<div class="modal-backdrop"><div class="modal modal-busy" role="status" aria-live="polite">' +
        '<span class="spinner" aria-hidden="true"></span>' +
        '<h3 id="modal-title">' + esc(state.busy.label || '请稍候…') + '</h3>' +
        (state.busy.detail ? '<p>' + esc(state.busy.detail) + '</p>' : '') +
        '</div></div>'
      return
    }
    const m = state.modal
    if (m && m.type === 'confirm') {
      root.innerHTML = '<div class="modal-backdrop"><div class="modal modal-confirm" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<button class="modal-x" type="button" data-action="modal-cancel" aria-label="关闭">×</button>' +
        '<h3 id="modal-title">' + esc(m.title) + '</h3>' +
        '<div class="modal-body">' + m.html + '</div>' +
        '<div class="modal-actions">' +
        '<button class="btn ghost" type="button" data-action="modal-cancel">' + esc(m.cancelLabel || '取消') + '</button>' +
        '<button class="btn ' + (m.tone === 'seal' ? 'seal' : 'primary') + '" type="button" data-action="modal-confirm">' + esc(m.confirmLabel || '确认') + '</button>' +
        '</div></div></div>'
      return
    }
    root.innerHTML = ''
  }

  function openConfirm(options) {
    state.modal = Object.assign({ type: 'confirm', cancelLabel: '取消', tone: 'primary' }, options)
    renderOverlay()
  }

  function closeModal() {
    state.modal = null
    renderOverlay()
  }

  async function doBusy(label, fn) {
    if (state.busy) return
    state.modal = null
    state.busy = { label, detail: '' }
    render()
    try {
      await fn()
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') return
      console.error(err)
      showToast(err && err.message ? err.message : '操作失败，请稍后重试。', 'error', 7000)
    } finally {
      state.busy = null
      render()
    }
  }

  // ---------------------------------------------------------------------------
  // Render: shell & login
  // ---------------------------------------------------------------------------

  function renderLogin() {
    app.innerHTML = '<div class="login-wrap"><div class="login-card">' +
      '<div class="brand"><div class="brand-seal" aria-hidden="true">日</div>' +
      '<div class="brand-text"><div class="brand-name">教师汇报 · 云端版</div><div class="brand-tagline">无需电脑，定时出稿并推送到微信</div></div></div>' +
      '<h1>输入访问密码</h1>' +
      '<p class="lede">请输入部署时设置的 AUTH_PASSWORD 登录工作台。</p>' +
      (state.loginError ? '<div class="login-error">' + esc(state.loginError) + '</div>' : '') +
      '<form class="login-form" id="login-form">' +
      '<label class="field"><span>访问密码</span><input type="password" id="login-password" autocomplete="current-password" placeholder="请输入密码" required></label>' +
      '<button class="btn primary wide" type="submit"' + (state.loginBusy ? ' disabled' : '') + '>' + (state.loginBusy ? '正在登录…' : '登录') + '</button>' +
      '</form></div></div>'
    const form = document.getElementById('login-form')
    if (form) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault()
        const input = document.getElementById('login-password')
        const password = input ? input.value : ''
        state.loginBusy = true
        state.loginError = ''
        renderLogin()
        try {
          await request('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ password }),
          })
          state.loginBusy = false
          state.authRequired = false
          await loadInitial()
        } catch (err) {
          state.loginBusy = false
          state.loginError = (err && err.message) || '登录失败'
          renderLogin()
        }
      })
    }
  }

  function render() {
    if (state.authRequired) {
      renderLogin()
      renderOverlay()
      renderToast()
      return
    }
    if (state.loading && !state.data) {
      app.innerHTML = '<div class="boot" role="status"><span class="boot-seal">日</span><span>正在打开今日汇报…</span></div>'
      renderOverlay()
      renderToast()
      return
    }
    if (state.error && !state.data) {
      app.innerHTML = '<div class="fatal" role="alert"><div class="fatal-seal" aria-hidden="true">!</div>' +
        '<p class="eyebrow">教师汇报</p><h1>没能打开页面</h1>' +
        '<p>' + esc(state.error) + '</p>' +
        '<button class="btn primary" type="button" data-action="retry-load">重新打开</button></div>'
      renderOverlay()
      renderToast()
      return
    }
    if (!state.data || !state.draft) return
    const dirty = state.dirtyTabs.size > 0
    app.innerHTML = '<div class="shell">' + renderTopbar(dirty) + renderTabs() +
      '<main class="page">' + renderCurrentTab() + '</main>' +
      '<footer class="page-footer"><span>只写有依据的内容</span><i></i><span>无需电脑与 Agent</span><i></i><span>定时出图推送到微信</span></footer>' +
      '</div>'
    autoGrowAll()
    renderOverlay()
    renderToast()
  }

  function renderTopbar(dirty) {
    const authOn = Boolean(state.data && state.data.runtime && state.data.runtime.authEnabled)
    return '<header class="topbar">' +
      '<div class="brand"><div class="brand-seal" aria-hidden="true">日</div>' +
      '<div class="brand-text"><div class="brand-name">教师汇报</div><div class="brand-tagline">云端自动出稿 · 微信一键转发</div></div></div>' +
      '<div class="topbar-tools">' +
      '<span class="dirty-badge" data-dirty-badge' + (dirty ? '' : ' hidden') + '>有未保存的修改</span>' +
      '<button class="text-btn" type="button" data-action="discard-changes"' + (dirty ? '' : ' disabled') + '>放弃修改</button>' +
      (authOn ? '<button class="text-btn" type="button" data-action="logout">退出</button>' : '') +
      '<button class="icon-btn" type="button" data-action="refresh" aria-label="刷新数据" title="刷新数据">↻</button>' +
      '</div></header>'
  }

  function renderTabs() {
    return '<nav class="tabs" role="tablist" aria-label="教师汇报工作台">' + TABS.map(function (entry) {
      const active = state.tab === entry[0]
      return '<button class="tab' + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-action="tab" data-tab="' + entry[0] + '">' + entry[1] + '</button>'
    }).join('') + '</nav>'
  }

  function renderCurrentTab() {
    switch (state.tab) {
      case 'examples': return renderExamplesTab()
      case 'timetable': return renderTimetableTab()
      case 'workflow': return renderWorkflowTab()
      case 'settings': return renderSettingsTab()
      case 'history': return renderHistoryTab()
      default: return renderTodayTab()
    }
  }

  function pageIntro(eyebrow, title, lede, extra) {
    return '<div class="page-intro"><div><p class="eyebrow">' + esc(eyebrow) + '</p><h1>' + esc(title) + '</h1>' +
      (lede ? '<p class="lede">' + esc(lede) + '</p>' : '') + '</div>' + (extra || '') + '</div>'
  }

  function statusPill(label, status) {
    return '<span class="status-pill tone-' + (STATUS_TONE[status] || 'muted') + '"><i aria-hidden="true"></i>' + esc(label) + '</span>'
  }

  // ---------------------------------------------------------------------------
  // Today
  // ---------------------------------------------------------------------------

  function renderTodayTab() {
    const d = state.data
    const day = d.day
    const draft = state.draft.today
    const p = dateParts(state.date)
    const isToday = state.date === d.today
    const activeWeekday = (d.settings.schedule.weekdays || []).includes(p.wd)
    const datebar = '<div class="datebar">' +
      '<button class="round-btn" type="button" data-action="prev-day" aria-label="前一天">←</button>' +
      '<div class="datebar-main"><span class="datebar-kicker">' + (isToday ? '今天' : '翻看日期') + '</span>' +
      '<h1 class="datebar-title">' + p.m + '月' + p.d + '日 <small>' + WD[p.wd] + '</small></h1>' +
      '<span class="datebar-sub">' + p.y + '年 · 北京时间</span></div>' +
      '<div class="datebar-side"><button class="btn ghost small" type="button" data-action="go-today"' + (isToday ? ' disabled' : '') + '>回到今天</button>' +
      '<button class="round-btn" type="button" data-action="next-day" aria-label="后一天">→</button></div></div>'
    return datebar + '<div class="today-layout"><div class="today-main">' +
      (activeWeekday ? '' : '<div class="notice notice-soft"><strong>' + WD[p.wd] + '不是自动推送日。</strong><span>你仍然可以手动生成并推送这一天的汇报；自动推送会按设置里的星期执行。</span></div>') +
      renderDayCard(day, draft) + '</div><aside class="today-side">' + renderReportCard(day, draft) + renderPushCard(day, draft) + '</aside></div>'
  }

  function renderDayCard(day, draft) {
    const locked = day.locked
    const doneCount = draft.items.filter((item) => item.done).length
    const total = draft.items.length
    const hasExtras = Boolean((draft.extra || '').trim() || (draft.highlights || '').trim() || (draft.issues || '').trim() || (draft.tomorrow || '').trim())
    let itemsHtml = ''
    if (!total) {
      itemsHtml = '<div class="empty-state"><span class="empty-mark" aria-hidden="true">空</span><h3>今天还没有可带入的工作条目</h3>' +
        '<p>可以先设置课表和固定工作流程，系统会按星期自动把条目带到这里。也可以保存后直接在下面补写。</p>' +
        '<div class="btn-row"><button class="btn ghost" type="button" data-action="tab" data-tab="timetable">去设置课表</button>' +
        '<button class="btn ghost" type="button" data-action="tab" data-tab="workflow">去设置工作流程</button></div></div>'
    } else {
      itemsHtml = '<div class="work-list">' + draft.items.map(function (item, index) {
        const source = item.source === 'timetable' ? '课表' : '流程'
        const sourceClass = item.source === 'timetable' ? 'blue' : 'green'
        return '<div class="work-item' + (item.done ? ' is-done' : '') + '">' +
          '<input class="tick" type="checkbox" data-bind="today.items.' + index + '.done"' + (item.done ? ' checked' : '') + (locked ? ' disabled' : '') + ' aria-label="将「' + esc(item.title) + '」计入今日汇报">' +
          '<div class="work-body"><div class="work-head"><span class="work-title">' + esc(item.title || '未命名工作') + '</span>' +
          '<span class="tag tag-' + sourceClass + '">' + source + '</span>' +
          (item.auto ? '<span class="tag tag-quiet">自动带入</span>' : '<span class="tag tag-quiet">已调整</span>') +
          '</div><textarea class="work-input" data-bind="today.items.' + index + '.actual" data-auto-grow rows="1"' + (locked ? ' readonly' : '') + ' aria-label="' + esc(item.title) + '的汇报措辞">' + esc(item.actual) + '</textarea>' +
          '<p class="work-foot">' + (item.auto ? '未修改时会跟随课表或流程自动更新。' : '你改过这一条，之后不会再被自动覆盖。') + '</p></div></div>'
      }).join('') + '</div>'
    }
    return '<article class="card day-card"><div class="section-head"><div>' +
      '<p class="eyebrow">今日事实</p><h2>今天完成了什么？</h2>' +
      '<p class="lede">来自课表和固定流程的条目已经备好。勾选要写进汇报的内容，也可以改成今天的真实情况。</p></div>' +
      '<div class="count-box" aria-label="' + doneCount + ' / ' + total + ' 条将写入报告"><strong>' + doneCount + '</strong><span>/ ' + total + ' 条</span></div></div>' +
      '<div class="attendance-card"><div class="attendance-head"><div><strong>学生出勤</strong><span>可选 · 留空就不写进报告</span></div></div>' +
      '<div class="form-grid attendance-grid">' +
      '<label class="field"><span>应到人数</span><input type="text" inputmode="numeric" data-bind="today.attendance.expected" value="' + esc(draft.attendance.expected) + '" maxlength="20" placeholder="如 27"' + (locked ? ' readonly' : '') + '></label>' +
      '<label class="field"><span>实到人数</span><input type="text" inputmode="numeric" data-bind="today.attendance.actual" value="' + esc(draft.attendance.actual) + '" maxlength="20" placeholder="如 27"' + (locked ? ' readonly' : '') + '></label>' +
      '<label class="field field-wide"><span>缺勤名单及原因 <small>无缺勤可留空</small></span><input type="text" data-bind="today.attendance.absent" value="' + esc(draft.attendance.absent) + '" maxlength="300" placeholder="如：张三（病假）、李四（事假）"' + (locked ? ' readonly' : '') + '></label>' +
      '</div></div>' + itemsHtml +
      '<details class="extras"' + (hasExtras ? ' open' : '') + '><summary><span><strong>补充与回顾</strong><span class="summary-hint">其他工作、亮点、问题、明日安排</span></span><span class="chev" aria-hidden="true">⌄</span></summary>' +
      '<div class="form-grid two"><label class="field field-wide"><span>其他工作 <small>每行一项</small></span><textarea data-bind="today.extra" data-auto-grow rows="2"' + (locked ? ' readonly' : '') + ' placeholder="例如：完成考务临时安排的监考。">' + esc(draft.extra) + '</textarea></label>' +
      '<label class="field"><span>工作亮点</span><textarea data-bind="today.highlights" data-auto-grow rows="2"' + (locked ? ' readonly' : '') + ' placeholder="值得记下来的一两件事（可选）">' + esc(draft.highlights) + '</textarea></label>' +
      '<label class="field"><span>问题与反思</span><textarea data-bind="today.issues" data-auto-grow rows="2"' + (locked ? ' readonly' : '') + ' placeholder="遇到的问题或下一步想法（可选）">' + esc(draft.issues) + '</textarea></label>' +
      '<label class="field field-wide"><span>明日安排</span><textarea data-bind="today.tomorrow" data-auto-grow rows="2"' + (locked ? ' readonly' : '') + ' placeholder="明天准备做什么（可选）">' + esc(draft.tomorrow) + '</textarea></label></div>' +
      '<p class="hint">留空的内容不会写进报告。勾选但没写措辞的条目，会使用上面的自动带入文字。</p></details>' +
      '<div class="card-footer"><div class="action-note">' + (locked ? '这份报告已锁定，内容不可再修改。' : '先保存，或直接生成今日汇报。') + '</div>' +
      '<div class="btn-row"><button class="btn ghost" type="button" data-action="save-day"' + (locked ? ' disabled' : '') + '>保存今日内容</button>' +
      '<button class="btn primary" type="button" data-action="generate"' + (locked ? ' disabled' : '') + '>' + (day.report ? '重新生成草稿' : '生成今日草稿') + ' <span aria-hidden="true">→</span></button></div></div></article>'
  }

  function currentReportState(day, draft) {
    const report = day.report
    const text = draft.reportText || ''
    const dirtyToday = state.dirtyTabs.has('today')
    const reportEmpty = !text.trim() || Boolean(report && report.empty === true && !dirtyToday)
    const stale = Boolean(report) && (day.stale || dirtyToday)
    let blocker = ''
    if (!day.pushVerified) blocker = '请先在「推送设置」填写微信推送密钥并测试通过。'
    else if (!report) blocker = '请先生成报告草稿。'
    else if (reportEmpty) blocker = '报告内容为空，暂时不能推送。'
    else if (stale) blocker = dirtyToday ? '今天有尚未保存的修改，请先保存并生成草稿。' : '今天的内容有更新，请重新生成草稿后再推送。'
    else if (day.status === 'sent') blocker = '这份报告已经推送到手机。'
    else if (day.status === 'sending') blocker = '正在推送，请稍候。'
    else if (day.status === 'unknown') blocker = '上次推送结果未知，请先确认手机是否已收到。'
    else if (day.status === 'skipped') blocker = '今天已标记为不推；重新生成草稿可以恢复为待推送。'
    return { text, reportEmpty, stale, blocker, dirtyToday }
  }

  function renderReportCard(day, draft) {
    const report = day.report
    const info = currentReportState(day, draft)
    const statusLabel = (state.data.statusLabels && state.data.statusLabels[day.status]) || day.status
    const locked = day.locked
    const imageUrl = state.data.reportImageUrl || ''
    const sharePath = state.data.sharePath || ''
    let body = ''
    if (!report) {
      const canGenerate = !locked
      body = '<div class="report-empty"><span class="report-empty-mark" aria-hidden="true">稿</span><h3>还没有生成报告</h3>' +
        '<p>先确认左边的工作内容，再生成「夜樱笺」表格汇报图片。</p>' +
        (canGenerate ? '<button class="btn soft" type="button" data-action="generate">生成今日草稿</button>' : '') + '</div>'
    } else {
      const imageHtml = imageUrl
        ? '<figure class="report-image-figure"><img class="report-image" src="' + esc(imageUrl) + '" alt="今日工作汇报表格图片预览">' +
          '<figcaption><span>' + (report.edited ? '手动编辑版' : '夜樱笺表格图') + ' · ' + zoneClock(report.generatedAt) + ' 生成</span><span>长按图片可保存/转发</span></figcaption></figure>'
        : '<div class="notice notice-soft"><strong>当前是文字版</strong><span>点「重新生成草稿」即可得到可转发的「夜樱笺」表格图片。</span></div>'
      body = (info.stale ? '<div class="notice notice-warn"><strong>' + (info.dirtyToday ? '有未保存的修改' : '内容有更新') + '</strong><span>' + (info.dirtyToday ? '先保存，再重新生成草稿；修改后的文字也可以直接保存。' : '课表或工作内容已变，重新生成一下，图片才会同步更新。') + '</span></div>' : '') +
        imageHtml +
        '<div class="btn-row report-actions">' +
        (imageUrl ? '<button class="btn primary small" type="button" data-action="share-image">手机一键分享</button>' : '') +
        (imageUrl ? '<a class="btn soft small" href="' + esc(imageUrl) + '" download="教师工作汇报-' + esc(state.date) + '.png">保存汇报图片</a>' : '') +
        '<button class="btn ghost small" type="button" data-action="copy-report">复制表格文字</button>' +
        (locked ? '' : '<button class="btn ghost small" type="button" data-action="save-report">保存文字修改</button>') + '</div>' +
        (sharePath && imageUrl ? '<div class="share-link-row"><span>微信快捷看图页：</span><a href="' + esc(sharePath) + '" target="_blank" rel="noopener">打开免密转发页 ↗</a></div>' : '') +
        '<details class="report-text-details"><summary><span>报告文字（备用）</span><span class="summary-hint">可编辑；手动改字会退出图片版</span></summary>' +
        '<textarea class="report-editor" data-bind="today.reportText" data-auto-grow rows="8" aria-label="今日报告文字（备用）"' + (locked ? ' readonly' : '') + ' placeholder="在这里写下或修改今天的汇报…">' + esc(draft.reportText) + '</textarea>' +
        '<div class="report-meta"><span>' + (report.edited ? '手动编辑版' : '表格文字') + ' · ' + zoneClock(report.generatedAt) + ' 生成</span>' +
        '<span data-report-count>' + draft.reportText.length + ' 字</span></div></details>'
    }
    return '<article class="card report-card"><div class="section-head compact"><div><p class="eyebrow">汇报稿</p><h2>今日报告</h2></div>' +
      statusPill(statusLabel, day.status) + '</div>' + body + '</article>'
  }

  function renderPushCard(day, draft) {
    const settings = state.data.settings
    const schedule = settings.schedule
    const push = settings.push || {}
    const verified = Boolean(day.pushVerified)
    const info = currentReportState(day, draft)
    const blocker = info.blocker
    const status = day.status
    let stateBox = ''
    if (status === 'sending') {
      stateBox = '<div class="notice notice-blue"><strong>正在推送到你的微信…</strong><span>稍后会自动刷新结果。</span></div>'
    } else if (status === 'unknown') {
      stateBox = '<div class="notice notice-purple"><strong>已提交推送，但无法确认是否送达</strong><span>' + esc(day.errorMessage || '请打开微信确认是否收到推送。在确认前不会自动重推。') + '</span></div>'
    } else if (status === 'sent') {
      stateBox = '<div class="notice notice-green"><strong>已推送到手机微信</strong><span>' + (day.sentAt ? zoneDateTime(day.sentAt) + ' · ' : '') + esc(day.sentBy === 'auto' ? '自动推送' : '手动推送') + '</span></div>'
    } else if (status === 'failed') {
      stateBox = '<div class="notice notice-red"><strong>推送没有完成</strong><span>' + esc(day.errorMessage || '推送请求失败。') + '</span>' +
        (day.nextAttemptAt ? '<span class="notice-line">下一次自动重试：' + zoneClock(day.nextAttemptAt) + '</span>' : '') +
        (day.autoSuppressed ? '<span class="notice-line">自动推送已停止，可手动重新推送。</span>' : '') + '</div>'
    } else if (status === 'blocked') {
      stateBox = '<div class="notice notice-red"><strong>推送前被拦下</strong><span>' + esc(day.errorMessage || '有一项推送条件还没准备好。') + '</span></div>'
    } else if (status === 'skipped') {
      stateBox = '<div class="notice notice-grey"><strong>今天不推</strong><span>' + esc(day.skippedReason || '这一天已标记为不推。') + '</span></div>'
    } else if (schedule.enabled && schedule.weekdays.includes(dateParts(state.date).wd)) {
      stateBox = '<div class="notice notice-soft"><strong>' + esc(schedule.draftTime) + ' 自动出稿，' + esc(schedule.sendTime) + ' 推送到微信</strong><span>收到微信提醒后，点开长按图片即可一键转发进群。</span></div>'
    } else {
      stateBox = '<div class="notice notice-soft"><strong>' + (schedule.enabled ? '这一天不在自动推送日里' : '自动推送未开启') + '</strong><span>你仍可以点击下方按钮，立即推送到你的手机微信。</span></div>'
    }

    let buttonHtml = ''
    if (status === 'unknown') {
      buttonHtml = '<div class="btn-row send-buttons"><button class="btn ghost" type="button" data-action="ask-ack" data-result="not_sent">确认没收到</button>' +
        '<button class="btn primary" type="button" data-action="ask-ack" data-result="sent">确认已经收到</button></div>'
    } else if (status !== 'sending' && status !== 'sent') {
      buttonHtml = '<div class="btn-row send-buttons"><button class="btn ghost" type="button" data-action="skip-day"' + (day.locked ? ' disabled' : '') + '>今日不推</button>' +
        '<button class="btn seal" type="button" data-action="send-now"' + (blocker ? ' disabled' : '') + ' title="' + esc(blocker || '立即推送到你的微信') + '">立即推送到微信</button></div>' +
        (blocker ? '<p class="send-reason">' + esc(blocker) + '</p>' : '<p class="send-reason ready">推送到你本人微信，不会自动直发给群；收到后长按图片 1 秒转发进群。</p>')
    }

    return '<article class="card send-card"><div class="section-head compact"><div><p class="eyebrow">手机推送</p><h2>推送到微信</h2></div>' +
      '<span class="switch-state ' + (schedule.enabled ? 'on' : '') + '"><i aria-hidden="true"></i>' + (schedule.enabled ? '自动推送已开启' : '自动推送未开启') + '</span></div>' +
      '<div class="target-block"><div class="mini-label">推送通道</div>' +
      '<div class="target-name">' + esc(PROVIDER_LABEL[push.provider] || '微信推送') + '</div>' +
      '<div class="verify-line ' + (verified ? 'ok' : '') + '">' + (verified ? '✓ 已测试连通' + (push.verified && push.verified.verifiedAt ? ' · ' + zoneDateTime(push.verified.verifiedAt) : '') : '尚未测试，请到「推送设置」保存并测试推送') + '</div>' +
      (settings.targetGroup ? '<div class="hint" style="margin-top:6px;">待转发目标群：<strong>' + esc(settings.targetGroup) + '</strong></div>' : '') +
      '</div>' +
      '<div class="schedule-line"><span>' + esc(weekdayList(schedule.weekdays)) + '</span><span>' + esc(schedule.sendTime) + ' 推送</span><span>' + esc(schedule.draftTime) + ' 出稿</span></div>' +
      stateBox + buttonHtml +
      '<p class="send-foot">由云端服务自动执行，无需电脑开机、零封号风险。</p></article>'
  }

  // ---------------------------------------------------------------------------
  // Examples, Timetable, Workflow (unchanged core UX)
  // ---------------------------------------------------------------------------

  function renderExamplesTab() {
    const d = state.data
    const draft = state.draft
    const profile = draft.profile
    const examples = draft.examples
    const style = d.style
    const styleHtml = style
      ? '<div class="style-grid">' +
        '<div class="style-cell wide"><span>标题</span><strong>' + esc(style.title) + '</strong></div>' +
        '<div class="style-cell"><span>日期格式</span><strong>' + esc(style.dateStyle) + (style.includeWeekday ? ' · 含星期' : ' · 不含星期') + '</strong></div>' +
        '<div class="style-cell"><span>章节编号</span><strong>' + esc(style.headingNumbering) + '</strong></div>' +
        '<div class="style-cell"><span>列表标记</span><strong>' + esc(style.listStyle) + '</strong></div>' +
        '<div class="style-cell wide"><span>开场白</span><strong>' + esc(shorten(style.opening, 180) || '（无）') + '</strong></div>' +
        '<div class="style-cell wide"><span>结束语</span><strong>' + esc(shorten(style.closing, 180) || '（无）') + '</strong></div>' +
        '<div class="style-cell wide"><span>章节顺序</span><div class="section-chips">' + style.sections.map(function (s) { return '<span>' + esc(s.heading) + '</span>' }).join('') + '</div></div>' +
        '</div><p class="hint">这份写法卡从 ' + style.sourceCount + ' 份示例中整理，仅供查看；当前表格报告只采用标题和日期格式。</p>'
      : '<div class="empty-state small"><span class="empty-mark" aria-hidden="true">学</span><h3>还没有学到写法</h3><p>保存至少一份完整示例后，这里会整理出标题与格式线索。</p></div>'
    return pageIntro('写法与资料', '留存历史写法', '示例和自定义称呼作为资料保留；当前版报告统一使用「夜樱笺」表格图片。') +
      '<section class="card"><div class="section-head"><div><p class="eyebrow">报告标题与保留资料</p><h2>这份报告怎么称呼你</h2></div>' +
      '<span class="head-hint">当前表格报告只使用「报告标题」</span></div>' +
      '<div class="form-grid two">' +
      '<label class="field"><span>老师姓名 / 署名</span><input type="text" data-bind="profile.teacherName" value="' + esc(profile.teacherName) + '" maxlength="100" placeholder="例如：王老师"></label>' +
      '<label class="field"><span>报告标题</span><input type="text" data-bind="profile.title" value="' + esc(profile.title) + '" maxlength="100" placeholder="留空则使用示例中的标题"></label>' +
      '<label class="field"><span>开场白</span><textarea data-bind="profile.opening" data-auto-grow rows="2" placeholder="留空则使用示例中的开场白">' + esc(profile.opening) + '</textarea></label>' +
      '<label class="field"><span>结束语</span><textarea data-bind="profile.closing" data-auto-grow rows="2" placeholder="留空则使用示例中的结束语">' + esc(profile.closing) + '</textarea></label></div>' +
      '<div class="card-footer"><div class="action-note">开场白、结束语和署名会保存，但当前表格报告不使用它们。</div><button class="btn primary" type="button" data-action="save-profile">保存资料</button></div></section>' +
      '<section class="card"><div class="section-head"><div><p class="eyebrow">报告示例</p><h2>你平时怎么写汇报？</h2>' +
      '<p class="lede">贴入完整示例，保存后会自动重新整理写法。最多 5 份。</p></div>' +
      '<div class="head-actions"><span class="count-small">' + examples.length + ' / 5</span><button class="btn ghost" type="button" data-action="add-example"' + (examples.length >= 5 ? ' disabled' : '') + '>＋ 添加示例</button></div></div>' +
      (examples.length ? '<div class="example-list">' + examples.map(function (example, i) {
        return '<div class="example-item"><div class="example-head"><span class="example-index">' + pad2(i + 1) + '</span>' +
          '<input class="example-title" type="text" data-bind="examples.' + i + '.title" value="' + esc(example.title) + '" maxlength="100" placeholder="示例名称（可不填）">' +
          '<button class="text-btn danger" type="button" data-action="remove-example" data-index="' + i + '">移除</button></div>' +
          '<textarea class="example-text" data-bind="examples.' + i + '.text" data-auto-grow rows="6" placeholder="把一份完整汇报粘贴在这里。">' + esc(example.text) + '</textarea></div>'
      }).join('') + '</div>' : '<div class="empty-state small"><span class="empty-mark" aria-hidden="true">例</span><h3>还没有报告示例</h3><p>贴入历史汇报可自动提取标题和日期格式。</p><button class="btn soft" type="button" data-action="add-example">添加第一份示例</button></div>') +
      '<div class="card-footer"><div class="action-note">保存示例只改变写法，不影响已生成的历史报告。</div>' +
      '<button class="btn primary" type="button" data-action="save-examples">保存并学习示例</button></div></section>' +
      '<section class="card style-card"><div class="section-head"><div><p class="eyebrow">学到的写法</p><h2>风格卡</h2></div></div>' + styleHtml + '</section>'
  }

  function weekdayOptions(selected) {
    return [1, 2, 3, 4, 5, 6, 7].map(function (n) {
      return '<option value="' + n + '"' + (Number(selected) === n ? ' selected' : '') + '>' + WD[n] + '</option>'
    }).join('')
  }

  function renderTimetableTab() {
    const entries = state.draft.timetable
    const rows = entries.map(function (entry, index) { return { entry, index } }).sort(function (a, b) {
      return Number(a.entry.weekday) - Number(b.entry.weekday) || String(a.entry.period || '').localeCompare(String(b.entry.period || ''), 'zh-CN', { numeric: true })
    })
    let list = ''
    if (!entries.length) {
      list = '<div class="empty-state small"><span class="empty-mark" aria-hidden="true">课</span><h3>还没有课表</h3><p>把每周固定的课加进来，到那天会自动出现在今日条目里。</p>' +
        '<button class="btn soft" type="button" data-action="add-timetable">添加第一节课</button></div>'
    } else {
      list = '<div class="table-like timetable-table"><div class="table-head"><span>星期</span><span>节次</span><span>班级</span><span>科目</span><span>教学内容 / 备注</span><span></span></div>' +
        rows.map(function (row) {
          const entry = row.entry
          const i = row.index
          return '<div class="table-row">' +
            '<label class="cell"><span class="mobile-label">星期</span><select data-bind="timetable.' + i + '.weekday">' + weekdayOptions(entry.weekday) + '</select></label>' +
            '<label class="cell"><span class="mobile-label">节次</span><input type="text" data-bind="timetable.' + i + '.period" value="' + esc(entry.period) + '" maxlength="40" placeholder="第 3 节"></label>' +
            '<label class="cell"><span class="mobile-label">班级</span><input type="text" data-bind="timetable.' + i + '.className" value="' + esc(entry.className) + '" maxlength="80" placeholder="高二(1)班"></label>' +
            '<label class="cell"><span class="mobile-label">科目</span><input type="text" data-bind="timetable.' + i + '.course" value="' + esc(entry.course || '日语') + '" maxlength="80" placeholder="日语"></label>' +
            '<label class="cell"><span class="mobile-label">教学内容</span><input type="text" data-bind="timetable.' + i + '.topic" value="' + esc(entry.topic) + '" maxlength="300" placeholder="第 12 课（可选）"></label>' +
            '<button class="icon-btn tiny" type="button" data-action="remove-timetable" data-index="' + i + '" title="删除这一节课">×</button></div>'
        }).join('') + '</div>'
    }
    return pageIntro('按星期重复 · 自动带入', '课表是每天的事实底稿', '每个星期几的课会自动在当天出现。改完保存会同步到未锁定的草稿。') +
      '<section class="card"><div class="section-head"><div><p class="eyebrow">每周课表</p><h2>我的日语课</h2></div>' +
      '<button class="btn ghost" type="button" data-action="add-timetable">＋ 添加一节课</button></div>' + list +
      '<div class="card-footer"><div class="action-note">保存后才会同步到今天和以后的草稿。</div><button class="btn primary" type="button" data-action="save-timetable">保存课表</button></div></section>'
  }

  function categoryOptions(selected) {
    return ['teaching', 'student', 'research', 'other'].map(function (key) {
      return '<option value="' + key + '"' + (selected === key ? ' selected' : '') + '>' + CATEGORY[key] + '</option>'
    }).join('')
  }

  function weekdayChecks(path, days) {
    return '<div class="day-picker">' + [1, 2, 3, 4, 5, 6, 7].map(function (n) {
      const on = (days || []).map(Number).includes(n)
      return '<label class="day-check' + (on ? ' on' : '') + '"><input type="checkbox" data-multi="' + path + '" value="' + n + '"' + (on ? ' checked' : '') + '><span>' + WD[n] + '</span></label>'
    }).join('') + '</div>'
  }

  function renderWorkflowTab() {
    const flows = state.draft.workflow
    const enabledCount = flows.filter(function (f) { return f.enabled !== false }).length
    const list = flows.length ? flows.map(function (flow, i) {
      const on = flow.enabled !== false
      const autoWrite = flow.autoWrite !== false
      return '<article class="flow-card' + (on ? '' : ' is-off') + '">' +
        '<div class="flow-head"><span class="flow-index">' + pad2(i + 1) + '</span>' +
        '<label class="switch-inline"><input type="checkbox" data-bind="workflow.' + i + '.enabled"' + (on ? ' checked' : '') + '><span class="switch-ui" aria-hidden="true"></span><span class="switch-label">' + (on ? '启用' : '停用') + '</span></label>' +
        '<input class="flow-title" type="text" data-bind="workflow.' + i + '.title" value="' + esc(flow.title) + '" maxlength="120" placeholder="工作名称">' +
        '<button class="text-btn danger" type="button" data-action="remove-workflow" data-index="' + i + '">移除</button></div>' +
        '<div class="form-grid flow-fields">' +
        '<label class="field field-wide"><span>说明 <small>会写进汇报的那一句</small></span><textarea data-bind="workflow.' + i + '.detail" data-auto-grow rows="1" maxlength="1000">' + esc(flow.detail) + '</textarea></label>' +
        '<div class="field"><span>归入章节</span><select data-bind="workflow.' + i + '.category">' + categoryOptions(flow.category) + '</select></div>' +
        '<div class="field"><span>适用星期</span>' + weekdayChecks('workflow.' + i + '.days', flow.days) + '</div></div>' +
        '<div class="flow-write"><label class="checkline"><input type="checkbox" data-bind="workflow.' + i + '.autoWrite"' + (autoWrite ? ' checked' : '') + '><span>没有当天记录时，也自动写进汇报</span></label>' +
        '<label class="inline-field">口吻 <select data-bind="workflow.' + i + '.wording"' + (autoWrite ? '' : ' disabled') + '><option value="plan"' + (flow.wording !== 'done' ? ' selected' : '') + '>按常规安排</option><option value="done"' + (flow.wording === 'done' ? ' selected' : '') + '>可按完成来写</option></select></label></div></article>'
    }).join('') : '<div class="empty-state small"><span class="empty-mark" aria-hidden="true">流</span><h3>还没有固定工作流程</h3><button class="btn soft" type="button" data-action="add-workflow">添加第一条流程</button></div>'
    return pageIntro('固定工作 · 自动带入', '每天都会做的事，不再重复填写', '把稳定的日常工作记在这里。每一条都可以单独启停或修改措辞。') +
      '<section class="card"><div class="section-head"><div><p class="eyebrow">我的固定流程</p><h2>' + flows.length + ' 条流程 <small>· ' + enabledCount + ' 条启用</small></h2></div>' +
      '<button class="btn ghost" type="button" data-action="add-workflow">＋ 添加流程</button></div>' +
      (flows.length ? '<div class="flow-list">' + list + '</div>' : list) +
      '<div class="card-footer"><div class="action-note">保存后会把新流程同步到今天和以后的草稿。</div><button class="btn primary" type="button" data-action="save-workflow">保存工作流程</button></div></section>'
  }

  // ---------------------------------------------------------------------------
  // Push Settings (Server酱 / PushPlus)
  // ---------------------------------------------------------------------------

  function currentSettingsPayload() {
    const s = state.draft.settings
    const sch = s.schedule
    const p = s.push
    return {
      date: state.date,
      targetGroup: s.targetGroup.trim(),
      schedule: {
        enabled: Boolean(sch.enabled), draftTime: sch.draftTime, sendTime: sch.sendTime, cutoffTime: sch.cutoffTime,
        retryMinutes: Number(sch.retryMinutes), maxAttempts: Number(sch.maxAttempts),
        weekdays: (sch.weekdays || []).map(Number).sort(function (a, b) { return a - b }),
      },
      push: {
        provider: p.provider || 'serverchan',
        serverchanKey: (p.serverchanKey || '').trim(),
        pushplusToken: (p.pushplusToken || '').trim(),
        pushplusTopic: (p.pushplusTopic || '').trim(),
        publicUrl: (p.publicUrl || '').trim(),
      },
    }
  }

  function renderSettingsTab() {
    const d = state.data
    const draft = state.draft.settings
    const s = draft.schedule
    const p = draft.push
    const savedPush = d.settings.push || {}
    const verified = Boolean(d.day.pushVerified) && !state.dirtyTabs.has('settings')
    const dirtySettings = state.dirtyTabs.has('settings')
    const envPublicUrl = (d.runtime && d.runtime.envPublicUrl) || ''
    const verifyBox = verified
      ? '<div class="verify-box ok"><span class="verify-big">✓</span><div><strong>微信推送已测试连通</strong><span>' + esc(PROVIDER_LABEL[savedPush.provider] || savedPush.provider) + (savedPush.verified && savedPush.verified.verifiedAt ? ' · ' + zoneDateTime(savedPush.verified.verifiedAt) : '') + '</span></div></div>'
      : '<div class="verify-box"><span class="verify-big">?</span><div><strong>推送通道尚未测试</strong><span>' + (dirtySettings ? '配置有改动，点击「保存并测试推送」验证。' : '填写密钥后点击下方按钮，给你的微信发一条测试消息。') + '</span></div></div>'

    const isPushPlus = p.provider === 'pushplus'
    const providerFields = isPushPlus
      ? '<label class="field"><span>PushPlus Token <small>在 pushplus.plus 微信扫码获取</small></span><input type="password" data-bind="settings.push.pushplusToken" value="' + esc(p.pushplusToken) + '" maxlength="200" placeholder="粘贴你的 PushPlus Token" autocomplete="off"></label>' +
        '<label class="field"><span>群组编码（可选） <small>一对一推送给本人请留空</small></span><input type="text" data-bind="settings.push.pushplusTopic" value="' + esc(p.pushplusTopic) + '" maxlength="100" placeholder="留空则只推送给你自己" autocomplete="off"></label>'
      : '<label class="field"><span>Server酱 SendKey <small>支持 Turbo (SCT...) 与 Server酱³ (sctp...)</small></span><input type="password" data-bind="settings.push.serverchanKey" value="' + esc(p.serverchanKey) + '" maxlength="200" placeholder="粘贴你的 SCT... 或 sctp... SendKey" autocomplete="off"></label>'

    const enabled = Boolean(s.enabled)
    const timeline = '<div class="time-grid">' +
      '<label class="time-cell"><span>自动生成草稿</span><input type="time" data-bind="settings.schedule.draftTime" value="' + esc(s.draftTime) + '" step="60"></label>' +
      '<span class="time-arrow" aria-hidden="true">→</span>' +
      '<label class="time-cell main"><span>推送到微信</span><input type="time" data-bind="settings.schedule.sendTime" value="' + esc(s.sendTime) + '" step="60"></label>' +
      '<span class="time-arrow" aria-hidden="true">→</span>' +
      '<label class="time-cell muted"><span>最晚重试截止</span><input type="time" data-bind="settings.schedule.cutoffTime" value="' + esc(s.cutoffTime) + '" step="60"></label></div>'

    return pageIntro('微信推送 · 时间 · 公网地址', '云端准点出图，微信一秒转发', '所有时间按北京时间。到点后云端自动生成「夜樱笺」汇报图片并推送到你的微信，无需电脑开机。') +
      (dirtySettings ? '<div class="notice notice-warn standalone"><strong>推送设置还有未保存的修改</strong><span>请点击下方「保存推送设置」或「保存并测试推送」。</span></div>' : '') +
      '<div class="settings-grid"><section class="card"><div class="section-head compact"><div><p class="eyebrow">STEP 01 · 微信推送通道</p><h2>怎么推送到你手机</h2></div></div>' +
      '<div class="provider-pills">' +
      '<button class="provider-pill' + (!isPushPlus ? ' active' : '') + '" type="button" data-action="set-provider" data-provider="serverchan"><strong>Server酱</strong><span>支持 Turbo / Server酱³，微信服务号秒达</span></button>' +
      '<button class="provider-pill' + (isPushPlus ? ' active' : '') + '" type="button" data-action="set-provider" data-provider="pushplus"><strong>PushPlus</strong><span>微信公众号推送，支持富文本 HTML</span></button>' +
      '</div>' +
      providerFields +
      '<label class="field" style="margin-top:12px;"><span>公网访问地址（推荐填写） <small>用于在微信消息里直接显示「夜樱笺」图片</small></span><input type="url" data-bind="settings.push.publicUrl" value="' + esc(p.publicUrl) + '" maxlength="300" placeholder="' + esc(envPublicUrl || '例如：https://report.yourdomain.com') + '" autocomplete="off"></label>' +
      '<label class="field" style="margin-top:12px;"><span>待转发的目标微信群名（提醒用）</span><input type="text" data-bind="settings.targetGroup" value="' + esc(draft.targetGroup) + '" maxlength="200" placeholder="例如：领川2025届日语班工作汇报群" autocomplete="off"></label>' +
      verifyBox + '<button class="btn primary wide" type="button" data-action="save-test-push">保存并测试推送</button>' +
      '<p class="hint center">测试消息只发给你本人微信，不会发到任何群。</p></section>' +
      '<section class="card"><div class="section-head compact"><div><p class="eyebrow">STEP 02 · 自动推送计划</p><h2>什么时候推送</h2></div>' +
      '<label class="switch" title="开启或关闭自动推送"><input type="checkbox" data-bind="settings.schedule.enabled"' + (enabled ? ' checked' : '') + '><span class="switch-ui" aria-hidden="true"></span><span class="sr-only">自动推送</span></label></div>' +
      (enabled && !verified ? '<div class="notice notice-warn"><strong>推送通道还没测试通过</strong><span>自动推送会被发送前检查拦下。请先点击左侧「保存并测试推送」。</span></div>' : '') +
      timeline +
      '<div class="field"><span>自动推送日 <small>默认周一至周五</small></span>' + weekdayChecks('settings.schedule.weekdays', s.weekdays) + '</div>' +
      '<div class="form-grid two compact-margin"><label class="field"><span>重试间隔 <small>分钟</small></span><input type="number" data-bind="settings.schedule.retryMinutes" min="1" max="120" step="1" value="' + esc(s.retryMinutes) + '"></label>' +
      '<label class="field"><span>最多自动尝试 <small>次</small></span><input type="number" data-bind="settings.schedule.maxAttempts" min="1" max="10" step="1" value="' + esc(s.maxAttempts) + '"></label></div>' +
      '<div class="schedule-preview"><span class="' + (enabled ? 'on' : '') + '">' + (enabled ? '● 自动推送已开启' : '○ 自动推送未开启') + '</span><span>' + esc(weekdayList(s.weekdays)) + ' · ' + esc(s.draftTime) + ' 出稿 · ' + esc(s.sendTime) + ' 推送 · ' + esc(s.cutoffTime) + ' 截止</span></div></section></div>' +
      '<div class="settings-actions card"><div><strong>保存这些设置</strong><p class="hint">服务运行在云端时，即使你的电脑关机也会按计划生成汇报并推送到手机微信。</p></div>' +
      '<div class="btn-row"><button class="btn ghost" type="button" data-action="save-settings">保存推送设置</button><button class="btn primary" type="button" data-action="save-test-push">保存并测试推送</button></div></div>' +
      '<section class="card" style="margin-top:16px;"><div class="section-head compact"><div><p class="eyebrow">数据迁移与备份</p><h2>导入 / 导出 state.json</h2></div></div>' +
      '<p class="lede">首次部署到云端后，可直接点「导入数据备份」上传本机的 <code>standalone/data/state.json</code>，立即还原全部课表、固定流程和示例。</p>' +
      '<div class="btn-row"><a class="btn ghost" href="/api/backup">导出当前备份 (JSON)</a>' +
      '<label class="btn soft" style="cursor:pointer;">导入数据备份 (state.json)<input type="file" id="import-state-file" accept=".json,application/json" style="display:none;"></label></div></section>'
  }

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------

  function renderHistoryTab() {
    const d = state.data
    const recent = d.recent || []
    const runtime = d.runtime || {}
    const rows = recent.map(function (row) {
      const detail = row.status === 'sent'
        ? (row.sentAt ? '推送于 ' + zoneDateTime(row.sentAt) : '已推送')
        : row.errorMessage || row.skippedReason || (row.hasReport ? '已有草稿' : '还没有报告')
      return '<button class="history-row' + (row.date === state.date ? ' current' : '') + '" type="button" data-action="open-date" data-date="' + esc(row.date) + '">' +
        '<span class="history-date"><strong>' + dateLabel(row.date) + '</strong><small>' + WD[dateParts(row.date).wd] + '</small></span>' +
        statusPill(row.statusLabel || row.status, row.status) +
        '<span class="history-detail">' + esc(shorten(detail, 84)) + '</span><span class="history-arrow" aria-hidden="true">›</span></button>'
    }).join('')
    return pageIntro('推送记录 · 最近 21 天', '每天发生了什么，都留个底', '点任意一天可以查看当天的「夜樱笺」汇报图和出勤记录。') +
      '<div class="history-layout"><section class="card"><div class="section-head compact"><div><p class="eyebrow">最近记录</p><h2>推送记录</h2></div>' +
      '<span class="head-hint">保留最近 21 条</span></div>' +
      (rows ? '<div class="history-list">' + rows + '</div>' : '<div class="empty-state small"><span class="empty-mark" aria-hidden="true">史</span><h3>还没有历史记录</h3><p>生成或推送第一份报告后，这里会出现当天的记录。</p></div>') + '</section>' +
      '<aside class="history-side"><section class="card info-card"><p class="eyebrow">云端定时器</p><h2>自动任务的状态</h2>' +
      (runtime.dataWarning ? '<div class="notice notice-warn"><strong>数据提示</strong><span>' + esc(runtime.dataWarning) + '</span></div>' : '') +
      '<dl class="facts"><dt>最近检查</dt><dd>' + (runtime.lastTickAt ? zoneDateTime(runtime.lastTickAt) : '尚未检查') + '</dd>' +
      '<dt>检查结果</dt><dd>' + esc(runtime.lastTickOutcome ? (OUTCOME_LABEL[runtime.lastTickOutcome] || runtime.lastTickOutcome) : '还没有记录') + '</dd>' +
      (runtime.lastTickError ? '<dt>最近错误</dt><dd class="danger-text">' + esc(shorten(runtime.lastTickError, 180)) + '</dd>' : '') + '</dl>' +
      '<p class="hint">' + (d.settings.schedule.enabled ? '自动推送已开启：' + esc(weekdayList(d.settings.schedule.weekdays)) + '，' + esc(d.settings.schedule.draftTime) + ' 出稿，' + esc(d.settings.schedule.sendTime) + ' 推送。' : '自动推送当前未开启。') + '</p></section></aside></div>'
  }

  // ---------------------------------------------------------------------------
  // Helpers & Actions
  // ---------------------------------------------------------------------------

  function autoGrow(el) {
    if (!el || el.tagName !== 'TEXTAREA') return
    el.style.height = 'auto'
    try { el.style.height = Math.max(el.scrollHeight + 2, 38) + 'px' } catch { /* ignore */ }
  }

  function autoGrowAll() {
    document.querySelectorAll('textarea[data-auto-grow]').forEach(autoGrow)
  }

  function markDirty(tab) {
    state.dirtyTabs.add(tab || state.tab)
    const badge = document.querySelector('[data-dirty-badge]')
    if (badge) badge.hidden = state.dirtyTabs.size === 0
    const discard = document.querySelector('[data-action="discard-changes"]')
    if (discard) discard.disabled = state.dirtyTabs.size === 0
  }

  async function saveToday({ generate }) {
    const t = state.draft.today
    const oldText = state.data.day.report ? (state.data.day.report.text || '') : null
    const payload = {
      date: state.date,
      items: t.items.map(function (item) { return { id: item.id, done: Boolean(item.done), actual: String(item.actual || '') } }),
      extra: t.extra, highlights: t.highlights, issues: t.issues, tomorrow: t.tomorrow,
      attendance: t.attendance,
    }
    let resp = await act('saveDay', payload)
    if (oldText !== null && t.reportText !== oldText) {
      resp = await act('saveReport', { date: state.date, text: t.reportText })
    }
    if (generate) {
      resp = await act('generateReport', { date: state.date })
    }
    useSnapshot(resp, { refresh: ['today'] })
    showToast(generate ? '今日草稿与图片已生成。' : '今日内容已保存。', 'success')
  }

  async function saveReportText() {
    const resp = await act('saveReport', { date: state.date, text: state.draft.today.reportText })
    useSnapshot(resp, { refresh: ['today'] })
    showToast('稿件修改已保存。', 'success')
  }

  async function copyCurrentReport() {
    const text = state.draft.today.reportText || ''
    if (!text.trim()) { showToast('还没有可复制的报告内容。', 'info'); return }
    let ok = false
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        ok = true
      }
    } catch { ok = false }
    if (!ok) {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      try { ok = document.execCommand('copy') } catch { ok = false }
      area.remove()
    }
    showToast(ok ? '报告全文已复制。' : '复制失败，请手动选中复制。', ok ? 'success' : 'error')
  }

  async function shareCurrentImage() {
    const imageUrl = state.data && state.data.reportImageUrl
    if (!imageUrl) { showToast('请先生成表格图片。', 'info'); return }
    try {
      const resp = await fetch(imageUrl, { credentials: 'same-origin' })
      const blob = await resp.blob()
      const file = new File([blob], '教师工作汇报-' + state.date + '.png', { type: 'image/png' })
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: '教师工作汇报 · ' + state.date })
        return
      }
      showToast('当前浏览器不支持系统分享，请长按图片转发或点「保存汇报图片」。', 'info', 5000)
    } catch (err) {
      if (err && err.name === 'AbortError') return
      showToast('请长按上方图片转发，或点击「保存汇报图片」。', 'info', 5000)
    }
  }

  async function loadDate(date, options) {
    const opts = options || {}
    await doBusy(opts.label || '正在打开 ' + dateLabel(date) + '…', async function () {
      const resp = await getSnapshot(date)
      useSnapshot(resp, { replaceAll: true })
      if (opts.tab) state.tab = opts.tab
      state.error = null
    })
  }

  function dirtyGuard() {
    if (state.dirtyTabs.size) {
      showToast('当前有未保存的修改。请先保存，或点右上角「放弃修改」。', 'info', 5000)
      return true
    }
    return false
  }

  function goToDate(date, options) {
    if (dirtyGuard()) return
    if (date === state.date && state.data) {
      if (options && options.tab) { state.tab = options.tab; render() }
      return
    }
    loadDate(date, Object.assign({ tab: 'today' }, options || {}))
  }

  function openTab(tab) {
    if (!TABS.some(function (entry) { return entry[0] === tab })) return
    state.tab = tab
    render()
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  async function saveSettingsOnly() {
    const resp = await act('saveSettings', currentSettingsPayload())
    useSnapshot(resp, { refresh: ['settings'] })
    showToast('推送设置已保存。', 'success')
  }

  async function saveAndTestPush() {
    await doBusy('正在保存并发送测试推送…', async function () {
      const saved = await act('saveSettings', currentSettingsPayload())
      useSnapshot(saved, { refresh: ['settings'] })
      const tested = await act('testPush', { date: state.date })
      useSnapshot(tested, { refresh: ['settings', 'today'] })
      showToast('测试推送已发出！请查看手机微信。', 'success', 6000)
    })
  }

  async function sendNow() {
    const resp = await act('sendNow', { date: state.date })
    useSnapshot(resp, { refresh: ['today'] })
    const day = state.data.day
    if (day.status === 'sent') showToast('已推送到你的手机微信！点开长按图片即可转发进群。', 'success', 6000)
    else if (day.status === 'unknown') showToast('推送请求超时，请查看手机微信确认是否收到。', 'error', 9000)
    else showToast(day.errorMessage || day.skippedReason || '推送未完成。', 'error', 7000)
  }

  function askSend() {
    const day = state.data.day
    const draft = state.draft.today
    if (dirtyGuard()) return
    const info = currentReportState(day, draft)
    if (info.blocker) { showToast(info.blocker, 'info', 5000); return }
    const imageUrl = state.data.reportImageUrl || ''
    openConfirm({
      title: '立即推送到你的手机微信？',
      html: '<p>系统将通过 <strong>' + esc(PROVIDER_LABEL[state.data.settings.push.provider] || '微信推送') + '</strong> 发送到你本人微信，收到后可一键转发到群。</p>' +
        (state.data.settings.targetGroup ? '<div class="modal-target">待转发群：' + esc(state.data.settings.targetGroup) + '</div>' : '') +
        (imageUrl ? '<img class="modal-report-image" src="' + esc(imageUrl) + '" alt="今日工作汇报图片">' : ''),
      confirmLabel: '立即推送', cancelLabel: '再检查一下', tone: 'seal',
      onConfirm: function () { return doBusy('正在推送到微信…', sendNow) },
    })
  }

  function askSkip() {
    openConfirm({
      title: '今天不推送这份报告？',
      html: '<p>标记为不推后，今天不会自动推送到手机。之后如需恢复，点「重新生成草稿」即可。</p>',
      confirmLabel: '今天不推', cancelLabel: '保留', tone: 'primary',
      onConfirm: function () {
        return doBusy('正在标记今天不推…', async function () {
          const resp = await act('skipDay', { date: state.date })
          useSnapshot(resp, { refresh: ['today'] })
          showToast('今天已标记为不推。', 'success')
        })
      },
    })
  }

  function askAck(result) {
    const sent = result === 'sent'
    openConfirm({
      title: sent ? '确认微信已经收到推送？' : '确认微信没有收到推送？',
      html: sent
        ? '<p>确认后将标记今日已推送，不再重试。</p>'
        : '<p>确认后今日自动推送会停止，你可以手动再推一次。</p>',
      confirmLabel: sent ? '确认已收到' : '确认没收到', cancelLabel: '再看看', tone: sent ? 'primary' : 'seal',
      onConfirm: function () {
        return doBusy('正在记录确认结果…', async function () {
          const resp = await act('acknowledgeUnknown', { date: state.date, result })
          useSnapshot(resp, { refresh: ['today'] })
          showToast(sent ? '已记为已推送。' : '已记为未收到，可手动重新推送。', 'success')
        })
      },
    })
  }

  function requestRefresh() {
    if (state.dirtyTabs.size) {
      openConfirm({
        title: '放弃未保存的修改？', html: '<p>刷新会重新读取已保存的数据，未保存的修改将丢失。</p>',
        confirmLabel: '放弃修改并刷新', cancelLabel: '继续编辑', tone: 'primary',
        onConfirm: function () { return doBusy('正在刷新…', async function () { useSnapshot(await getSnapshot(state.date), { replaceAll: true }) }) },
      })
    } else {
      doBusy('正在刷新…', async function () { useSnapshot(await getSnapshot(state.date), { replaceAll: true }) })
    }
  }

  function snapshotSignature(data) {
    if (!data) return ''
    const runtime = data.runtime || {}
    return JSON.stringify([
      data.date, data.today, data.day, data.profile, data.timetable, data.workflow,
      data.examples, data.style, data.settings, data.recent,
      runtime.lastTickError, runtime.lastTickOutcome, runtime.lastPushCheck, runtime.dataWarning,
    ])
  }

  let polling = false
  async function pollState() {
    if (polling || document.hidden || state.loading || state.busy || state.modal || state.authRequired || state.dirtyTabs.size) return
    if (!state.data || !state.draft) return
    polling = true
    try {
      const resp = await getSnapshot(state.date)
      if (!resp || !resp.data || snapshotSignature(resp.data) === state.snapshotSignature) return
      useSnapshot(resp, { replaceAll: true })
      render()
    } catch { /* ignore */ } finally {
      polling = false
    }
  }

  async function loadInitial() {
    state.loading = true
    state.error = null
    render()
    try {
      const params = new URLSearchParams(window.location.search)
      const initialDate = params.get('date') || undefined
      const resp = await getSnapshot(initialDate)
      useSnapshot(resp, { replaceAll: true })
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') return
      state.error = err && err.message ? err.message : '无法加载数据'
    }
    state.loading = false
    render()
  }

  function readControl(el) {
    if (el.matches('[data-multi]')) {
      const path = el.dataset.multi
      const all = Array.from(document.querySelectorAll('input[data-multi]')).filter(function (node) { return node.dataset.multi === path })
      const values = all.filter(function (node) { return node.checked }).map(function (node) { return Number(node.value) })
      setPath(state.draft, path, values)
      markDirty(state.tab)
      return
    }
    const path = el.dataset.bind
    if (!path) return
    let value
    if (el.type === 'checkbox') value = el.checked
    else if (el.type === 'number') {
      if (el.value.trim() === '') return
      value = Number(el.value)
      if (!Number.isFinite(value)) return
    } else value = el.value
    setPath(state.draft, path, value)
    markDirty(state.tab)
    if (el.matches('input[type="checkbox"]')) {
      const item = el.closest('.work-item')
      if (item) item.classList.toggle('is-done', el.checked)
    }
    if (el.tagName === 'TEXTAREA') autoGrow(el)
    if (el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'time') render()
  }

  function onFieldInput(event) {
    const el = event.target
    if (!(el instanceof HTMLElement)) return
    if (!el.matches('[data-bind], [data-multi]')) return
    if (el.matches('input[type="checkbox"], input[type="time"], select')) return
    readControl(el)
    if (el.dataset.bind === 'today.reportText') {
      const c = document.querySelector('[data-report-count]')
      if (c) c.textContent = el.value.length + ' 字'
    }
  }

  function onFieldChange(event) {
    const el = event.target
    if (!(el instanceof HTMLElement)) return
    if (el.id === 'import-state-file' && el instanceof HTMLInputElement && el.files && el.files[0]) {
      const file = el.files[0]
      el.value = ''
      const reader = new FileReader()
      reader.onload = function () {
        let parsed
        try {
          parsed = JSON.parse(String(reader.result || ''))
        } catch {
          showToast('所选文件不是有效的 JSON。', 'error', 5000)
          return
        }
        openConfirm({
          title: '确认导入数据备份？',
          html: '<p>即将导入 <strong>' + esc(file.name) + '</strong>，会覆盖云端当前的课表、流程和示例（已填的推送密钥会自动保留）。</p>',
          confirmLabel: '确认导入', cancelLabel: '取消', tone: 'primary',
          onConfirm: function () {
            return doBusy('正在导入数据备份…', async function () {
              const resp = await act('importState', { date: state.date, state: parsed })
              useSnapshot(resp, { replaceAll: true })
              showToast('数据备份已导入！课表与流程已同步。', 'success', 6000)
            })
          },
        })
      }
      reader.readAsText(file, 'utf8')
      return
    }
    if (!el.matches('[data-bind], [data-multi]')) return
    if (!el.matches('input[type="checkbox"], input[type="time"], input[type="number"], select')) return
    readControl(el)
  }

  async function onDocumentClick(event) {
    const el = event.target && event.target.closest ? event.target.closest('[data-action]') : null
    if (!el || el.disabled) return
    const action = el.dataset.action
    try {
      switch (action) {
        case 'tab': openTab(el.dataset.tab); break
        case 'retry-load': loadInitial(); break
        case 'refresh': case 'discard-changes': requestRefresh(); break
        case 'logout':
          await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
          state.data = null
          state.draft = null
          state.authRequired = true
          render()
          break
        case 'dismiss-toast': if (state.toastTimer) clearTimeout(state.toastTimer); state.toast = null; renderToast(); break
        case 'modal-cancel': closeModal(); break
        case 'modal-confirm': {
          const cb = state.modal && state.modal.onConfirm
          state.modal = null
          render()
          if (cb) await cb()
          break
        }
        case 'prev-day': goToDate(addDays(state.date, -1)); break
        case 'next-day': goToDate(addDays(state.date, 1)); break
        case 'go-today': goToDate(state.data.today); break
        case 'open-date': goToDate(el.dataset.date, { tab: 'today' }); break
        case 'save-day': doBusy('正在保存今日内容…', function () { return saveToday({ generate: false }) }); break
        case 'generate': doBusy('正在生成今日汇报图…', function () { return saveToday({ generate: true }) }); break
        case 'save-report': doBusy('正在保存稿件修改…', saveReportText); break
        case 'copy-report': copyCurrentReport(); break
        case 'share-image': shareCurrentImage(); break
        case 'send-now': askSend(); break
        case 'skip-day': askSkip(); break
        case 'ask-ack': askAck(el.dataset.result); break
        case 'set-provider':
          state.draft.settings.push.provider = el.dataset.provider
          markDirty('settings')
          render()
          break
        case 'save-profile':
          doBusy('正在保存老师资料…', async function () {
            const resp = await act('saveProfile', Object.assign({ date: state.date }, state.draft.profile))
            useSnapshot(resp, { refresh: ['profile'] })
            showToast('老师资料已保存。', 'success')
          })
          break
        case 'save-examples':
          doBusy('正在保存并学习示例…', async function () {
            const examples = state.draft.examples.filter(function (ex) { return String(ex.text || '').trim() })
            const resp = await act('saveExamples', { date: state.date, examples: examples.map(function (ex) { return { id: ex.id, title: ex.title, text: ex.text } }) })
            useSnapshot(resp, { refresh: ['examples'] })
            showToast('示例已保存，写法已重新整理。', 'success')
          })
          break
        case 'save-timetable':
          doBusy('正在保存课表…', async function () {
            const resp = await act('saveTimetable', {
              date: state.date,
              entries: state.draft.timetable.map(function (e) {
                return { id: e.id, weekday: Number(e.weekday), className: e.className, course: e.course, period: e.period, topic: e.topic }
              }),
            })
            const refresh = ['timetable']
            if (!state.dirtyTabs.has('today')) refresh.push('today')
            useSnapshot(resp, { refresh })
            showToast('课表已保存。', 'success')
          })
          break
        case 'save-workflow':
          doBusy('正在保存工作流程…', async function () {
            const resp = await act('saveWorkflow', {
              date: state.date,
              entries: state.draft.workflow.map(function (f) {
                return { id: f.id, title: f.title, detail: f.detail, days: (f.days || []).map(Number), category: f.category, enabled: Boolean(f.enabled), autoWrite: Boolean(f.autoWrite), wording: f.wording }
              }),
            })
            const refresh = ['workflow']
            if (!state.dirtyTabs.has('today')) refresh.push('today')
            useSnapshot(resp, { refresh })
            showToast('工作流程已保存。', 'success')
          })
          break
        case 'save-settings': doBusy('正在保存推送设置…', saveSettingsOnly); break
        case 'save-test-push': saveAndTestPush(); break
        case 'add-example':
          if (state.draft.examples.length >= 5) { showToast('最多保存 5 份示例。', 'info'); break }
          state.draft.examples.push({ id: id('ex'), title: '', text: '' })
          markDirty('examples'); render()
          break
        case 'remove-example':
          state.draft.examples.splice(Number(el.dataset.index), 1)
          markDirty('examples'); render()
          break
        case 'add-timetable':
          state.draft.timetable.push({ id: id('tt'), weekday: dateParts(state.date).wd, className: '', course: '日语', period: '', topic: '' })
          markDirty('timetable'); render()
          break
        case 'remove-timetable':
          state.draft.timetable.splice(Number(el.dataset.index), 1)
          markDirty('timetable'); render()
          break
        case 'add-workflow': {
          const days = (state.draft.settings.schedule.weekdays || []).length ? state.draft.settings.schedule.weekdays.slice() : [1, 2, 3, 4, 5]
          state.draft.workflow.push({ id: id('wf'), title: '', detail: '', days, category: 'other', enabled: true, autoWrite: true, wording: 'plan' })
          markDirty('workflow'); render()
          break
        }
        case 'remove-workflow':
          state.draft.workflow.splice(Number(el.dataset.index), 1)
          markDirty('workflow'); render()
          break
        default: break
      }
    } catch (err) {
      console.error(err)
      showToast(err && err.message ? err.message : '操作出错，请重试。', 'error', 6000)
      if (state.busy) { state.busy = null; render() }
    }
  }

  function syncTheme() {
    let dark = false
    try { dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches } catch { dark = false }
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }

  function init() {
    syncTheme()
    document.addEventListener('click', onDocumentClick)
    app.addEventListener('input', onFieldInput)
    app.addEventListener('change', onFieldChange)
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.modal && !state.busy) closeModal()
    })
    setInterval(function () { void pollState() }, 15000)
    window.addEventListener('focus', function () { void pollState() })
    document.addEventListener('visibilitychange', function () { if (!document.hidden) void pollState() })
    loadInitial()
  }

  init()
})()
