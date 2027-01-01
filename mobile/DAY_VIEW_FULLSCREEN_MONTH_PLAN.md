# 第三阶段全屏月历实现方案

状态：待实施。本轮只整理执行方案，未实施本文件中的业务改动。

## 1. 目标与全屏范围

将手机日视图的第三阶段改为全屏占用月历：保留顶部月份、三点菜单和底部导航，月历填满两者之间的整个内容区域；日程面板完全退场，不显示日程标题或条目，也不为其保留空白。

沿用现有三阶段枚举，不增加第四阶段或独立页面：

| 阶段 | 现有枚举 | 修改后表现 |
| --- | --- | --- |
| 第一阶段 | `WEEK = 0` | 单周日历，下方为现有轻量双栏日程列表 |
| 第二阶段 | `MONTH_COMPACT = 1` | 紧凑整月，下方继续显示日程 |
| 第三阶段 | `MONTH_OCCUPANCY = 2` | 全屏整月，显示占用标记，日程退场 |

- 全屏指应用内容区铺满，不调用浏览器 Fullscreen API，不隐藏系统状态栏或底部导航。
- 月历仍按实际月份显示 4、5 或 6 行，各行均分可用高度；普通屏幕完整显示整个月。
- 保留当前字号、农历、选中态、全天标记及占用点阵；通过增加行高铺满，不放大文字或点阵。
- 点击日期保持第三阶段，只更新选择。上滑或点击底部拖动柄退回第二阶段后查看日程。
- 拖动柄固定在月历内容底部、底部导航上方，保持至少 44px 的操作区域。
- 手机专属变更限定于现有 `< 840px` 日视图。桌面端 `app/` 页面和其他日历视图不扩展改造。

## 2. 当前原因与已有改动

开始执行前先运行 `git status --short`，接续当前源码。当前页面已经包含上一轮轻量双栏列表实现；如有其他未提交修改，也需完整保留。

已确认的调用关系：

1. `mobile/src/main.js` 的 `syncDayViewHeight()` 计算顶部页头和底部导航之间的可用区域，写入 `--day-view-height`。
2. `mobile/src/day-calendar.js` 的 `measureMetrics()` 读取宿主高度、日程标题和首条日程高度，并生成 `summaryHeight`、`listPreviewHeight`。
3. `mobile/src/day-view-model.cjs` 的 `computeOccupancyLayout()` 无条件计算 `reserve = summaryHeight + listPreviewHeight`，且列表预留最小为 128px。
4. `visualForLevel()` 给第二、第三阶段共用 `gridBudget` 和 `degraded`；`calendarVisual()` 正常情况下只使用“固定行高 × 行数”。所以第三阶段既预留日程，又没有主动填满剩余空间。
5. `mobile/src/day-calendar-motion.js` 目前只用网格高度差移动日程面板，没有把日历与日程之间的间距变化纳入动画。

上一轮已完成的列表效果必须保留：整行点击编辑、左侧时间、右侧标题与地点、备注在编辑页查看、无分类/状态文字/右侧箭头/结束划线，重要日程只显示小菱形。

## 3. 高度预算：分别计算普通布局与全屏布局

同一次布局测量中生成两份几何结果，供三个停靠点共同使用。不要在拖过阶段边界时切换预算、重新读取 DOM 或重新计算停靠点。

建议为 `computeOccupancyLayout()` 增加显式选项：

- `reserveAgenda = true`：默认保留现有日程预留行为；为 `false` 时，`summaryReserve` 和 `listPreview` 均为 0，跳过 128px 最小值。
- `fillAvailable = false`：默认保留现有自然行高；为 `true` 时，按完整网格预算伸展行高。

使用同一批测量值分别求得 `normalLayout` 和 `fullscreenLayout`：

```text
H = .mobile-day-view 的实际内容高度
G = 普通布局间距，沿用 16px
C = 月历自身的星期行、拖动柄、实际存在的内部标题、内边距和内部间距
S = 日程标题区 + 日程列表预览高度
N = visibleMonthWeeks() 的实际行数，取 4 / 5 / 6

normalLayout:
  availableHeight = max(0, H - G)
  reserveAgenda = true
  fillAvailable = false
  gridBudget = max(0, H - G - S - C)

fullscreenLayout:
  availableHeight = H
  reserveAgenda = false
  fillAvailable = true
  gridBudget = max(0, H - C)
```

