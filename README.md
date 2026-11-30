# Pistil Launcher

> 免费、开源的 Minecraft 跨平台启动器 · Java 版 / 基岩版

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Build](https://img.shields.io/badge/build-GitHub%20Actions-brightgreen)](.github/workflows/build.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#)

[下载 v1.0.0](https://github.com/123654789603/Pistil-Launcher/releases/tag/v1.0.0) · Pistil Launcher 是一个自研的 Minecraft 启动器，把版本管理、下载、联机、皮肤、音乐和工具收进同一个桌面应用。全部代码开源，可自由使用、修改和分发。

## 功能

| 模块 | 内容 |
| --- | --- |
| 启动 | Java / 基岩版、Forge / NeoForge / Fabric / Quilt、版本隔离、正版 / 离线 / 外置登录 |
| 下载 | Modrinth + CurseForge 模组 / 光影 / 资源包 / 整合包检索、中文描述、依赖匹配、整合包导入 |
| 联机 | PistilLink、Pistil 穿透、VoxLink 房间码、陶瓦联机；每种方式独立房间 |
| 皮肤 | 3D 模型直接绘制、基础层 / 第二层、部位隔离、披风布料物理、全屏皮肤展台 |
| 个性化 | 液态玻璃、多主题、壁纸、布局自定义、按钮音效、页面切换动画 |
| 插件 | 本地插件安装、左侧插件栏、AI 插件工坊、种子雷达 / 存档备份 / 模组体检 |
| 更多 | AI 助手、日志分析、存档管理、PCL2 迁移、音乐台、基岩内容包 |

## 截图

截图位于 [`docs/`](docs/)，会随版本更新。

## 克隆仓库

```bash
git clone https://github.com/123654789603/Pistil-Launcher.git
cd Pistil-Launcher
```

## 下载与构建

当前从源码构建：

```bash
npm install
npm start       # 开发运行
npm run dev     # 调试模式（打开 DevTools）
npm run dist    # Windows 便携版
```

macOS / Linux：

```bash
npm run dist:mac
npm run dist:linux
```

构建产物在 `dist/`。GitHub Actions 会在推送和 PR 时自动构建 Windows 便携版。

## 目录

```text
main/       Electron 主进程、IPC、启动 / 下载 / 联机 / 插件
renderer/   启动器界面
relay/      PistilLink 联机中继
assets/     图标、皮肤、壁纸等小型资源
docs/       截图与文档
tools/      开发与调试脚本
```

## 开源说明

- 代码许可：**MIT**，见 [`LICENSE`](LICENSE)。
- 第三方组件、素材、商标与服务声明见 [`NOTICE.md`](NOTICE.md)。
- 本项目与 Mojang、Microsoft、SakuraFrp、Terracotta、PCL2、HMCL 等没有隶属关系。
- 为了仓库体积和版权合规，`assets/music/`、`assets/fixmods/`、`assets/maps/`、`assets/terracotta/` 不随源码提交，按需自行放置或由运行时下载。

## 参与贡献

欢迎提交 Issue 和 PR。开发约定见 [`CONTRIBUTING.md`](CONTRIBUTING.md)，安全问题见 [`SECURITY.md`](SECURITY.md)。

## 许可证

[MIT](LICENSE) © 2026 Pistil Studio
