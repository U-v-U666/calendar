# Android 首版

与 Windows 共用 `app/core` 中的日程、任务规则，以及农历、节假日和日历计算。手机界面独立维护，Windows 页面、启动命令和 JSON 数据格式保持兼容。

## 使用

安装 `release/android/Calender-0.1.0-debug.apk`。这是可安装的开发调试包；正式分发前应配置自己的发布签名。

- 日历：点击日期查看安排，点击“＋ 日程”新建，点击日程内容编辑。
- 任务：新建、编辑（含备注）、完成/恢复、重要标记、搜索，以及计划日期和可选的完整时间段。日程与任务的非空备注默认收起为“备注”入口，可点击箭头查看或收起完整内容。
- 删除：先确认，之后 10 秒内可点提示中的“撤销”。
- 备份：Windows 设置中导出日程与任务备份，传到手机后在设置中选择并预览，再点击“导入”。原始 `tasks.json` 和 `events.json` 也可分别或同时导入。
- 导入只添加新 ID，已有 ID 保留手机版本；电脑修改已有记录后再次导入，不会覆盖手机记录。它是文件导入，不是增量同步。
- 单份备份只含任务时保留现有日程，只含日程时保留现有任务。无效备份和保存失败不会部分写入。
- 备份包含日程、任务和各自分类，不包含特殊日、主题和学校会话。导入的课程保留日期、分类、来源和备注。
- 安卓返回操作依次关闭弹窗、返回日历，再将应用放入后台。

数据仅保存在应用私有 SQLite 中，不需要账号或联网。卸载会删除数据，请先导出备份。

## 开发环境

在电脑上看修改效果：双击项目根目录的 `预览安卓界面.cmd`，或运行 `pnpm preview:mobile`，打开 `http://127.0.0.1:4173`。启动时会自动构建，之后修改 HTML、CSS、JavaScript 或共享规则会自动构建并刷新浏览器，无需打包或安装 APK。保留预览终端运行，按 Ctrl+C 停止；脚本可使用已安装的 Node.js，也能使用项目现有的 Electron 运行时。

在 Edge/Chrome 中按 F12，再按 Ctrl+Shift+M 切换手机尺寸，可设为 393 × 852。自动刷新保留当前页面、选中日期、筛选和搜索；编辑弹窗打开时暂缓刷新，关闭后再显示最新效果。数据使用浏览器独立的 IndexedDB，不会读写手机或 Windows 的真实数据。原生 SQLite、系统文件选择器和返回手势仍需安卓设备或模拟器验证。

预览资源位于 `mobile/.preview/`，与 APK 使用的 `mobile/dist/` 分开；自动刷新脚本和预览状态逻辑不会进入 APK。

需要 Node.js 24+、pnpm、JDK 21 和 Android SDK（API 37、Build Tools 36.0.0，Gradle 可能自动补齐）。可用 Android Studio 安装工具链；最低 Android 8，设备需要支持现代网页能力的新版 Android System WebView/Chrome（建议 109+）。

```powershell
pnpm install
$env:JAVA_HOME = 'C:\path\to\jdk-21'
$env:ANDROID_HOME = 'C:\Users\your-name\AppData\Local\Android\Sdk'
pnpm build:android
```

构建脚本优先使用项目 `.android-tools/java/` 下的 JDK；若存在 `.android-tools/sdk/` 也可自动使用。Gradle 缓存及调试签名默认为 `.android-tools/`，不写入仓库。保留该目录中的调试签名，后续 APK 才能覆盖安装并保留数据；不要为解决签名不一致直接卸载已有应用，请先导出备份。

首次构建需要联网下载 Gradle 和 Maven 依赖；应用运行本身不联网。构建结果为 `release/android/Calender-0.1.0-debug.apk`。

```powershell
pnpm build:mobile
pnpm preview:mobile
pnpm android:sync
pnpm android:open
pnpm test
pnpm test:mobile
pnpm test:preview
pnpm test:backup
pnpm test:android
```

`test:mobile` 使用本机 Edge 的无头模式测试触控、离线编辑、IndexedDB 重启持久化、备份和窄屏布局。Android 使用原生 SQLite，不会将业务记录存入浏览器 localStorage。`test:backup` 启动真实 Electron，通过设置页导出备份，并用手机导入器校验。

`test:preview` 在独立的临时项目中修改 CSS 和 HTML，验证实时刷新、页面与日期等状态恢复、表单编辑时延迟刷新，以及正式构建不含预览脚本。

`test:android` 通过 Robolectric 运行原生 SQLite 插件测试，覆盖桥接数字参数、重新打开数据库、大型 Unicode 快照、过期写入和写到一半失败后的事务回滚，之后运行 Android lint 并重新生成 APK。安装到真实手机后仍需检查设备文件选择器、返回手势和软键盘。

## 数据结构与事务

- `app/core/task-store.cjs`、`event-store.cjs` 接收存储和 ID 适配器，没有 Node 文件系统依赖。
- Windows 文件适配器仍串行写入 `tasks.json` 和 `events.json`，保留临时文件替换逻辑。
- `MobileRepository` 为每次修改创建私有副本，校验后一次提交 SQLite；写入成功后才替换内存状态。
- SQLite 将快照拆成小块以避免 Android CursorWindow 行大小限制，在同一事务内写入两种数据和版本号。旧版本写入会被拒绝，失败回滚。
- 浏览器预览使用 IndexedDB，和安卓数据库、Windows 文件互不影响。
- 备份标识为 `format: "calender-backup"`、`version: 1`；两个内部文档继续使用 Windows 的 `version: 1` 格式。导入不接受未知版本、重复 ID、无效时间、缺失分类或矛盾的完成状态。

尚未实现：自动同步、系统通知、手机学校登录、周/年视图和特殊日编辑。不要在 WebView 中加载远程界面或向学校登录页暴露本地存储桥接。
