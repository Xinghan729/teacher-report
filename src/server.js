import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHandler, createRuntime } from './host.js'

function loadDotEnv(filePath) {
  let content = ''
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    return
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val = line.slice(idx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) process.env[key] = val
  }
}

loadDotEnv(path.resolve(process.cwd(), '.env'))

const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number(process.env.PORT || 3080)

const runtime = createRuntime()
const log = (message) => console.error(`[teacher-report] ${message}`)
const server = http.createServer(createHandler(runtime, log))

const kick = setTimeout(() => void runtime.tickOnce(), 1500)
const timer = setInterval(() => void runtime.tickOnce(), 20_000)
kick.unref?.()
timer.unref?.()

server.listen(PORT, HOST, () => {
  console.log(`[teacher-report] 独立服务已启动：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`[teacher-report] 数据目录：${runtime.dataDir}`)
  console.log(`[teacher-report] 密码保护：${runtime.auth.enabled ? '已开启' : '未开启（公网部署请设置 AUTH_PASSWORD）'}`)
})

function shutdown(signal) {
  console.log(`[teacher-report] 收到 ${signal}，正在安全退出…`)
  clearTimeout(kick)
  clearInterval(timer)
  runtime.dispose()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5000).unref?.()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
