# Android 首版

与 Windows 共用 `app/core` 中的日程、任务规则，以及农历、节假日和日历计算。手机界面独立维护，Windows 页面、启动命令和 JSON 数据格式保持兼容。

## 使用

安装 `release/android/Calender-0.2.0-debug.apk`。这是可安装的开发调试包；正式分发前应配置自己的发布签名。

- 日历：月历显示农历/节日多标签轮播、休息日与调休、4×2 时间槽和独立全天标记；日、周、年视图可切换。点击日期查看时间轴与当天日程，点击“＋ 日程”新建，点击日程或带时间的任务计划编辑原记录。
- 手机日视图：页头只显示月份与右上角三点菜单，下方是无外框的三档日历和整组日程。每格公历日号为 18px，下方固定显示 11px 农历，初一显示农历月份；节假日也保留农历日期。占用标记位于农历下方，三档行高随字号与可用空间适配。左右滑动浏览周/月，也可通过三点菜单浏览、回到今天或切换视图。
- 导航：底部保留日历、任务、计划三项；从任一主页面右上角三点菜单进入设置。设置页的返回按钮或安卓返回键回到进入前的页面，并保留日期、筛选和滚动位置。
- 演示：右上角三点菜单 → 设置 → 演示样例 → 载入演示样例，添加围绕当天的 16 项虚构日程、10 项任务和 3 个特殊日，随后打开当天日视图。样例均带“演示”标识，保留原数据，同一天重复载入也保留已编辑的样例。
- 日程：使用轻量双栏列表，左侧起止时间、右侧标题和地点，整行可点击编辑；列表隐藏分类、状态和备注入口，重要日程只显示小菱形，不再使用整块底色或结束划线。分类、颜色和完整备注在编辑页保留；当天日程支持复制、粘贴和撤销。
- 外观：设置 → 外观可选择浅色、深色或跟随系统，并从六个主题色预设中选择或自定义颜色。画布、卡片、底部导航、弹层和系统窗口底色随主题色相变化，重启后恢复上次选择。
- 任务：五种筛选项（全部待办、7 天内到期、重要、无截止日期、已完成）、分类筛选、搜索、三种排序、按截止日期分组、剩余天数、折叠备注、最近完成，以及计划日期和完整时间段。
- 计划：日、周、月视图；可安排或移回待安排任务，待安排池完成任务时按所选日期记录计划日期。计划页与日历共用选中日期。
- 编辑：手机使用近全屏底部面板，标题和保存区固定；支持农历日期选择（1900–2100、闰月）、任务与日程分类管理、分类删除转移、日程字段复制粘贴；存在未保存修改时关闭会先确认。
- 特殊日：包含倒数日、正数日、年度重复、农历与闰日规则；当天详情中显示摘要，可展开管理全部特殊日。
- 删除：先确认，之后 10 秒内可点提示中的“撤销”。
- 备份：Windows 设置中导出日程与任务备份，传到手机后在设置中选择并预览，再点击“导入”。原始 `tasks.json` 和 `events.json` 也可分别或同时导入。手机另提供 v1 兼容导出（沿用现有日程与任务备份格式）和包含特殊日的 v2 完整备份；Windows 版目前只提供导出入口，不支持在桌面导入手机备份。
- 导入只添加新 ID，已有 ID 保留手机版本；电脑修改已有记录后再次导入，不会覆盖手机记录。它是文件导入，不是增量同步。
- 单份备份只含任务时保留现有日程，只含日程时保留现有任务。无效备份和保存失败不会部分写入。
- 兼容备份包含日程、任务和各自分类，不包含特殊日、主题和学校会话。完整 v2 备份包含特殊日，旧版手机数据会在首次读取时事务迁移到 v2。
- 安卓返回操作依次关闭弹窗和菜单；设置返回进入前的页面，其他页面返回日历，再将应用放入后台。840px 及以上自适应切换为侧边导航与日历/详情双栏。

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

