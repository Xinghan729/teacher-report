import fs from 'node:fs'
import path from 'node:path'
import { defaultState, normalizeState } from './state.js'

/**
 * JSON 状态存储：临时文件 + 原子替换；写入成功前保留上一份 .bak。
 * 读取到损坏文件时不会静默丢弃，而是另存一份 .corrupt-* 供恢复。
 */
export class JsonStore {
  constructor(filePath, options = {}) {
    this.filePath = filePath
    this.backupPath = `${filePath}.bak`
    this.warning = null
    this.lastGoodText = null
    this.now = options.now || (() => new Date())
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    this.state = this.load()
  }

  load() {
    const now = this.now()
    let raw = null
    try {
      raw = fs.readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') this.warning = `读取数据文件失败：${error.message}`
    }
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw)
        this.lastGoodText = raw
        return normalizeState(parsed, now)
      } catch (error) {
        this.warning = `数据文件无法解析：${error.message}`
        try {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
        } catch {
          // 保留损坏副本是尽力而为，不影响后续恢复。
        }
      }
    }

    try {
      const backup = fs.readFileSync(this.backupPath, 'utf8')
      const parsed = JSON.parse(backup)
      this.lastGoodText = backup
      if (!this.warning) this.warning = '主数据文件缺失，已从备份恢复。'
      else this.warning += ' 已从备份恢复。'
      return normalizeState(parsed, now)
    } catch {
      return defaultState(now)
    }
  }

  save(state) {
    const now = this.now()
    state.updatedAt = now.toISOString()
    const serialized = JSON.stringify(state, null, 2)
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      fs.writeFileSync(tempPath, serialized, 'utf8')
      if (this.lastGoodText !== null) {
        try {
          fs.writeFileSync(this.backupPath, this.lastGoodText, 'utf8')
        } catch {
          // 备份失败不应该阻止保存当前状态。
        }
      }
      fs.renameSync(tempPath, this.filePath)
      this.lastGoodText = serialized
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true })
      } catch {
        // 清理临时文件为尽力而为。
      }
    }
  }
}

export function resolveDataDirectory(environment = process.env) {
  if (environment.TEACHER_REPORT_DATA_DIR) return path.resolve(environment.TEACHER_REPORT_DATA_DIR)
  return path.resolve(process.cwd(), 'data')
}

export function stateFilePath(dataDir) {
  return path.join(dataDir, 'state.json')
}
