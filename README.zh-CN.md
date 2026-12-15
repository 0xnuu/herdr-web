# Herdr Web

**面向 [Herdr](https://github.com/herdr-dev/herdr) 的纯浏览器、零安装 AI 编程助手远程工作台：随时用手机或电脑网页管理 Codex、Claude Code、Grok、Kimi Code、OpenCode、Cursor 会话，支持持久化任务队列、实时终端与远程文件管理。**

[English](./README.md) | 简体中文

[![CI](https://github.com/0xnuu/herdr-web/actions/workflows/ci.yml/badge.svg)](https://github.com/0xnuu/herdr-web/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)

---

## 界面预览

### 电脑端工作台（会话目录栏 + Codex 实时对话 + 用量与队列状态）
![Herdr Web 电脑端工作台](./docs/screenshots/desktop-workspace.png)

### 手机浏览器端（AI 助手远程控制 & 远程文件管理）
<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-agent.png" alt="手机端 Codex 控制台" width="320" /><br />
      <sub><b>手机端 Agent 工作台</b> — Codex 实时输出、上下文/额度与输入区</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/mobile-files.png" alt="手机端远程文件管理" width="320" /><br />
      <sub><b>远程文件管理</b> — 根目录隔离浏览、上传、编辑与预览</sub>
    </td>
  </tr>
</table>

---

## 为什么做 Herdr Web？

AI 编程助手大多运行在本地终端里，离开电脑后想查看进度、审批确认、排队下发后续任务或查看改动文件非常麻烦；在手机上，传统组网方案又常与代理 VPN 冲突。

**Herdr Web** 将本地 [Herdr](https://github.com/herdr-dev/herdr) 命名会话封装为一个轻量、经过鉴权的 HTTPS 网页工作台：

- **纯网页零安装**：手机浏览器或添加到主屏幕即可使用，走标准 HTTPS，与手机 VPN 天然共存。
- **多 AI 编程助手统一管理**：原生适配 **Codex CLI**、**Claude Code**、**Grok**、**Kimi Code**、**OpenCode**、**Cursor**，提供会话目录、工作区卡片、实时对话流、上下文状态和原生撤回/交互选项。
- **服务端持久化任务队列**：基于 SQLite 按窗格排队多条后续指令，关掉网页或手机锁屏后仍在主机端按序执行，仅在精确确认上一轮完成后自动推进。
- **实时原始终端（`/terminal-v2`）**：内置鉴权 `xterm.js` WebSocket 终端桥接，遇到交互菜单或需要直接敲命令时一键切入。
- **内置文件管理**：严格限定在 `FILE_ROOT` 范围内浏览、编辑、上传以及预览 Markdown 和图片。
- **安全优先**：全站强制登录 Cookie 鉴权、写操作与 WebSocket 严格同源校验、连接期间持续复核登录态，并通过 DOMPurify 防护 XSS。

---

## 快速开始

### 1. 克隆并安装依赖

```bash
git clone https://github.com/0xnuu/herdr-web.git
cd herdr-web
./scripts/setup.sh
```

### 2. 配置 `.env`

编辑根目录生成的 `.env`，至少修改登录密码与工作目录：

```env
PORTAL_PASSWORD=请替换为高强度随机密码
FILE_ROOT=~/workspace
HERDR_SESSION=remote-code
```

### 3. 启动 Herdr 与后端服务

```bash
# 终端 1：启动独立的 Herdr 命名会话
herdr --session remote-code server

# 终端 2：启动 Herdr Web 后端服务
./scripts/start-dev.sh
```

### 4. 配置 Nginx 反向代理

参考 `terminal-web/nginx.conf` 将静态产物目录指向构建后的 `terminal-web/dist/`，启动 Nginx 后访问：

- 本机 / 局域网：`http://127.0.0.1:3000/mini`
- 外网访问：可搭配自有 HTTPS 反代或 Cloudflare Tunnel（`cloudflared tunnel --url http://127.0.0.1:3000`）。

---

## 运行测试与构建

```bash
file-server/.venv/bin/python -m py_compile $(find file-server -path 'file-server/.venv' -prune -o -type f -name '*.py' -print)
for test_file in scripts/test_*.py; do file-server/.venv/bin/python "$test_file"; done
file-server/.venv/bin/python -m unittest discover -s file-server/tests -p 'test_*.py'
npm --prefix terminal-web test
npm --prefix terminal-web run audit
npm --prefix terminal-web run build
```

## 开源协议

本项目基于 [Apache License 2.0](./LICENSE) 开源，第三方组件声明见 [NOTICE](./NOTICE)。贡献指南见 [CONTRIBUTING.md](./CONTRIBUTING.md)，安全披露见 [SECURITY.md](./SECURITY.md)。
