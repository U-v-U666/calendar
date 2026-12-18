# Calender

一个简单、安静的 Windows 桌面任务清单。无需登录，所有资源随应用提供，日常使用无需联网。

## 直接使用

双击项目根目录的 `启动Calender.cmd`，或运行 `release/Calender/Calender.exe`。

发布目录是免安装版本。复制或移动时，请保留整个 `Calender` 文件夹；其中的 DLL 和资源文件是运行必需的。可为 `Calender.exe` 创建桌面快捷方式。

## 初版功能

- 输入任务后按 Enter 或点击添加。点击任务文字可编辑截止日期和重要标记，也可用 `Ctrl+N` 打开新建窗口。
- 点击任务文字即可编辑；点击左侧圆圈完成或恢复任务。
- 全部任务、今天、重要和已完成视图。
- 今天展示今天到期及逾期的待办。未设置日期的任务保留在全部任务中。
- 搜索任务，按最近添加、截止日期或重要程度排序。
- 删除后可在 10 秒内撤销；每次修改都会自动保存在本机。
- `Ctrl+N` 新建任务，`Ctrl+K` 搜索，`Esc` 关闭弹窗或清空搜索。

初次启动为空清单，不会向你的任务中添加演示内容。

## 数据与备份

免安装版的数据保存在应用旁边的 `data/tasks.json`。退出应用后，复制该文件即可备份；恢复时，退出应用，再用备份替换原文件。建议把应用放在自己有写入权限的文件夹中。

开发运行时，数据保存在项目的 `.local-data/tasks.json`；自动测试使用独立的 `.test-data`，不会混入实际任务。

初版仅支持本地单用户使用，没有云同步、账号、提醒或自动更新。尚未进行代码签名。

## 开发

使用 Node.js 22.12 或更高版本，以及 pnpm。

```powershell
pnpm install
pnpm start
```

```powershell
pnpm test       # 存储与数据保护测试
pnpm test:ui    # Electron 实际窗口交互与重启持久化测试
pnpm build     # 生成 release/Calender 免安装目录
```

首次安装需要下载 Electron 运行时。应用使用 Electron + 原生 HTML/CSS/JavaScript，运行时不依赖外部网站。

## 项目结构

- `app/main.cjs`：桌面窗口和受限的本地通信接口。
- `app/store.cjs`：串行修改、输入校验和临时文件替换保存。
- `app/renderer.js`：任务交互与筛选。
- `app/styles.css`：界面样式。
- `scripts/build.cjs`：生成免安装目录，不改动已有用户数据。
