<div align="center">

<img src="src-tauri/icons/icon.png" width="112" alt="QuantDesktop 应用图标" />

# QuantDesktop

**A 股、港股与美股桌面行情看盘工具**

[![GitHub Release](https://img.shields.io/github/v/release/T0n0T/quant-desktop?style=flat-square)](https://github.com/T0n0T/quant-desktop/releases)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue?style=flat-square)](LICENSE)
[![CI](https://github.com/T0n0T/quant-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/T0n0T/quant-desktop/actions/workflows/ci.yml)

<img src="screenshots/main-dark.png" width="880" alt="QuantDesktop 主界面（夜间主题）" />

<sub><b>主界面 · 夜间主题</b></sub>

</div>

## 简介

QuantDesktop 是一款基于 **Tauri 2 + Rust + Vue 3** 的轻量桌面行情工具。指数与市场概览、自选分组、分时与 K 线、五档盘口、个股和指数详情，以及常驻桌面的悬浮行情条，在同一个本地应用里完成。

- **市场**：指数、涨跌分布、两市成交额、行业与概念排行；覆盖沪深京、港股与美股。
- **看盘**：分时走势、多周期 K 线、MA / BOLL、成交量与 MACD / KDJ / RSI、双列五档盘口。
- **自选**：多分组归属、列配置、代码或名称搜索、粘贴文本与表格批量导入、组内手动排序。
- **桌面体验**：浅色 / 深色 / 跟随系统、悬浮行情条、托盘常驻、开机自启、自动更新。
- **本地优先**：自选、设置和行情缓存保存在本机 SQLite，无需注册账号。

## 上游声明

本项目 **fork 自 [Leaderxin/quant-desktop](https://github.com/Leaderxin/quant-desktop)**，不是上游官方仓库。上游项目及其贡献者保留署名与相应权利；本仓库在原项目基础上独立维护，并沿用其 [PolyForm Noncommercial License 1.0.0](LICENSE) 许可。

## 文档与反馈

- [技术文档](README_TECH.md) · [更新日志](CHANGELOG.md) · [隐私说明](docs/privacy.html)
- 下载与更新：[GitHub Releases](https://github.com/T0n0T/quant-desktop/releases)
- 问题反馈：[GitHub Issues](https://github.com/T0n0T/quant-desktop/issues)

> 行情数据来自公开网络接口，仅供个人参考，不构成投资建议。
