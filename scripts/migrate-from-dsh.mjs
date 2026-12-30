import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeState } from '../src/state.js'
import { JsonStore, resolveDataDirectory, stateFilePath } from '../src/store.js'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from' && argv[i + 1]) args.from = argv[++i]
    else if (argv[i] === '--to' && argv[i + 1]) args.to = argv[++i]
    else if (argv[i] === '--force') args.force = true
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const defaultSource = path.join(os.homedir(), '.dsh', 'plugin-data', 'dsh-teacher-report', 'state.json')
const sourcePath = path.resolve(args.from || defaultSource)
const targetDir = args.to ? path.resolve(args.to) : resolveDataDirectory()
const targetPath = stateFilePath(targetDir)

if (!fs.existsSync(sourcePath)) {
  console.error(`[migrate] 未找到原 DSH 数据文件：${sourcePath}`)
  console.error('请用 --from 指定原 state.json 路径，例如：node scripts/migrate-from-dsh.mjs --from "C:\\path\\to\\state.json"')
  process.exit(1)
}

if (fs.existsSync(targetPath) && !args.force) {
  console.error(`[migrate] 目标文件已存在：${targetPath}`)
  console.error('为避免覆盖已有数据，请确认后追加 --force 参数重新运行。')
  process.exit(1)
}

const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))
const migrated = normalizeState(raw)
// 迁移时默认关闭自动推送，等你在新界面配置并测试 Server酱 / PushPlus 后再开启
migrated.settings.schedule.enabled = false

const store = new JsonStore(targetPath)
store.save(migrated)

console.log('[migrate] 迁移完成！')
console.log(`  来源：${sourcePath}`)
console.log(`  目标：${targetPath}`)
console.log(`  已保留：课表 ${migrated.timetable.length} 条、固定流程 ${migrated.workflow.length} 条、示例 ${migrated.examples.length} 份、目标群「${migrated.settings.targetGroup || '未设置'}」`)
console.log('  提示：自动推送开关已默认置为关闭，请启动服务后在「推送设置」配置并测试微信推送。')
