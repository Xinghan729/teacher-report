# 教师汇报 · 独立云端版（无需电脑 / 无需 Agent）

从 `dsh-teacher-report` 移植的完全独立版本：**不依赖 DSH、不依赖 AI Agent、不依赖 Windows 电脑开机**。
每天按课表和固定流程在云端自动生成「夜樱笺」表格汇报图片，并通过 **Server酱 / PushPlus** 推送到你的个人微信——点开长按图片即可 1 秒转发到微信群，零封号风险。

## 核心特性

- **完全独立运行**：纯 Node.js（20+）+ Docker，可部署在任意 Linux 云服务器、家庭 NAS、或免费 PaaS（Zeabur / Render / Railway / Fly.io）。
- **跨平台「夜樱笺」图片渲染**：使用 SVG + `@resvg/resvg-js` 完整复刻「夜樱笺」表格 PNG（1200px 宽），摆脱 Windows PowerShell 依赖。
- **微信推送 + 一键转发**：
  - 支持 **Server酱**（Turbo `SCT...` 与 Server酱³ `sctp...`）和 **PushPlus**。
  - 配置公网地址（`PUBLIC_URL`）后，微信推送消息中直接内嵌「夜樱笺」高清图片，并附带免密手机快捷页，长按即可转发到目标群（如 `领川2025届日语班工作汇报群`）。
- **手机端友好 & 安全保护**：
  - 支持 `AUTH_PASSWORD` 密码登录，保护课表与后台设置。
  - 微信推送附带的 `/share/YYYY-MM-DD?sig=...` 链接采用 HMAC 签名，手机微信内免密直达看图与转发。
- **无缝迁移原 DSH 数据**：一行命令导入原有的课表、固定流程、历史示例和目标群名称。

---

## 一、快速开始（本地验证）

```bash
cd standalone
npm install
cp .env.example .env
# 可选：导入原 DSH 插件里已录入的课表、流程和示例
npm run migrate
# 启动服务
npm start
```

打开浏览器访问 `http://localhost:3080` 即可使用。

---

## 二、Docker 一键部署（推荐用于 Linux 云服务器）

1. 将整个 `standalone/` 目录上传到你的 Linux 服务器（或直接从仓库拉取）。
2. 如果你已在本地运行过 `npm run migrate`，把生成的 `standalone/data/state.json` 一并传到服务器的 `standalone/data/state.json`。
3. 配置环境变量并启动：

```bash
cd standalone
cp .env.example .env
# 编辑 .env，设置 AUTH_PASSWORD（登录密码）和 PUBLIC_URL（你的域名/公网地址）
docker compose up -d --build
```

4. 建议用 Nginx / Caddy / 宝塔 / Cloudflare Tunnel 给 `3080` 端口配好 HTTPS 域名，并把该域名填到 `PUBLIC_URL`（如 `https://report.example.com`）。

> 也可以直接部署到 **Zeabur / Render / Railway**：选择 `standalone` 目录，使用内置的 `Dockerfile` 构建，挂载 `/app/data` 持久化目录，并配置 `AUTH_PASSWORD` 与 `PUBLIC_URL` 环境变量即可。

---

## 三、配置微信推送（Server酱 / PushPlus）

1. **Server酱**：打开 [sct.ftqq.com](https://sct.ftqq.com) 微信扫码登录，复制你的 `SendKey`（`SCT...` 或 `sctp...`）。
2. **PushPlus**：打开 [pushplus.plus](https://www.pushplus.plus) 微信扫码登录，复制你的 `Token`。
3. 打开教师汇报网页 → 进入 **「推送设置」**：
   - 选择 **Server酱** 或 **PushPlus**，粘贴密钥；
   - 填入你的公网访问地址（`PUBLIC_URL`，可选，填了就能在微信里直接看图）；
   - 点击 **「保存并测试推送」**，确认手机微信收到测试消息；
   - 打开 **「自动推送」** 开关并保存（默认工作日 19:30 出稿、20:00 推送、20:15 截止）。

---

## 四、运行测试

```bash
npm test
```