注意当前 `measureMetrics()` 已在 `availableHeight` 中减过一次 `regionGap`。应明确返回原始宿主高度和普通布局间距，在上面的调用处统一扣除，避免漏扣或重复扣除。

第三阶段的最终网格几何：

```text
minimumRowHeight = 按现有字体、农历、菱形边界和点阵密度算出的最小可读行高
rowHeight = max(minimumRowHeight, gridBudget / N)
viewportHeight = gridBudget
scrollable = N * rowHeight > viewportHeight + 容差
```

- 行高保留小数精度，避免每行分别取整后留下底部空白或遮住末行。
- 继续按实际单元格宽度与高度选择 8 段或 4 段占用，保留既有升级迟滞和窄屏 2×2 排列。第三阶段的密度判断使用全屏预算。
- 极短屏、横屏或大字体下，优先保留可读行高，让月历日期区内部滚动；星期栏、拖动柄和底部导航仍可使用。
- `calendarVisual()` 为全屏阶段显式使用上述 `viewportHeight`，不能再退回“自然行高 × 行数”，也不能用最小一行高度把网格撑到导航下方。
- 第二阶段继续使用普通预算。两阶段的可滚动状态分别由各自视觉几何决定，不能共用一个全局 `degraded` 标记。
- `G` 从固定布局变量或已缓存的普通布局值读取，不读取全屏状态下已经变成 0 的实际 `gap`，防止全屏提交后又改变第二阶段停靠点。

## 4. 稳定状态与连续动画

### 4.1 保留当前连续三阶段路径

沿用 `calendarStops()`、`calendarVisualAtPosition()` 和连续位置 `q`，继续支持同一次按住完成 `0→1→2`、`2→1→0` 以及中途回拉。

为视觉几何增加 `agendaGap`：第一、第二阶段为普通间距 `G`，第三阶段为 0。接入 `copyVisual()`、分段插值和动画准备/提交路径。

日程面板在宿主内的顶部位置统一定义为：

```text
agendaTop(visual) = C + visual.viewportHeight + visual.agendaGap
```

第三阶段恰好为 `C + (H - C) + 0 = H`，日程顶部刚好退到宿主底边以外。

在 `motion.render()` 中，日程移动量改为：

```text
delta = (current.viewportHeight - from.viewportHeight)
      + (current.agendaGap - from.agendaGap)
```

日期行、点阵和日程继续使用当前 transform 路径，动画途中不逐帧调整正常文档流，不重建日程 DOM。

### 4.2 第三阶段稳定态让日程退出布局

建议在 `.mobile-day-view` 上增加提交态修饰类，例如 `is-month-fullscreen`，并缓存正常布局下的日程面板几何和当前滚动位置。

- 稳定第三阶段：宿主 `gap: 0`；日程面板采用绝对定位，`top: 100%`，宽度保持一致，使用缓存的面板高度；设为 `visibility: hidden`、`inert` 和 `aria-hidden="true"`，不占文档流、不参与点击或键盘焦点。
- 保留同一个 `#day-panel`、记录节点和滚动容器。使用 `visibility` 保留可测量几何，避免 `display:none` 后反向动画读取到零尺寸。
- 从第三阶段开始反向拖动时，`motion.prepare()` 先准备离屏日程面板，再恢复绘制可见性，通过同一条几何路径带回屏幕。面板底部仍使用现有专用裁切容器。
- 完成第二或第一阶段提交后，恢复日程正常文档流、普通间距及交互，并恢复原滚动位置。
- 保留现有临时滚动空间和底部 padding 保护；日程退场或准备反向动画时，不能把 `scrollTop` 意外夹到 0。全屏状态下缓存面板高度不随剩余可见高度归零。
- 聚焦在日程内部时，进入稳定第三阶段前把焦点移到拖动柄，再设置 `inert`。

全屏类和辅助功能属性跟随“最终提交阶段”，不要跟随提前变化的 `data-visual-level`、手势方向或 `targetLevel`。拖动中的连续退场由动画几何负责，避免经过边界时突然隐藏日程。

在 `createDayCalendar()` 中统一处理提交态同步；如使用 `onLevelChange` 回调，应覆盖正常吸附、无动画切换、取消后归位、初始化和卸载清理，避免不同入口遗漏状态。

## 5. 接入、测量与边界

按以下顺序修改：

