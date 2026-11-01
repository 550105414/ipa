# 工作台 1.6.1：待办编辑与安卓小组件文字

## 安装包标识

- Android：versionCode 17；保持原包名和发布签名，支持覆盖升级。
- iPhone：build 15；TrollStore IPA，最低 iOS 16.1。
- Bundle Identifier / Android package：`com.xiaoke.salesworkspace`。
- Expo SDK 55 保持不变；不用 EAS。
- 两个 GitHub Actions 工作流仅支持 `workflow_dispatch` 手动触发；普通 Git push 不会自动打包。本次构建在自查通过后按用户明确授权各触发一次。

## 使用变化

- 首页卡片、计划和已完成列表：点击待办文字或铅笔，打开编辑。
- 可修改标题、备注、分组、日期、时间、重复规则和星标；保留原待办 ID 和完成状态。
- 仅修改文字时保留原来的精确时间；保存后更新本机列表、小组件快照和提醒，再进行原有后台同步。
- 未到约定时间的待办仍只在 App 内显示；更改时间后小组件按新时间显示。
- Android 2×2 小组件保留 14sp 标题，最多换行 3 行，按文字高度安排条目；空间不足时显示剩余数量。非常长的标题仍可能省略，点击条目可在 App 编辑页查看全文。
- 从小组件直接进入编辑页后，即使没有返回历史，保存或取消也能返回计划页。

## 验证边界

自动化覆盖编辑入口、加载/缺失 ID、重复点击保存、精确日期保留、SQLite 更新、提醒替换和小组件到时显示；Android 原生布局有预算测试和资源/源码编译检查。

2026-11-01 本地检查：`npm ci`、TypeScript、lint、197 项测试、Expo 依赖检查和 Expo Doctor 20/20 通过；Android 日期/几何/布局 Kotlin 测试 28/28，API 36 资源编译与 Provider 等原生 Kotlin 源码编译通过。两份工作流通过 actionlint。

本地 Windows 检查不能代替 iOS archive、真机通知送达或小米桌面实际渲染。发布构建由 GitHub Actions 完成；包生成后还需核对版本、标识、签名/权限及包内资源，不将静态检查描述为真机验证。