首次构建需要联网下载 Gradle 和 Maven 依赖；应用运行本身不联网。构建结果为 `release/android/Calender-0.2.0-debug.apk`。页面版本、Gradle `versionName` 和 APK 文件名统一读取 `android/version.properties`；升级发布时同步增加其中的 `versionCode`。

```powershell
pnpm build:mobile
pnpm preview:mobile
pnpm android:sync
pnpm android:open
pnpm test
pnpm test:mobile
pnpm test:mobile:parity
pnpm test:preview
pnpm test:backup
pnpm test:android
```

`test:mobile` 使用本机 Edge 的无头模式测试触控、离线编辑、IndexedDB 重启持久化、备份和窄屏布局。`test:mobile:parity` 覆盖安卓与 Windows 对齐的筛选/分组、主题背景、颜色、农历、分类、复制粘贴、计划、特殊日和各断点布局。Android 使用原生 SQLite，不会将业务记录存入浏览器 localStorage。`test:backup` 启动真实 Electron，通过设置页导出备份，并用手机导入器校验。

`test:preview` 在独立的临时项目中修改 CSS 和 HTML，验证实时刷新、页面与日期等状态恢复、表单编辑时延迟刷新，以及正式构建不含预览脚本。

运行 `pnpm demo:mobile` 可单独生成 `release/android/demo/Calender-demo-YYYY-MM-DD.json`；可加 `--date=YYYY-MM-DD` 指定演示日期。已安装的安卓版可在设置中用“选择备份文件”导入这份 JSON，无需重新打包或安装 APK。生成过程不读取现有业务数据。

`pnpm test:mobile:demo` 验证样例载入、原数据保留、占用标记、计划投影、重复载入保留编辑以及重新打开后的持久化。

`test:android` 通过 Robolectric 运行原生 SQLite 插件测试，覆盖桥接数字参数、重新打开数据库、大型 Unicode 快照、过期写入和写到一半失败后的事务回滚，之后运行 Android lint 并重新生成 APK。构建脚本把 Gradle/Robolectric 的工具主目录和临时目录放在 `.android-tools/` 下，避免只读用户配置目录导致首次构建失败。安装到真实手机后仍需检查设备文件选择器、返回手势、软键盘、启动底色和主题恢复。

## 数据结构与事务

- `app/core/task-store.cjs`、`event-store.cjs` 接收存储和 ID 适配器，没有 Node 文件系统依赖。
- Windows 文件适配器仍串行写入 `tasks.json` 和 `events.json`，保留临时文件替换逻辑。
- `MobileRepository` 为每次修改创建私有副本，校验后一次提交 SQLite；写入成功后才替换内存状态。
- SQLite 将快照拆成小块以避免 Android CursorWindow 行大小限制，在同一事务内写入两种数据和版本号。旧版本写入会被拒绝，失败回滚。
- 浏览器预览使用 IndexedDB，和安卓数据库、Windows 文件互不影响。
- 备份标识为 `format: "calender-backup"`、`version: 1`；两个内部文档继续使用 Windows 的 `version: 1` 格式。导入不接受未知版本、重复 ID、无效时间、缺失分类或矛盾的完成状态。
- 手机快照使用 `format: "calender-mobile"`、`version: 2`，在 `tasks`、`events` 外包含 `countdowns`；读取 v1 快照时在一个事务中补充空特殊日列表并写入 v2，失败时原数据不变。
- 完整备份为 `format: "calender-backup"`、`version: 2`，包含 `countdowns`。手机导入仍接受 v1 备份和原始文档，且缺少特殊日时保留手机上已有的特殊日。

尚未实现：自动同步、系统通知和手机学校登录。真机上的刘海、手势导航、三键导航、软键盘、横屏、后台恢复与冷启动底色仍需按交付说明在实体设备验收；浏览器预览和 Robolectric 不能替代真机验证。不要在 WebView 中加载远程界面或向学校登录页暴露本地存储桥接。
