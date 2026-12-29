# Android 日视图性能改造验证记录

本页记录最初源码交付阶段的验证。后续已完成首轮真机测试并发现抬手坐标误判；最新状态和修复验证范围见 [真机测试报告](ANDROID_DEVICE_TEST_REPORT.md)。

## 实现范围

本次完成性能方案的纵向伸缩、标记分层和列表滚动优化。没有改动数据格式、占用算法、Android 原生存储或版本号，没有生成安装包。方案中的左右翻周/月跟手是独立增量，本次保留原有水平切换行为。

保留工作区原有修改，未进行重置或覆盖式重建。

## 主要变更

| 文件 | 实现 |
| --- | --- |
| `src/day-calendar-motion.js`（新增） | 独立的过渡场景；准备时集中测量并固定布局；交互帧只改位移和透明度；结束后恢复真实布局及滚动范围 |
| `src/day-calendar.js` | 日期行改为绝对坐标；区分稳定档位与目标档位；缓存并插值月历滚动偏移；按周组织标记；临时注册列表下拉监听；收敛中断、取消与清理 |
| `src/styles.css` | 固定内容盒、双层裁切、独立选中背景和月历背景、过渡容器隔离；覆盖降级月历的溢出规则 |
| `../scripts/mobile-day-gesture-test.cjs` | 新增实际坐标、文字/背景尺寸、连续拖动 LayoutCount、列表底部锚点、月历内部滚动和非 passive 监听生命周期回归 |
| `../scripts/mobile-day-view-smoke-test.cjs` | 标记与选中背景分层后的检查仍覆盖密度、几何、主题、编辑和撤销 |

### 过渡渲染

- 周行使用 `index × rowHeight + translateY` 定位，避免把实际内容行高与文档流基准混用。
- 两层固定高度的 overflow 裁切容器使用方向相反的 translate，使可见下边界随手指移动，文字保持正常尺寸；无需逐帧修改 height，也无需逐帧修改 clip-path。
- 日程容器在动画中使用固定尺寸和 translate，稳定后一次提交真实可用高度。
- 日历边框与圆角由固定端部和可伸缩中段组成；选中背景独立变换，日期文字不参与缩放。
- 点阵和全天标记按周集中调 opacity；月历根节点的透明度变量只在稳定提交时更新。
- 临时扩大列表滚动容器时增加等量底部预留，防止浏览器提前夹紧底部 scrollTop；结束后移除预留并恢复到最终允许的滚动范围。
- 月历内部已经滚动时，将真实滚动偏移纳入起始几何。边界回弹和同日期刷新保留浏览位置。
- 列表仅在顶部、仍可展开的触摸候选期间注册非 passive touchmove；上滑、横滑、结束和取消会解除监听。

## 诊断样本对比

环境为 Windows Headless Edge 159，393×852；固定选择 2026-12-24，5 周、8 段占用。输入为 12 个拖动采样并松手吸附。两份轨迹用于定位实现差异，不代表 Android 真机帧率。

| 指标 | 改造前 | 改造后 |
| --- | ---: | ---: |
| 手指下移 12px 时选中行相对视口顶部的位置 | 81px | 9px，符合插值结果 |
| 额外错误偏移 | 72px | 0px |
| Layout 次数（包含准备和稳定提交） | 42 | 4 |
| Paint 次数 | 91 | 49 |

计数会受帧调度和运行环境影响；本次没有将其设为跨机器绝对阈值。额外的连续拖动测试在场景准备完成后记录到 **LayoutCount 增量为 0**，并断言 viewport、裁切层和日程面板的布局高度始终固定。

这不等于整个交互零布局或零绘制：准备、结束提交、浏览器样式处理和初次图层绘制仍有开销。

## 验证结果

| 命令/检查 | 结果 |
| --- | --- |
| `node --test tests/*.test.cjs` | 131/131 通过 |
| `pnpm test:mobile:day` | 日视图业务、布局、手势及 CDP 原生输入全部通过 |
| `pnpm test:mobile` | 通过 |
| `pnpm test:mobile:parity` | 通过 |
| `pnpm test:preview` | 通过，包含新模块的预览及离线构建 |
| `git diff --check` | 通过；仅有原工作区的 LF/CRLF 提示 |

覆盖包括：

- 4/5/6 周月份的首、中、末周；12px 起拖、松手坐标和回弹；日期文字与选中背景尺寸。
- 8/4 段、短屏内部滚动、横屏、字体放大、浅色/深色/自定义色和减少动态效果。
- 慢拖停住、短甩、回拉、反向、动画打断、第二触点、取消、失焦和 839/840px 断点。
- 列表顶部原生下拉、中部滚动、底部起拖、备注展开、内容节点保留和滚动范围恢复。
- 空闲、列表中部和下拉结束后均不存在长期注册的阻塞 touchmove 监听。
- 编辑、删除、撤销、任务时间投影、分类、跨午夜与恢复刷新。

最终原生输入回归采集到 121 个可信 Pointer 事件和 84 个可信 Touch 事件，未记录到 longtask。这些仍是桌面浏览器的 CDP 输入，不是物理 Android 设备验证。

## 本地证据

以下测试输出位于 Git 忽略目录：

- `../test-results/day-view-analysis/baseline.json`、`baseline-trace.json`。
- `../test-results/day-view-analysis/after.json`、`after-trace.json`、`after-moving.png`。
- `../test-results/day-view/day-view-steady-drag-trace.json`，含连续拖动区间标记。
- `../test-results/day-view/day-view-cdp-performance.json`、`day-view-cdp-touch-trace.json`。
- `../test-results/day-view/` 下的三档、4 段、窄屏和今天图标截图。

## 尚待真机确认

ADB 当前没有连接设备，尚未测量 Android WebView 的实际呈现帧、输入延迟、图层内存及系统字体缩放。本次不能据此宣称真机达到 60/90/120 FPS。

下一步在目标 Android 设备安装由本次源码构建的版本，记录型号、Android/WebView 版本与刷新率，对慢拖、打断、列表滚动及多指取消录制 WebView Performance/系统轨迹；尤其检查临时 Touch 监听的接管时机，以及嵌套裁切层在该 WebView 上的合成开销。