| 文件 | 具体职责 |
| --- | --- |
| `mobile/src/day-view-model.cjs` | 增加显式预算选项、全屏填充行高、按阶段的网格可滚动判断及 `agendaGap` 插值 |
| `mobile/src/day-calendar.js` | 一次测量生成两套布局；接入 `visualForLevel()`、`fallbackLayout()`、`copyVisual()`、`applyLayout()`、`positionMonthScroll()` 和布局缓存键；统一提交态同步 |
| `mobile/src/day-calendar-motion.js` | 同时插值网格高度和日程间距；缓存离屏日程几何，支持从全屏反向准备，保留滚动锚点和取消清理 |
| `mobile/src/styles.css` | 添加仅限手机日视图的全屏修饰样式、离屏日程稳定态及按阶段的网格滚动规则 |
| `mobile/src/main.js` | 核对 `syncDayViewHeight()` 的宿主边界；接入必要的状态回调，并在退出手机日视图时清理全屏状态 |
| `tests/day-view-model.test.cjs`、现有日视图脚本 | 调整确实受新行为影响的断言，补充全屏几何的定向验证 |
| `mobile/README.md` | 更新三阶段说明 |

必须同时处理：

- `measureAndApplyLayout()` 的缓存键包含普通与全屏预算、伸展行高、实际行数和各阶段滚动状态；窗口变化后不会复用旧几何。
- `data-degraded`、`state.degraded` 及手势接管判断跟随当前视觉的 `scrollable`；短屏原生滚动与展开/收起手势按现有边界协作。
- 拖动和吸附中暂缓重测，结束后再处理待更新布局，继续沿用既有 rAF 合帧机制。
- 切换月份后按新的 4/5/6 行重新均分，不额外渲染无关空周；共用 `monthGrid()` 的 42 格契约保持不变。
- 退出日视图、切换到任务/计划或跨越 840px 断点时，清理全屏类、离屏内联样式、`inert` 和 `aria-hidden`；其他页面中的日程不能被遗留状态隐藏。
- `syncDayViewHeight()` 使用实际可见区域，顶部页头、底部导航和安全区域只扣一次。极短屏也不使用固定 `100vh` 或强制最小高度把月历撑到导航下方。
- 空日程也能进入全屏月历，几何不依赖日程条数。

## 6. 必要验收与验证范围

本轮不打包 APK，不运行整个项目或完整移动端回归套件。

只做以下验证：

1. 运行 `node --test tests/day-view-model.test.cjs`，检查本模型的预算、4/5/6 行、分段插值与短屏降级。原有默认布局行为仍有意义的断言应保留。
2. 构建一次前端预览：`node -e "require('./scripts/build-mobile.cjs').buildMobile({ preview: true }).catch(error => { console.error(error); process.exitCode = 1; })"`。
3. 做一次定向浏览器检查，覆盖下表。按当前脚本能力复用检查逻辑，不扩展为业务全量测试。

| 检查 | 完成标准 |
| --- | --- |
| 393×852，第三阶段 | 月历顶部保持原位置、底部到达导航上方；宿主内只有月历，日程不可见且不可聚焦；拖动柄可用 |
| 4/5/6 行月份 | 可选 2021-02、2026-12、2026-08；普通屏各月完整显示，网格按实际行数填满，末行不被裁切 |
| 连续展开与收起 | 同次按住 `0→1→2`、`2→1→0`，以及经过第三阶段后的回拉，均连续、无中途跳变 |
| 日程恢复 | 进入前滚动日程；退回第二阶段后恢复相同日期和滚动位置，轻量双栏样式与编辑入口有效 |
| 短屏、大字体 | 保留可读字号和点阵，必要时只在日期区滚动，底部导航和收起入口始终可用 |
| 状态清理 | 切换页面和跨 840px 断点后无隐藏的日程、遗留绝对定位或重复 `#day-panel` |

记录实际执行的命令、少量关键尺寸和一张稳定第三阶段截图；未做真机验证时如实标明，不将浏览器结果描述成真机结论。

## 7. 新窗口执行指令

```text
请执行 mobile/DAY_VIEW_FULLSCREEN_MONTH_PLAN.md，直接修改现有源码。
先阅读该方案并检查 git status 与相关调用，保留工作区已有的轻量双栏日程修改。
目标：手机日视图第三阶段为全屏占用月历，保留顶部月份和底部导航，中间全部给月历；前两阶段保留日程。
严格接续现有三阶段连续拖动、月份浏览、日程滚动恢复和短屏降级逻辑。
只完成方案要求的必要修改与定向验证，不打包 APK，不运行无关或完整测试套件。
完成后汇报实际改动文件、验证结果和剩余限制。
```
