<div align="center">

<img src="docs/assets/agy-go-banner.svg" alt="AGY Go" width="760">

# AGY Go

**Antigravity CLI 移动端 / 手机操控客户端（移植自 [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)）**

[English README](README.en.md) · [资产与开源声明 (ASSETS.md)](ASSETS.md) · [AGPL-3.0 许可证](LICENSE)

</div>

---

> **版权、开源协议与致谢声明**
>
> - 本项目基于 **[ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)** 适配改造而来，完整遵循并保留 **`AGPL-3.0`** 开源许可证（见 [LICENSE](LICENSE)）。
> - 原上游仓库中未纳入 AGPL-3.0 授权的品牌与吉祥物素材已全部清除，并替换为本项目原创的 **AGY Go** 图标与 **Orbit Bot（星轨机器人）** 素材（详见 [ASSETS.md](ASSETS.md)）。

## 核心特性

AGY Go 通过零外部依赖的纯 Node.js 协议网关 **`packages/agy-dsh-bridge`** 将官方 **Antigravity CLI (`agy acp --stdio`)** 接入原版 Flutter 移动端与手机操控体系，支持两种工作模式：

1. **模式 A：Android 连接电脑端 Antigravity 桥接（即开即用，无需电脑重编译 APK）**
   - 在 Windows / macOS / Linux 电脑上启动 `agy-bridge`，监听局域网 / Tailscale 或本机回环（配合 App 内置 SSH 隧道）。
   - App 保留全部原生对话流（思考过程、工具调用详情、实时审批卡片 `session/request_permission`、工作区与文件浏览、模型与思考深度切换）。
2. **模式 B：Android 手机端独立离线运行 + MCP 手机操控**
   - 通过 `runtime/build-agy-runtime.sh` 构建 Ubuntu 24.04 (`arm64-v8a`) + PRoot + Node.js + 官方 Antigravity CLI (`cli_linux_arm64.tar.gz`) + `/usr/local/bin/dsh` 兼容垫片。
   - `PhoneGuest.kt` 自动将手机无障碍 / Shizuku / ADB 操控 MCP 服务注入 `/root/.gemini/config/mcp_config.json`，`GuestSetup.kt` 同步写入 `/root/.gemini/GEMINI.md`，让 `agy` 直接调用 `mcp__phone__*` 工具操作手机屏幕。

## 快速开始（模式 A：电脑运行 `agy-bridge`，手机即连）

前置要求：电脑已安装 **Node.js >= 20** 与 **Antigravity CLI (`agy`)** 并完成登录（例如终端中运行 `agy` 登录 Google 账号）。

### Windows (PowerShell)

```powershell
# 1) 配合手机 SSH 隧道连接（默认仅监听 127.0.0.1:3080）
.\start-agy-bridge.ps1

# 2) 或直接通过局域网 / Tailscale IP 连接
.\start-agy-bridge.ps1 -BindHost 0.0.0.0 -Port 3080
```

### Linux / macOS

```bash
bash start-agy-bridge.sh --host 0.0.0.0 --port 3080
```

启动后终端会打印如下格式的接入地址：

```text
dsh web: http://127.0.0.1:3080/?token=<随机访问令牌>
```

在手机 App 中输入地址（或通过 SSH 端口转发到 `127.0.0.1:3080` 并填入 `?token=`），即可直接与电脑上的 Antigravity 对话、切换模型（Gemini / Claude / GPT-OSS）和审批工具执行。

## 模式 B：在 Android 手机本地构建与运行 APK

### 使用 GitHub Actions 云端一键构建（推荐）

仓库已包含工作流 [.github/workflows/build-agy-apk.yml](.github/workflows/build-agy-apk.yml)，推送到 `main` 或手动触发 `workflow_dispatch` 即可：

1. 自动运行 `packages/agy-dsh-bridge` 协议单元测试；
2. 生成原创 AGY Go 品牌图形、启动图标与 `Orbit Bot` 桌宠资源；
3. 运行 `runtime/build-agy-runtime.sh --abi arm64-v8a` 拉取官方 Antigravity Linux ARM64 CLI 并打包 schema-v2 PRoot 运行时；
4. 构建并上传成品 **`AGY-Go-arm64-v8a-release.apk`**。

### 本地 Linux 构建流程

```bash
# 1. 测试协议网关
node --test packages/agy-dsh-bridge/test/*.test.mjs

# 2. 生成原创资源并检查多语言文件
python3 tooling/generate_agy_assets.py
python3 app/tool/make_brand_mark.py
python3 app/tool/l10n_merge.py --check

# 3. 组装 Android arm64-v8a 运行时 (输出至 runtime/out/arm64-v8a)
bash runtime/build-agy-runtime.sh --abi arm64-v8a

# 4. 生成 l10n Dart 代码并编译 Release APK
cd app
flutter pub get --enforce-lockfile
python3 tool/l10n_merge.py
flutter build apk --release --flavor arm64 --target-platform android-arm64
```

## 目录变更说明

- `packages/agy-dsh-bridge/` — Antigravity ACP <-> dsh-Go HTTP/RPC + `/api/remote.mux` WebSocket 协议网关与 `/usr/local/bin/dsh` 垫片
- `runtime/build-agy-runtime.sh` — 适配 `cli_linux_arm64.tar.gz` 与 PRoot 的 Android 运行时构建脚本（已移除闭源 DSH 源码补丁 `runtime/patches/*.diff`）
- `tooling/generate_agy_assets.py` — 原创 AGY Go 矢量标识、启动图标与 `Orbit Bot` 像素桌宠生成器
- `start-agy-bridge.ps1` / `start-agy-bridge.sh` — 电脑端 Antigravity 桥接一键启动脚本
- `.github/workflows/build-agy-apk.yml` — Android `arm64-v8a` Release APK 自动化构建流水线
