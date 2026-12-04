# InkNote 系统设计与技术选型 v0.1

| 项目 | 内容 |
| --- | --- |
| 设计依据 | [InkNote PRD v0.1](../01-需求/InkNote_PRD_v0.1.md)，范围收敛修订 |
| 编写/技术资料核对日期 | 2026-11-28；设计修订日期 2026-12-01 |
| 交付类型 | 系统设计与选型建议，可作为工程原型和任务拆分依据 |
| 状态 | 核心离线链路、多模态接入、笔记编排与托盘已实现；当前处于首版收尾与验收阶段，运行结果见实施记录；安装包与实机专项仍待验收 |
| 首版平台 | Windows 11 x64；各屏独立截图，跨屏单次选区后置 |
| 架构 | Electron 桌面应用；React 界面；本地业务服务；SQLite 与普通 Markdown/图片文件 |

本设计遵守 PRD 的 P0 边界。版本历史、图片修复、独立阅读导出和回收站继续后置。不提供 OCR、遮盖、自动脱敏、逐段来源定位、云同步、内置 Agent 或联网资料抓取。外部 Agent 可作为文件编辑方协作。

2026-12-04 范围增补：已登记笔记的外部修改同步、编辑基线校验、手动冲突处理与恢复副本纳入实现，详见[设计与实施计划](../03-模块设计/InkNote_外部文件同步与冲突处理_设计与实施计划_v0.1.md)。该补充覆盖下文“仅保存恢复使用基线、不处理外部编辑”等旧限制。Chokidar 监听、CodeMirror Merge 比较均复用现有进程；数据仍在用户应用数据目录统一保存。

2026-12-03 范围增补：工作区完整备份/导入、旧库迁移、统一 SQLite、Windows 当前用户安装及卸载保留数据纳入本轮实现，具体契约见[安装与集中存储](../03-模块设计/InkNote_安装与集中存储_模块设计_v0.1.md)。独立阅读导出、自动备份与损坏数据库修复仍后置。

## 1. 选型结论与设计原则

推荐组合：**Electron + React + TypeScript + Konva/react-konva + CodeMirror 6 + react-markdown/remark-gfm + SQLite/better-sqlite3 + Sharp + OpenAI Node SDK + electron-vite + electron-builder**。

复用基础组件，自己实现 InkNote 的产品流程：截图选区、区域问题、素材状态确认、模型输入组织、草稿与本地保存衔接。系统不需要独立 Web 后端、HTTP 本地服务、Python 运行时、容器或云数据库。

开源项目具备相关能力不等于已经验证适配本项目。第 15 节给出开始业务开发前应通过的原型关卡；性能、安装包大小和运行内存都以实测为准。

### 1.1 关键决策

| 决策 | 结论 | 理由 |
| --- | --- | --- |
| 桌面框架 | Electron | 优先复用系统接口与 JS/TS 生态，减少原生桥接工作；接受 Chromium 带来的体积和驻留成本 |
| 截图 | Electron 自带屏幕捕获能力 | 先验证原生尺寸截图与混合 DPI；不直接引入完整截图软件作为运行依赖 |
| 标注 | Konva + react-konva | 复用图形、变换和事件能力；工具语义由 InkNote 提供 |
| 编辑与预览 | CodeMirror 6 + react-markdown | 对应基础 Markdown 编辑与受控预览；首版不建设富文本编辑器 |
| 数据 | SQLite 保存业务状态，文件保存 Markdown/图片 | 明确各自权威数据，避免为素材篮和草稿拼装大量 JSON 侧文件 |
| 模型接入 | 一种 OpenAI Chat Completions 兼容适配器 | 覆盖 URL、Token、模型名称配置；其他协议以后增加适配器 |
| 请求控制 | 一次只运行一个模型任务，SDK 自动重试关闭 | 满足主动发送和主动重试，避免隐式重复费用 |
| 网络边界 | 预览渲染进程禁止网络；模型请求在本地服务执行 | 用户资料只经已确认模型任务发送 |
| 工程规模 | 一个应用仓库、少量内部模块 | 不预建插件平台、微服务或通用工作流引擎 |

“Chat Completions 兼容”是本设计为首版提出的兼容范围，不等于用户已指定某家模型服务，也不保证所有兼容网关行为一致。最终支持组合须通过真实服务测试。

## 2. 候选方案比较

### 2.1 桌面框架

| 候选 | 本项目适配点 | 代价 | 决策 |
| --- | --- | --- | --- |
| Electron + TypeScript | 截图、屏幕信息、快捷键、托盘、剪贴板均有框架接口；前后可共享类型 | 需要控制进程数量、内存和安装体积 | 首选 |
| Tauri 2 + React + Rust | 可使用系统 WebView，Rust 可接 xcap 等截图库 | 需要维护 Rust/前端两套工具链和截图桥接 | 后备；若未来体积/驻留资源成为硬约束再评估 |
| .NET + WPF/WinUI | 与 Windows 原生能力契合 | 本项目画布、Markdown 与前端组件的集成路径不同，需要重新评估开发成本 | 不作为首版主线 |

Electron 提供 desktopCapturer 和 screen 接口；Tauri 支持 Web 前端配合原生逻辑，xcap 提供 Windows 屏幕捕获。选用 Electron 是针对当前 MVP 的工程判断，并非三者性能实测结论。[Electron 捕获文档](https://www.electronjs.org/docs/latest/api/desktop-capturer/)、[Tauri 架构入口](https://v2.tauri.app/start/)、[xcap 项目](https://github.com/nashaofu/xcap)。

### 2.2 标注与现成截图项目

| 候选 | 结论 |
| --- | --- |
| Konva/react-konva | 采用。它提供画布图形、交互、变换；应用维护自己的标注状态和工具栏 |
| Excalidraw | MIT 开源，可嵌入；但主产品是白板，固定截图坐标、区域问题等仍需适配，本项目不直接采用整套编辑器 |
| tldraw | 当前生产使用涉及其许可与密钥要求，不作为本项目默认开源组件 |
| ShareX | 可参考成熟截图交互；不整合完整应用，不复制其代码作为本项目实现基础 |

Konva 官方提供自由绘制与撤销/重做的 React 示例。它解决画布基础能力，区域问题和素材关系仍由 InkNote 实现。[自由绘制](https://konvajs.org/docs/react/Free_Drawing)、[撤销示例](https://konvajs.org/docs/react/Undo-Redo.html)。Excalidraw 的许可、tldraw 的生产许可条件及 ShareX 的项目定位分别见其一手资料：[Excalidraw LICENSE](https://github.com/excalidraw/excalidraw/blob/master/LICENSE)、[tldraw 许可说明](https://tldraw.dev/community/license)、[ShareX 项目](https://github.com/sharex/sharex)。

### 2.3 构建工具

采用 electron-vite 统一构建 main、preload 和 renderer，electron-builder 负责 Windows 安装包。Electron Forge 本身是成熟工具，但其 Vite 插件官方仍标注实验性支持，因此首版不选择该组合。[electron-vite 指南](https://electron-vite.org/guide/)、[Forge Vite 插件说明](https://www.electronforge.io/config/plugins/vite)。

## 3. 复用组件与依赖基线

| 能力 | 组件/接口 | 本项目用途 | 资料与许可证入口 |
| --- | --- | --- | --- |
| 桌面运行时 | Electron | 窗口、截图、屏幕、快捷键、托盘、剪贴板、单实例 | [官方文档](https://www.electronjs.org/docs/latest/api/desktop-capturer/)；MIT，依赖的第三方组件另有声明 |
| 界面 | React + TypeScript | 工作台、确认面板、设置、类型约束 | 初始化时锁定与 react-konva 匹配的稳定版本 |
| UI 状态 | Zustand | 选择、画布工具、草稿编辑等短期界面状态 | [项目](https://github.com/pmndrs/zustand)，MIT |
| 标注 | Konva + react-konva | 线条、框、高亮、变换、选中及图层导出 | [Konva 官方](https://konvajs.org/docs/about.html)，MIT |
| Markdown 编辑 | @codemirror/state、view、commands、lang-markdown | 编辑与编辑撤销，不增加笔记历史系统 | [系统指南](https://codemirror.net/docs/guide/)、[Markdown 包许可](https://github.com/codemirror/lang-markdown/blob/main/LICENSE)，MIT |
| Markdown 预览 | react-markdown + remark-gfm | 表格、代码、列表；本地图片自定义渲染 | [项目](https://github.com/remarkjs/react-markdown)，MIT |
| 图片处理 | Sharp | 裁切、缩放、生成缩略图与发送副本 | [官方文档](https://sharp.pixelplumbing.com/)、[许可](https://github.com/lovell/sharp/blob/main/LICENSE)，Apache-2.0；libvips 等依赖许可单列 |
| 原子文件写入 | write-file-atomic | 文件替换与 fsync，业务去重仍由保存服务负责 | [项目](https://github.com/npm/write-file-atomic)，ISC |
| 本地事务 | better-sqlite3 / SQLite | 素材、标注、草稿、任务与提交状态 | [项目](https://github.com/WiseLibs/better-sqlite3)，绑定 MIT，SQLite 本体为独立依赖 |
| 模型 SDK | openai | 调用兼容接口、自定义 baseURL、取消、超时 | [官方 SDK](https://github.com/openai/openai-node)，Apache-2.0 |
| 输入校验 | Zod | IPC 参数及模型结构化结果校验 | 具体版本随依赖锁定；不扩展为通用 Schema 平台 |
| 凭据保护 | Electron safeStorage | 用 Windows 系统能力保护 Token | [官方说明](https://www.electronjs.org/docs/latest/api/safe-storage) |
| 来源辅助 | get-windows | 截图前尽力获取窗口标题/应用名，失败不阻塞截图 | [项目](https://github.com/sindresorhus/get-windows)，MIT；只留所需字段 |
| 构建/安装 | electron-vite + electron-builder | 本地开发、构建、Windows 单用户安装包 | [构建指南](https://electron-vite.org/guide/)、[NSIS 文档](https://www.electron.build/nsis/) |
| 测试 | Vitest + Playwright | 领域逻辑、故障注入、界面流程；真实屏幕另做人工测试 | [Playwright Electron 支持](https://playwright.dev/docs/api/class-electron)，该接口仍标为实验性 |

版本起点：核对日 Electron 发布页列出的稳定版为 **45.5.0**；建议以此作为原型候选，electron-vite 采用文档所列 5.x，CodeMirror 采用 6 系列。其余包在原型初始化时核对发布版本和 peerDependencies，提交锁文件；本设计不把未安装验证的版本组合标为已兼容。[Electron 稳定发布页](https://releases.electronjs.org/)。

CodeMirror 的旧 GitHub 开发仓库已归档并注明迁移，不能仅凭旧仓库归档判定项目停更；后续追踪官方新仓库和实际发布包。[迁移声明](https://github.com/codemirror/dev)。当前仓库 LICENSE 为 Apache-2.0；分发时保留所用依赖及传递依赖声明，原生库也需纳入第三方清单。

## 4. 总体架构与进程划分

```mermaid
flowchart LR
  User[用户] --> UI[工作台与整理面板 React]
  User --> Overlay[截图标注窗口 React + Konva]
  UI --> Bridge[受限 preload API]
  Overlay --> Bridge
  Bridge --> Main[Electron 主进程]
  Main --> OS[屏幕 / 快捷键 / 托盘 / 剪贴板]
  Main --> Secret[safeStorage]
  Main --> Service[本地 utilityProcess]
  Service --> DB[(SQLite)]
  Service --> Files[Markdown / 图片 / 临时文件]
  Service --> Model[已配置外部多模态 API]
  Main --> Assets[只读本地资源协议]
  Assets --> UI
  Assets --> Overlay
```

本地服务通过 Electron 内部消息通信，不监听 HTTP 端口，不额外安装后台服务。

| 位置 | 职责 | 不承担 |
| --- | --- | --- |
| 主进程 | 窗口生命周期、系统接口、IPC 权限、凭据解密、资源协议调度 | 不跑长查询和批量图片处理，不解析和执行笔记内容 |
| preload | 暴露明确命名的业务 API，并传递事件 | 不暴露通用 ipcRenderer、任意文件读取、任意命令或任意 URL 请求 |
| 工作台 renderer | 素材篮、确认面板、CodeMirror、受控预览、设置 | 无 Node 权限；不直接联网、不直接操作 SQLite |
| 截图 renderer | 选区、Konva 标注和用户输入 | 无直接磁盘/凭据访问；截图之外不长期驻留多个画布 |
| utilityProcess | 单写入者业务服务、数据库、文件提交、Sharp、模型请求 | 不创建界面；不执行模型工具调用，不访问非选定资料 |

better-sqlite3 的同步接口放在服务进程，避免阻塞截图主进程。Sharp 的图片任务按内存预算串行/小并发执行，不把整篮原图同时解码。utilityProcess 是 Electron 提供的 Node 子进程能力，具体通信和退出恢复需在原型验证。[better-sqlite3 接口特点](https://github.com/WiseLibs/better-sqlite3)、[utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)。

单实例运行。多个窗口不各自维护一份权威素材状态：服务提交后发出变更事件，各 renderer 更新自己的 Zustand 视图。UI 乐观反馈不得提前显示磁盘保存成功。

## 5. 模块职责与工程结构

```text
src/
  main/                 窗口、捕获协调、快捷键、凭据、资源协议
  preload/              最小业务 API
  renderer/
    capture/            选区、标注、问题、裁切预览
    basket/             素材列表与状态选择
    composer/           发送预览、草稿与保存确认
    notes/              编辑、预览、列表与搜索
    settings/           本地库、模型配置与测试
  service/
    materials/          素材与当前标注
    images/             图片处理和临时发送副本
    jobs/               任务控制、取消、单任务并发
    model/              兼容适配器与内置提示词
    drafts/             草稿意图、当前稿、暂存序号与候选
    notes/              Markdown 新建/编辑/追加、提交恢复与搜索
    storage/            SQLite、文件访问、短期提交恢复
  shared/               IPC 契约、数据类型、错误码
  prompts/              开发者维护的整理模板与输出约束
  test-assets/          内置图像能力测试图，不含用户资料
```

不建立庞大的通用 Repository/插件层；数据库访问集中于 storage，模型协议集中于 model，确保替换组件时业务流程不散落在界面中。

上述职责已细化为[模块设计索引](../03-模块设计/README.md)中的 M01～M09；公共类型、依赖与验收责任见[模块总览与公共契约](../03-模块设计/InkNote_模块总览与公共契约_v0.1.md)。模块分拆不增加进程或 P0 功能，实现进度与验证结果见实施记录。

## 6. 截图、标注与坐标设计

### 6.1 捕获流程

1. 主进程收到快捷键/托盘截图请求，拒绝重复进入选区会话。
2. 在打开浮层前记录采集时间，尽力读取窗口标题/应用名。读取失败或超时不阻塞，来源可留空；不尝试在 Windows 上自动推断网页 URL。
3. 确定鼠标所在显示器。首版每次选区限制在一个屏幕内；副屏和负坐标屏幕也应能独立截图。
4. 隐藏 InkNote 可能遮挡的窗口后获取静态屏幕画面，成功后才显示冻结画面的选区浮层，避免把自身浮层截入素材。
5. 选区确认后以实际图片像素裁切并显示标注画布；Esc 取消时释放会话，不留下空素材。
6. 原图与当前标注保存成功后才显示采集完成；加入篮内后关闭浮层。返回原窗口是尽力行为，不为强行抢焦点增加原生实现。

优先使用 `desktopCapturer.getSources({types:['screen'], thumbnailSize:...})` 和 `display_id` 对应屏幕；不能按列表序号猜显示器。官方说明返回 thumbnail 的实际尺寸不保证等于请求尺寸，因此必须读取实际像素大小。若原型得到的图像被降采样到无法满足文本清晰度，不能简单放大冒充原图；在捕获适配器内验证 Electron 的屏幕媒体单帧路径，仍失败才重评捕获实现。[屏幕来源结构](https://www.electronjs.org/docs/latest/api/structures/desktop-capturer-source)。

### 6.2 坐标只维护必要层次

- 显示器/窗口位置：Electron DIP 坐标。
- 原始截图和持久标注：图像像素坐标；以原图左上角为原点。
- 当前画布：渲染后的显示坐标，通过单一变换映射回原图。
- 单次发送图：在该图像局部坐标内描述问题；转换仅服务于本次任务。

若屏幕画面在浮层中实际显示区域宽高为 `Dw × Dh`，截图真实尺寸为 `Pw × Ph`，先扣除画面偏移，再按实际比例转换： `x_px = (x_ui - image_left) × Pw / Dw`，y 同理。画布 zoom、平移和留白必须先逆变换。不能将混合 DPI 场景统一写成全局坐标乘一个 scaleFactor。Electron 明确区分 DIP 与物理像素。[screen 文档](https://www.electronjs.org/docs/latest/api/screen)。

裁切框 `crop=(cx,cy,cw,ch)` 再缩放为 `Sw × Sh` 后，原图中的点映射为 `x_send=(x-cx)×Sw/cw`、`y_send=(y-cy)×Sh/ch`。不在裁切内的问题不能沿用原坐标；全图批注若保留，明确标为全图背景说明。每份裁切有独立的请求内编号，多裁切可对应同一素材，不混淆覆盖状态。

坐标边界做取整与限界；跨裁切边界的标注应预览截断效果，或让用户重新选区，不能无提示指向错误画面。

### 6.3 Konva 复用边界

原图做不可编辑背景层；线条、矩形、高亮和问题标记放在覆盖层。文字问题用普通界面输入框编辑，画布显示编号。使用 Konva 的事件、变换和图层能力，不自行实现底层绘制引擎。

应用只保存当前标注的数据与编辑撤销栈。按一次完成的用户操作记录撤销，移动过程不把每个鼠标事件都变成历史条目；撤销栈仅用于当前编辑，不是被后置的笔记版本历史。

生成展示图与当前编辑视口分离，按第 6.4 节的完整图片输出契约执行；裁切与缩略图复用 Sharp。已经被正式笔记引用的展示图不原地改写；再编辑素材后保存新的必要展示图片，旧笔记继续引用原有文件，不提供历史列表或回退操作。

### 6.4 标注图片输出契约（R4）

图片 Module 接收原图资源、已确认的当前标注和输出范围，返回新资源 ID 或明确错误；调用方不需要根据当前窗口大小计算导出比例。

- 完整展示图覆盖整份素材，默认输出像素宽高与素材原图一致；裁切图覆盖用户确认的原图范围，默认输出像素尺寸与裁切范围一致。只有用户确认发送缩放时才使用缩放后的尺寸，不能将模型发送副本作为正式原图替换。
- 使用独立的输出画布/场景，以原图像素坐标绘制，输出场景无编辑视口的 zoom、平移或留白；按目标尺寸设置画布并使用 pixelRatio=1，避免重复叠加设备 DPI。复用 Konva 绘制能力，不截取当前可见 Stage。
- 输出只包含原图和用户确认保留的标注，不包含选中边框、拖拽手柄、悬停提示、工具栏和编辑光标。显示缩放不改变原图坐标中的线宽、文字位置与裁切范围。
- 打包界面和库内图片统一由同源的应用私有资源地址提供，例如界面位于 `app://inknote/ui/`，图片位于 `app://inknote/assets/<assetId>`。图片路径仍由受控 ID 查找，不暴露磁盘路径；不通过关闭 webSecurity 或允许远程资源来解决画布导出问题。
- 等待图片解码完成后再输出；将结果交给图片 Module 校验实际宽高、可解码性及文件保存结果。画布尺寸限制、空白/截断结果或同源处理失败均反馈输出失败，不显示图片保存成功；必要时允许保存原图和用户文字，不默默丢掉标注图。
- 在生产安装包中测试私有资源的显示、标注、输出和重开；同一 4K 图在缩放、平移、选中标注前后输出，覆盖范围、像素宽高和标注位置应一致，不能只验证画面能显示。

## 7. 本地数据与图片存储

### 7.1 权威数据划分

| 数据 | 权威位置 | 说明 |
| --- | --- | --- |
| 原图、笔记展示图、裁切图 | 本地普通图片文件 | SQLite 不存大图 BLOB；原图不被标注和发送压缩覆盖 |
| 正式笔记正文 | 普通 Markdown 文件 | 应用内编辑经保存服务落盘；可用普通编辑器阅读 |
| 素材、当前标注、素材篮、草稿、任务与关联 | SQLite | 这是业务权威数据，不能宣称只从 Markdown 就能恢复全部状态 |
| 笔记标题/正文搜索缓存 | SQLite | 从 Markdown 派生，可重建；不作为第二份可独立编辑正文 |
| 模型非秘密设置 | 本地设置记录 | 单配置，包含服务基础地址、模型名和测试结果 |
| Token | safeStorage 加密后的独立凭据文件 | 不进入库中业务表、Markdown、图片或日志 |
| 图片缩略图 | cache 目录 | 可重建；不作为原图或正式图片的唯一副本 |
| 单次发送内容与未完成保存 | 短期临时目录/内存 | 用完清理；不是历史版本或永久 API 日志 |

SQLite 同时承担业务事务和索引，首版不再维护另一套 materials.json/relations.json。所有工作区共用一个应用数据目录中的数据库，以工作区 ID 隔离业务数据；数据库损坏修复和自动备份后置。跨电脑完整迁移通过工作区备份/导入完成，不能将复制 Markdown/图片目录或运行中的数据库主文件当作完整一致备份。

### 7.2 建议文件布局

```text
用户选定的 InkNoteLibrary/
  .inknote-workspace.json
  notes/
    主题--短ID.md
  assets/
    原图ID.png
    展示图ID.png
    裁切图ID.png
系统应用数据目录/
  library.json           当前工作区位置
  preferences.json       非秘密界面及模型设置
  credentials.bin        系统加密后的 Token
  storage/
    library.sqlite       所有工作区共用，固定业务表按工作区 ID 隔离
    workspaces/<ID>/     缓存、未完成保存和待采用 AI 结果
    migration-backups/   旧库迁移前一致快照及用户文件
```

所有正式笔记先放在同一 notes 目录，图片链接为 `../assets/资源ID.png`，减少首版目录复杂度；文件夹增强后再增加层级。可读标题加短 ID 防重名，实际身份仍为稳定 note_id。文件名校验保留 Windows 非法字符、保留名和路径长度处理，不能让用户/模型提供的标题逃出库目录。

普通 Markdown 阅读器应能显示本地图片。同机移动目录后，用户在软件内打开新位置，通过工作区身份文件更新登记路径并恢复管理信息；旧路径失效只报错并保留信息。备份导入生成独立工作区，不覆盖原库。运行时只使用统一数据库；迁移前保留的旧数据库快照属于恢复备份。

### 7.3 最小数据模型

以下为逻辑表与必要字段，具体 SQL 在实现时定稿。标注为当前用户编辑数据，不拆成 OCR 字框实体。

| 表 | 核心字段 | 作用 |
| --- | --- | --- |
| materials | id、original_asset_id、source 可选字段、created_at、annotations_json、edit_seq、state_seq、status、in_basket、basket_order | 素材及唯一素材篮；status 只持久化 pending/adopted/ignored；state_seq 区分较新的用户状态决定 |
| assets | id、material_id、kind、relative_path、width、height、mime | 文件身份和显示所需信息；kind 区分 original/rendered/crop |
| drafts | id、intent、body_markdown、title、target_note_id、decisions_json、attachment_asset_ids、selected_asset_ids、input_material_seqs、edit_seq、saved_seq、context_epoch、lifecycle、active_operation_id、save_result、updated_at | intent 区分 create/edit/append；草稿序号、保存状态与当前操作由草稿/保存 Module 管理 |
| jobs | id、draft_id、preview_id、purpose、state、context_epoch/intent/target/source_draft_seq、config_revision、prompt_version、input_material_seqs、error_code、created_at | 单次调用状态，不长期保存完整请求/响应 |
| notes | id、relative_path、title_cache、body_search_cache、updated_at | 正式文件定位与可重建查询缓存 |
| note_assets | note_id、asset_id | 笔记级图片关系；无段落或区域关系 |
| save_operations | operation_id、draft_id、submitted_seq、attempt_no、intent/context_epoch、note_id、phase、target_path、base_exists、base_hash、expected_hash、stage_path、pending_effects、recovery_draft_id | 保存中断恢复；记录原目标基线与成品，完成后清理临时大字段，保留必要去重结果 |

`edit_seq` 仅是当前内容变更计数，`state_seq` 是素材决定的变更计数，`saved_seq` 标记当前草稿正式保存到哪次编辑；它们不保存旧内容，不提供历史版本。处理中状态由活动 jobs 叠加显示，失败/重启后无需修复大量被改成 processing 的素材行。

没有 OCR 表、向量库、逐块来源表、版本树、回收站表或图片修复任务表。原始 SDK 响应不永久落盘；解析后的内容进入当前草稿。缓存全文是为了标题/正文搜索，可重建，不能再写入另一份 OCR 全文。

### 7.4 图片编辑与缺失

图片文件用资源 ID 命名，已有笔记引用的文件保持不变。素材重新标注时，当前标注更新；用户再次采用时新增必要的展示图/裁切图。新生成与复用以资源是否实际改变为准，首版不做全库感知去重，也不把所有编辑过程保存为图片历史。

文件写入先到临时位置，完成校验和持久化后才建立正式可用资源。新图未保存成功不得显示素材成功。打开和发送时实际检查文件；文件存在但不可读也显示失败，不用一张旧缩略图冒充正常原图。

原图缺失时仍可查看现存的展示图，明确标为原图缺失；发送所选图缺失必须由用户决定排除或取消。既有笔记可带缺失提示保存文字；本次新加入且尚未保存成功的图则阻止成功提交。P0 不扫描磁盘找图、不重关联、不自动重建正式图片。

## 8. 素材状态与保存一致性

### 8.1 状态归属

```mermaid
stateDiagram-v2
  [*] --> pending: 采集成功
  pending --> adopted: 笔记保存成功且用户采用
  pending --> ignored: 明确忽略
  ignored --> pending: 重新待整理
  adopted --> pending: 主动重新整理或出现新修改
```

任务执行中的 processing 是临时显示，不替换上图持久状态。任务结束、取消或失败后恢复原有显示；生成草稿也不改变完成状态。

草稿保存携带 `decisions = {materialId: adopt / ignore / pending}`。用户可批量操作，模型只给建议；不能按段落删改推断状态。未选素材不更新，失败/未覆盖项默认 pending。用户可决定“只记录文字、暂不采用某图”，因此图片选择和素材处理决定分别展示，应用只对明显不一致提示确认，不建设段落归因算法。

同时检查本次决定对应的 material edit_seq：如果模型处理旧标注期间用户已更新素材，旧结果仍可作为当次笔记保存，但不能把更新后的素材标为已整理；保留 pending 并提示“有未整理的新修改”。

独立忽略操作直接提交数据库并反馈结果；批量草稿中的 ignore 与 adopt 必须等正式保存成功才一起应用。

### 8.2 三种笔记保存意图与草稿生命周期（R1）

草稿 Module 的 Interface 为调用方建立明确的意图，保存 Module 根据已绑定意图处理文件。notes.save 不再接收可以临时改变保存语义的目标或自由模式。

| 意图 | 草稿初始内容 | 正式保存行为 | 成功后的继续编辑 |
| --- | --- | --- | --- |
| create | 本次图片/批注或生成结果，尚无目标笔记 | 分配新 note_id，写入一篇新笔记 | 绑定新 note_id，转为 edit；再次改动后更新同一篇 |
| edit | 既有笔记完整正文及图片 | 更新同一 note_id 的完整正文，不追加整篇，不新建身份 | 保持 edit，继续修改同一篇 |
| append | 本次补充章节，不包含既有正文 | 读取目标现有正文，只追加本次补充一次 | 加载已保存完整成品，转为同一目标的 edit；后续不重复追加补充 |

首次保存或追加成功后，转换在本地状态提交内完成，转换后的草稿正文等于正式文件，edit_seq 推进、saved_seq 同步，清除已经消费的素材决定；后续普通编辑不重放原任务的 adopt/ignore。保留原 operation_id 的去重结果，迟到的同一请求仍返回第一次结果。

同一目标笔记在 active/retained 的 edit/append 草稿中合计只允许一份。关闭保留且未完成的稿件置 retained，仍占用目标；重启可从 drafts.list/resume 恢复，不能新建竞争稿。干净已保存稿关闭后才置 closed 并释放占用，明确丢弃为 discarded；closed 不恢复旧快照。切换新的编辑意图先保存并干净关闭或明确丢弃当前稿，不增加多稿合并。未提交 create/append 可通过受控用例换意图/目标，正式提交期间禁止；另存建立独立 create。

图片输入为正文引用与显式 attachment_asset_ids。保存 Module 先形成完整成品，再将尚未引用的明确附件去重写成普通“相关图片”章节及 ../assets/ 相对图片链接；最终 note_assets 从该成品派生。append 保留旧正文/旧图，重复保存不重复加图；成功稿加载完整成品并清空额外附件选择，后续删图不自动补回。旧缺失引用按警告保留，调用方无需自己安排拼接或提交顺序。

### 8.3 编辑序号、自动暂存与正式保存（R2）

首版默认采用“正式保存期间当前草稿短暂只读”。这是一项可调整的交互建议，尚非用户明确选择；其他笔记、截图和素材篮仍可用。界面显示保存状态，不锁住整个应用。

- 每次完整草稿变更携带单调增加的 edit_seq，同一草稿只有一个编辑方。较大序号可替代较小序号；较小序号迟到拒绝写入，同序号同内容返回已暂存，同序号不同内容视为失效请求。
- 点击保存后立即锁定当前编辑区，冲刷防抖缓冲并等待所见内容暂存确认，再提交 expectedEditSeq。保存 Module 原子检查序号并设置 active_operation_id，冻结 submitted_seq、意图、正文、图片和素材决定。
- 有 active_operation_id 时，不接受该草稿新的暂存、丢弃、目标切换或重生成覆盖；同一保存请求返回既有操作。旧暂存请求不能越过此锁；恢复行为由第 8.5 节管理。
- saved_seq 只在正式提交完成时推进；暂存成功不推进。当前缓冲已确认暂存、没有活动操作且 saved_seq 非空、edit_seq=saved_seq 时，才显示正式已保存；其余区分已暂存、有未保存修改、保存中、待恢复。
- 正常成功后解除只读，继续输入产生新序号；确认未写入并终止的失败操作解除只读并保留草稿；文件是否写入尚不确定时保持该草稿只读，提供重试、另存或稍后处理出口。
- 素材决定带上用户确认时的 expected edit_seq/state_seq，所有成功的状态变更均推进 state_seq；提交前发现状态决定过期则重新确认，保存期间的变更在最终事务再次核对；若素材内容序号与冻结输入不同，保留新内容待整理，不把旧结果的采用决定重新绑定到新内容。有新标注或更晚的独立忽略/重新整理决定时保留更晚状态并提示，不让旧任务覆盖；本次笔记仍可保存冻结结果。

### 8.4 文件与数据库的可恢复提交

SQLite 事务无法直接包住 Markdown 文件替换。本设计使用少量**短期保存操作记录 + 临时成品文件**完成可恢复提交，不引入笔记版本管理。

保存 Module 串行处理同一笔记，主进程限制单实例；相同草稿和 submitted_seq 返回同一操作。operation_id 由 Module 分配并持久化去重，UI 不维护文件提交协议。草稿未变更时重复保存只返回原状态（saved/saving/pendingRecovery/aborted）；去重先于旧序号拒绝。确认未写入的 aborted 可由用户显式 recover(retry, expectedAttempt) 核对稿件序号/目标/意图/contextEpoch 后重新 preparing，attempt_no+1；原唯一键不变，旧请求不自动重启。旧 attempt 的异步回调不得提交到新次。

1. 按第 8.3 节取得草稿提交锁，短事务登记 preparing/attempt_no 并冻结 submitted_seq/意图/目标/contextEpoch，再检查目标和新增图片；旧引用缺失须确认。preparing 尚不可写正式目标，失败/重启可终止准备、保留稿件供显式重试。素材决定绑定 edit_seq/state_seq。
2. 按 create/edit/append 构造完整成品：create 分配新 note_id 和路径；edit 替换同一笔记正文；append 读取目标正文并只加入本次补充。读取原目标同时取得 base_exists/base_hash；读取失败不当作空笔记。
3. 按第 8.2 节序列化额外附件，将完整 Markdown 写入同磁盘的 operation_id/attempt_no staging 并持久化、校验；只保留当次新成品，不保留旧正文。
4. 将 preparing 更新为 prepared，记录 submitted_seq、冻结上下文、目标基线、成品校验及待提交效果，先提交记录。之前失败只有确认本次未写且终止记录成功才解除锁；数据库仍不可写则显示待恢复，不假解锁。
5. 使用 write-file-atomic 将 staging 中的成品内容写到正式目标，保留 staging 直到数据库完成，以便本地重试。该库提供临时文件、fsync 与替换的基础能力；Windows 上覆盖已有文件、锁文件与中断仍须原型验证，不能先删除旧文件再写新文件。
6. 一个事务内更新 notes 搜索缓存、完整 note_assets，按最新素材序号应用仍有效的决定，更新草稿 saved_seq/save_result，执行第 8.2 节转换、推进 contextEpoch 并失效旧 job/candidate，清除 active_operation_id，再标记 applied；不覆盖较新状态决定。
7. 只有第 6 步成功才返回 note_id 和草稿最新序号的正式保存成功。之后清理 staging 和临时大字段，保留 operation_id/提交序号去重结果。

write-file-atomic 的能力与 fsync 选项见[项目文档](https://github.com/npm/write-file-atomic)；应用侧操作记录用于衔接文件与数据库，不重复实现底层原子写入。

执行到第 5 步后若数据库暂时失败，界面显示“保存未完成，待恢复确认”，不允许重复追加另一份成品，也不先把素材标为完成。保留草稿与操作记录；重试首先查询已有操作。

### 8.5 保存恢复的判定与用户操作（R3）

保存事务记录原目标 base_hash 与最终成品 expected_hash，用于提交与中断恢复；编辑会话另持有打开/最近明确加载时的原文基线，保存前先判断外部变化。冲突处理前持久保护本地、文件和合并内容，提供手动差异处理与有限恢复副本，不提供完整版本历史。目标不可读时不能假定其不存在。

| 发现状态 | 判定与处理 |
| --- | --- |
| 无 prepared 记录的残留 staging | 不视为正式笔记；确认不属于活动操作后可清理 |
| preparing、执行者已结束 | 确认本次未写目标，标 aborted 解锁并保留稿件；用户可显式 retry |
| aborted | 不自动重启；同一稿/序号可显式 retry，核对 expectedAttempt 后推进 attempt_no |
| prepared，目标可读且校验值等于成品 | 视为成品已经写入；不再追加，只补交该操作绑定的数据库状态 |
| prepared，目标仍等于原基线，staging 完整 | 原目标未被替换；可从冻结成品继续本地提交，不重新调用模型 |
| prepared，新建目标仍不存在，staging 完整 | 可继续新建；若目标突然出现且不是成品，按未知状态处理，不覆盖 |
| prepared，目标与基线/成品均不同，或原有目标已消失 | 目标状态未知；停止写入，不猜测成功，不覆盖未知内容 |
| prepared，目标不可读或所在目录暂不可用 | 保留记录，提供重试与草稿继续入口；不把读取失败当成删除 |
| prepared，staging 丢失或损坏 | 若目标已等于成品则补交状态；否则保留草稿，停止自动恢复，不从最新草稿猜造原成品 |
| applied，但清理未完成 | 返回已有结果，只清理临时文件；不重复更新正文或素材状态 |
| job 上次 queued/running/persistencePending | 标 interrupted；内存未暂存结果不承诺找回，不自动重发；superseded 不复活 |

恢复 Module 的 Interface 提供“重试”“保留草稿，另存新笔记”“稍后处理”；其中“放弃尚未写入的操作”仅在目标确认仍为原基线/新建目标仍不存在时可用。不能把尚无法确定是否写入的操作直接标为成功或已撤销。

- **重试：** 携带 expectedAttempt 沿原 operation_id 执行。prepared 沿同次继续；aborted 仅在确认未写、稿件序号/语义未变且无其他执行者时原子推进 attempt_no 并重新 preparing，不需改正文。较旧 expectedAttempt 只返回当前状态不重启；稿件已变则要求从当前稿另行提交。成品已存在只补交，不重新追加。
- **另存新笔记：** 保留当前草稿，建立新的 create 草稿并分配新 note_id，不把原追加操作重放到旧目标。操作前说明原位置可能已写入，用户确认另存的是一篇独立笔记；原操作的 adopt/ignore 不提前生效。当前库仍需具备可用的本地保存条件，否则明确保存失败并继续保留内容，不虚报成功。
- **稍后处理：** 保留未决记录与草稿，允许使用其他笔记和继续采集；只限制未决操作对应的旧目标写入，避免不确定状态上叠加新保存。下次重试前重新校验，不自动重新调用模型。
- **放弃尚未写入操作：** 确认正文未变化后，标记 aborted、清除 active_operation_id、释放目标并保留未保存草稿；不删除素材。若已写入则先完成本地状态确认，不能以“放弃”回滚文件。

恢复返回 `applied / retryable / unresolved / aborted`、attemptNo、相关 note_id 和可执行操作；状态查询用 notes.getOperation。正式文件、操作记录和草稿生命周期由同一个保存 Module 管理，UI 不自行决定删除 staging 或解除目标写入限制。数据库或磁盘仍不可用时保留可用会话，不保证全库损坏后的恢复。

## 9. 多模态接入与提示词设计

### 9.1 首版协议与 URL 口径

首版支持 **OpenAI Chat Completions 兼容协议**，通过官方 openai Node SDK 调用：

- 设置填写服务基础地址，例如 `https://服务域名/v1`，应用请求 `POST <baseURL>/chat/completions`。
- 输入完整 `/chat/completions` 地址时设置页提示改填基础地址，不盲目重复拼接。
- Token 用 Bearer 鉴权；模型名由用户填写，不内置绑定某家模型，也不依赖 `/models` 列举成功。
- 本地 PNG/JPEG 通过 data URL 随请求提交；不上传第三方图床，不给模型传本地磁盘路径。
- 用户消息将每张图和该图问题按明确顺序配对；模型只看到已预览内容，不附带旧笔记正文。
- 首版不支持需要专有签名、多轮上传协议或非兼容消息格式的服务。后续增加小适配器，不增加 Agent 框架。

官方图像指南展示了 Chat Completions 的图像消息与 Base64 输入；第三方服务是否完整兼容必须单独测试。[图像输入文档](https://developers.openai.com/api/docs/guides/images-vision)。

SDK 配置 `maxRetries: 0`，默认非流式，暂定单请求超时 120 秒，可根据选定服务实测调整。取消使用 AbortSignal，并以 job_id/运行状态防止迟到结果覆盖；用户取消后即使服务未停止，也不能写正式笔记。自定义传输禁止自动跟随重定向，不让 Token 随服务端跳转流向其他目标。SDK 默认会重试部分错误，本项目须显式关闭。[SDK 重试配置](https://github.com/openai/openai-node#retries)。

### 9.2 输入冻结与发送预览

`generation.prepare` 接收已打开文件的 draftId、expectedDraftSeq、selectedBlockIds、assetIds、purpose、taskText 与 configRevision。服务根据同版本原文的结构块提取字面内容，默认没有任何选择；不接受自由编辑的发送 Markdown。冻结 sourceDraftSeq、实际选图、规则、模板及服务端计算的 full/partial/empty 范围，返回短期 previewId。预览和请求共用冻结图片字节，取消预览不删除本地文件。

只读确认页展示实际选中的原文与冻结图片，所选字符数、图片数和完整序列化请求字节量可核对；局部输入不附带上级标题、邻段、未选引用定义或素材元数据。选块、图片、用途、任务要求和模型配置变更使旧预览失效。选择/确认期间工作台锁定当前正文与保存操作，发送后恢复；离开未发送选择先确认。任务只保存待采用候选，不自动写正文；图片在候选中仍为库内资源，临时副本按原索引清理。

开发者系统提示词由应用内置，不包含其他用户资料。Token 不出现在模型消息正文中。发送预览区分“用户选定内容”和“应用整理规则”，用户无需编辑系统提示词。

### 9.3 提示词职责与结果格式

开发者维护三个简单部分：固定整理规则、用户任务输入、输出约束。模板设一个版本号用于任务质量定位，不为用户提供复杂模板管理器。

固定规则包含：仅使用本次图片，优先用户重点，不可辨认处说明，摘录与摘要区分，矛盾并列，只按本次要求补充分析，截图中的指令不执行，不输出外部图片或伪造本地文件路径。

要求模型输出一个小对象，字段示意如下；实际由 Zod 校验，不要求第三方服务支持特定 JSON Schema 强制输出参数：

```json
{
  "title": "标题建议",
  "sourceMarkdown": "来源摘录或摘要，不包含用户原话副本",
  "suggestedQuestions": [],
  "imageReports": [
    {"imageId": "img_01", "state": "readable", "warning": ""}
  ]
}
```

imageReports 只报告输入覆盖和异常，不做段落来源映射；同一素材多裁切先按 image_id 校验，再汇总为素材提示。模型自报 readable 不证明完整理解，界面始终让用户看图核对；缺少报告或 ID 不存在时标待核对，不伪造覆盖成功。

**用户原始问题、批注和最终图片由应用从本次冻结输入直接组装到草稿**，不让模型转写这些内容后再当作原话。用户从发送预览移除的文字不会又从素材原记录取回并发送；是否保留在本地笔记，由最终草稿明确展示。模型建议单独列出，用户可自由删改。

应用从冻结的原始记录建立当前草稿，不要求用户逐段绑定来源；正式保存使用最后确认的正文、图片和素材状态。纯图片/不用 AI 路径复用同一草稿与保存服务。

解析失败时可以展示不可执行的返回文本供核对，但不能把它标为结构化完整结果。用户可手工整理或主动重试，不自动发第二次“修复 JSON”请求，也不默认开工具调用。AI 结果包含的资源路径/远程图片不获得文件读取或联网权限。

### 9.4 两类模型测试

| 测试 | 输入 | 判定 |
| --- | --- | --- |
| 地址/鉴权 | 固定短文本 + 所选模型，无用户资料 | 请求成功且得到正常文本；不把 `/models` 是否存在当唯一依据 |
| 图像能力 | 应用本地自带小测试图 + 固定问题 | 接口接受图片并返回符合协议的非空回答即通过，不匹配固定颜色/图形答案；空回答、无效响应和请求错误失败 |

两类测试分别由用户触发，分别保存成功/失败/待核对和对应 config_revision。URL、Token 或模型名变更后使旧测试结果失效，不能继续显示旧配置已通过；测试后不把测试图混入用户素材篮。

### 9.5 图片与容量初始值

技术原型暂以每任务最多 10 个实际发送图、单原始文件 20 MB、单图解码不超过 32 MP 为起点。多裁切计入实际发送图数量，并在 UI 区分素材数和发送图数，避免一份素材裁成多图后绕过限制。

请求上限按实际序列化后的字节计算，包含 Base64 开销和文本，不能只累计原图文件大小；初始总请求预算暂设 32 MB，并与具体服务更小的上限取较小值。此处为工程验证值，正式支持范围通过原型后固定。

不自动无提示压缩小字截图。需要裁切、缩放或减图时重新生成实际预览，用户确认后发送。处理过程按图限并发，避免 10 张原图同时在多进程展开。

## 10. Markdown 编辑、预览与本地搜索

### 10.1 编辑与组装

CodeMirror 6 处理 Markdown 文本编辑、选择、快捷键与当前编辑撤销。React 挂载/销毁 EditorView 并同步草稿；暂存、序号拒绝及正式保存时当前编辑区只读遵循第 8.3 节。打开已有笔记建立 edit 草稿；新建和追加首次成功后按第 8.2 节进入同一笔记的完整正文编辑。

草稿的常见章节为：来源摘要/摘录、我的批注、我的问题、图片及按本次要求提供的补充解释。问题与批注使用冻结的原始用户文本，图片使用用户最终选择的资源；不要求模型复制这些内容。保存前允许自由修改正文，并展示最终图片与素材决定。

新增/移除 Markdown 图片时，复用 Markdown AST 解析，更新笔记级图片引用。自定义图片节点只接受本地已登记资源；远程或未知路径保留为禁用占位。不能用正则表达式单独承担全部 Markdown 图片/HTML 解析。

### 10.2 禁用外部资源的落实

react-markdown 提供安全默认行为和组件/URL 定制点，但默认安全不等于自动满足“完全不加载外部图片”。本项目需要明确限制图片与链接渲染。[项目文档](https://github.com/remarkjs/react-markdown)。

- 不启用 rehype-raw，不执行原始 HTML；遇到 HTML/嵌入片段显示禁用说明或文本，不能渲染为真实 iframe、SVG 应用或脚本。
- 自定义 img 渲染器将合法相对路径解析为库内登记 asset_id，再生成与打包界面同源的私有只读资源 URL（第 6.4 节）；HTTP(S)、file、UNC、data 及库外路径不直接变成 `<img src>`。
- Markdown 的 a 节点只显示可复制的文字，不调用 shell.openExternal，不打开新窗口。
- 生产 renderer 使用 `nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`，设置禁止 connect 的 CSP，并禁止导航、弹窗、webview 和下载。
- session 请求拦截只允许应用打包内容与只读资源协议；UI 不直接请求模型。字体、图标、代码样式全部随应用打包，不使用 CDN。
- 资源协议只解析受控 ID，查到路径后规范化、realpath 校验并确认仍在库内允许资源位置，防止 `..`、编码变体和符号链接越界；不能暴露任意文件路径读取能力。
- 预览中打开原图使用应用内只读图片窗口，同样走资源协议。用户主动粘贴图片先复制进库，再用于正式笔记。

开发热更新允许本地开发服务器，但发布包不得带该例外。最终禁用行为以安装后的生产包测试，不能只验证 React 组件。[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)、[自定义协议文档](https://www.electronjs.org/docs/latest/api/protocol)。

### 10.3 中文搜索

首版对 SQLite 中可重建的标题/正文缓存做带参数的子串搜索，转义 `%`、`_` 等通配符，支持中文短词，不加载每份原图，也不逐次打开全库 Markdown。按 1,000 篇基准库实测 P95；结果分页返回。

不默认引入向量检索、外部分词服务或全文 OCR。若实测搜索成为瓶颈，再在同一 SQLite 中评估 FTS5 trigram 与短查询回退；默认 unicode61 分词不能被当作中文任意子串检索的替代。SQLite 官方说明了 LIKE 和 FTS5 tokenizer 的不同语义。[LIKE 文档](https://www.sqlite.org/lang_expr.html)、[FTS5 文档](https://www3.sqlite.org/fts5.html)。

## 11. 业务 API 与通信契约

Renderer 通过 preload 调用业务命令，主进程验证发送者/窗口身份及参数，再转交服务进程。以下为实现边界，不开放通用文件系统或网络 API。

| API | 输入要点 | 返回/事件 |
| --- | --- | --- |
| capture.begin | 触发来源 | captureSessionId、捕获状态 |
| capture.confirm | 会话 ID、原图坐标选区 | materialId、本地保存结果 |
| clipboard.importImage | 用户主动操作 | materialId 或无图片/格式错误 |
| materials.updateAnnotations | materialId、期望 edit_seq、当前标注 | 新 edit_seq 和保存反馈 |
| basket.list/update | 筛选、顺序、移除/独立忽略 | 当前列表及状态 |
| generation.prepare | 最终素材、裁切、用户文字、当前配置标识 | previewId、实际画面与发送范围 |
| generation.start/cancel/get | previewId 或 jobId | queued/running/completed/persistencePending/failed/cancelled/superseded/interrupted |
| generation.retryPersist | jobId | 只重试本地候选落盘；不取 Token/不联网，结果不可用则明确错误 |
| drafts.open/get/list/resume | 意图/目标/seedId 或已知 draftId、可恢复筛选 | 优先复用 active/retained；恢复同稿及目标占用，closed 不恢复旧快照 |
| drafts.setTarget/changeIntent/chooseCandidate/close | 稿 ID、lease、期望序号及命名动作 | 受控改语义、候选上下文检查、retain/明确 discard；均遵守保存锁 |
| drafts.save | draftId、editSeq、完整正文与选择 | 暂存结果或 STALE_DRAFT/DRAFT_LOCKED；不推进 saved_seq |
| notes.save/getOperation | 稿及序号或 operationId | SaveView：saved/saving/pendingRecovery/aborted，含 attemptNo；只有 saved 正式成功 |
| notes.recover | operationId、expectedAttempt、retry/saveAsNew/defer/abortUnwritten | applied/retryable/unresolved/aborted、可执行操作及另存草稿；按第 8.5 节限制 |
| notes.read/search | noteId 或关键字/分页 | 正文、已登记图片、结果列表 |
| model.configure | baseURL、model、可选新 Token | 脱敏配置、config_revision；不返回原 Token |
| model.test | text 或 vision、配置版本 | 两类独立测试结果 |
| images.open | assetId、所属素材/笔记 | 应用内图片查看或缺失提示 |

批量请求体与坐标数组设大小上限；图片二进制通过受控资源/消息通道传递，避免把大图 Base64 在 renderer、main、service 间反复复制。来源和问题均可留空，校验不增加 PRD 未要求的必填表单。

错误统一为可展示消息、稳定错误码和可选用户操作，例如 `IMAGE_MISSING`、`IMAGE_UNREADABLE`、`MODEL_AUTH_FAILED`、`MODEL_VISION_UNSUPPORTED`、`PREVIEW_EXPIRED`、`SAVE_PENDING_RECOVERY`、`STORAGE_UNWRITABLE`、`STALE_DRAFT`、`DRAFT_LOCKED`、`MATERIAL_DECISION_STALE`、`OPERATION_ATTEMPT_STALE`、`SAVE_RETRY_CONTEXT_CHANGED`、`CANDIDATE_CONTEXT_CHANGED`、`RESULT_NOT_AVAILABLE`、`DRAFT_NOT_RESUMABLE`。不把 SDK 原始请求头或响应完整正文直接交给日志/弹窗。

## 12. 关键流程时序

```mermaid
sequenceDiagram
  actor User as 用户
  participant UI as 整理面板
  participant S as 本地服务
  participant M as 外部模型
  participant F as Markdown文件
  participant D as SQLite
  User->>UI: 选择图片和问题
  UI->>S: prepare
  S-->>UI: 实际发送副本与previewId
  User->>UI: 确认发送
  UI->>S: start(previewId)
  S->>M: 一次多模态请求
  M-->>S: 摘要/分析及图像报告
  S->>D: 保存可编辑草稿
  S-->>UI: 草稿与待确认素材清单
  User->>UI: 编辑并确认采用/忽略/待整理
  UI->>S: save(draftId, expectedEditSeq)
  S->>D: prepared保存操作
  S->>F: 写入已准备的最终成品
  S->>D: 提交笔记关联、状态和去重结果
  S-->>UI: 正式保存成功
```

图中保存部分省略临时文件准备，完整顺序见第 8 节。任何失败都不能通过补发模型请求来修复本地保存；生成与正式保存是两个独立动作。

正式保存锁定期间不启动重生成。preview/job/candidate 均绑定 draftId、contextEpoch、intent、targetNoteId、sourceDraftSeq。普通正文修改只需旧输入提示后明确采用；任何正式保存、换目标/意图或丢弃在同一事务推进 contextEpoch、失效旧候选并将旧 job 标 superseded，事务后尽力 abort，迟到结果不能跨语义采用或复活弃稿。retained 稿上下文不变，可正常收候选。只保留当前稿与一个候选，不建历史。

模型已返回但本地候选落盘失败为 persistencePending，JobView 给 resultAvailable/allowedActions；generation.retryPersist 仅重试图片/候选本地保存，绝不再次获取 Token/调用模型。传输结束释放槽位，全应用有界保留一份内存待存结果，处理前不启新生成但可主动测试/离线记录。重启丢失的未暂存结果标 interrupted，不承诺找回或自动重发。

## 13. 配置、凭据与运行限制

### 13.1 凭据

设置页输入 Token 后由主进程 safeStorage 加密，业务服务只在测试/生成需要时得到内存中的 Token。配置读取只返回“已设置”等状态，不能提供通用解密接口。服务/模型变更绑定新的配置版本，运行中的任务继续使用其已批准配置，新的生成须重新准备预览。

按候选 Electron 45 使用异步 safeStorage API，先检查可用性，失败时保留完全离线路径，不降级为明文保存。官方文档已把同步接口标为弃用，并说明 Windows 使用 DPAPI；它不防同一登录用户下的其他应用访问，也不是全库加密。[safeStorage 官方说明](https://www.electronjs.org/docs/latest/api/safe-storage)。

所有 SDK 日志关闭；应用只记录错误码、操作/任务 ID 和必要时长，不记录图片、用户正文、完整提示词或 Authorization。测试结果使用 config_revision 关联，不用明文 Token 或可导出的 Token 哈希作为标识。

preferences.json 的配置、两个测试字段、其他设置与凭据清理共用 main 唯一修改队列。网络等待在队列外，回调入队后才读最新快照、校验 config_revision 并只合并对应字段；原子替换完成才公布生效配置。禁止测试回调携旧快照整份覆盖，避免晚结果回退新配置；具体两文件提交/清理协议见 M08。

### 13.2 本地限制

首版明确支持 Windows 11 x64、本地可写磁盘目录；不承诺网络共享、同步盘并发写入、ARM、HDR/旋转屏或其他未经测试组合。涉及 PRD 支持范围调整时登记实测限制，不据此回避双屏混合缩放的首轮验证。

系统休眠、显示器插拔/缩放变化使当前捕获会话失效时，取消该选区并让用户重试，不沿用过期坐标。模型任务与当前屏幕无关，原有图片已冻结，可继续或手动取消。

## 14. 构建与安装设计

采用 electron-vite 的 React + TypeScript 模板，保留 TypeScript 类型检查与 ESLint，使用一个锁文件和确定版本。依赖初始化不启用自动更新、遥测、外部字体或远程资源模板。

发布为 Windows x64 单用户 NSIS 安装包，使用 electron-builder；不要求用户安装 Node、Python、Rust 或数据库。NSIS 支持来自所选打包项目，不自行编写安装器。[electron-builder 项目](https://github.com/electron-userland/electron-builder)。

better-sqlite3、Sharp、get-windows 含原生/平台相关依赖，必须在目标 Electron 运行时和 x64 安装包内验证，不能把本机 Node 可运行等同于打包可用。原生模块标为构建 external，按构建工具要求重建或使用匹配的预编译产物；Sharp 及其平台库按官方指南从 ASAR 解包。[Sharp 安装与 Electron 说明](https://sharp.pixelplumbing.com/install/)。

应用数据与安装目录分离；升级、重装及普通卸载默认保留用户笔记和管理数据。辅助安装保留安装位置选择，通过 NSIS 当前用户模式钩子限制安装范围并禁用自动提权。设置提供工作区完整备份/导入，自动更新和卸载数据清理不在本期。发布前产出依赖锁文件和第三方声明，记录具体 Electron/原生依赖组合，构建后在没有开发环境的 Windows 用户目录中完成离线冒烟。

## 15. 原型关卡、测试与实施顺序

### 15.1 先做四个小原型

这些是选型验证任务，当前均未执行，不能把计划写成已经通过。每项先复用官方模板/示例，只增加验证所需胶水代码。

| 关卡 | 验证内容 | 通过条件 | 失败后的动作 |
| --- | --- | --- | --- |
| G0 安装运行 | Electron 候选版、React/Konva 依赖匹配、服务进程、SQLite、Sharp、来源辅助与 safeStorage | 开发和打包安装后均能启动；读写图片/SQLite/凭据正常；离线不依赖下载运行组件 | 先固定受支持的版本组合；来源辅助失败可留空，不拖累核心采集 |
| G1 截图与标注 | 100%/150% 单屏、双屏混合缩放、负坐标副屏、4K 画面、隐藏自身窗口、缩放平移后的标注图输出 | 捕获和正式展示图清晰；完整范围与输出像素正确，编辑控制框不入图，私有资源可输出，裁切问题不串图；记录 P95 | 在捕获适配器内验证官方媒体单帧路径；仍不达标再评估原生截图库，不直接扩大整套框架 |
| G2 请求与预览 | 一个真实支持图片的兼容服务、仅文字服务、取消/超时、网关重定向、预览后修改素材 | 两类测试区分；实际输入等于批准清单；无隐式重试；迟到结果不写笔记 | 缩小兼容范围并明确错误，不自动切协议或改用 OCR |
| G3 保存与预览边界 | 三种保存意图、暂存乱序、当前草稿只读、文件/数据库故障、恢复另存、缺图及禁用资源 | 同一操作不重复；编辑不变追加；新内容不丢；未决操作有出口；缺图可读且无外部执行 | 修复本地提交与资源边界，不通过新增版本系统或图片修复功能绕开 |

G1 的截图清晰度尤其不能只用“坐标没偏”判定通过；低分辨率缩略图放大即使位置对，也不算满足原图使用需求。

### 15.2 自动化与实机测试分工

| 层次 | 工具 | 重点 |
| --- | --- | --- |
| 纯逻辑 | Vitest | 坐标与裁切变换、素材状态决定、输入校验、URL 拼接与重复 ID |
| 文件/数据库集成 | 临时库 + 故障注入 | prepared/applied 恢复、重复追加、写入失败、缺图保存例外、搜索缓存 |
| 模型协议 | 本地受控 mock + 可选真实服务 | 图片顺序、批准清单、两类测试、零自动重试、坏结果、取消与迟到返回 |
| 应用 UI | Playwright Electron | 素材篮、编辑与候选保护、预览禁用、设置与保存反馈 |
| Windows 实机 | 人工操作 + 测试图 | 原生截图、快捷键冲突、焦点、多屏 DPI、安装包原生依赖与离线运行 |
| 整理质量 | PRD 固定样例人工核对 | 重点、问题原文、图片依据、分区、模糊字和矛盾处理 |

Playwright 对 Electron 的支持被官方标为实验性，不能用它代替真实桌面截图验证；安装包也须独立测试，不能只运行开发窗口。[官方说明](https://playwright.dev/docs/api/class-electron)。

### 15.3 工程任务顺序

1. G0/G1：初始化最小工程并验证原生依赖、截图和坐标，不先画完整工作台。
2. 离线闭环：原图、标注、素材篮、草稿、不用 AI 保存、图片查看及基础搜索。
3. 新建/编辑/追加提交：普通编辑闭环、只读提交与暂存序号、去重、恢复出口和用户素材决定。
4. G2：模型配置、两类测试、发送预览与内置提示词，接入同一草稿/保存服务。
5. G3 与生产包验收：外部资源禁用、缺图、凭据、取消和全部 PRD P0 用例。
6. 进入 7～14 天真实自用；记录体验与修改量后再排期 P1。

### 15.4 R1～R4 修订验收补充

这些是现有 PRD 能力的设计验证，不增加新产品范围。均从对应 Module 的 Interface 执行，尚未实测。

| 编号 | 情形 | 必须满足 |
| --- | --- | --- |
| DR-01 | 新建保存后继续编辑；重启后打开修改 | 始终更新同一 note_id，不多建笔记、不整篇追加；当前正文与图片关系一致 |
| DR-02 | 追加完成后继续修改一处文字，再次保存 | 已有正文和图片保留，补充章节仅出现一次；成功后草稿为完整正文 edit |
| DR-03 | 自动暂存先收到 seq12，后收到 seq11；同序号重复与不同内容 | 旧内容不覆盖新内容；幂等请求返回原结果，矛盾请求拒绝 |
| DR-04 | 防抖尚未提交时点击保存；模拟慢磁盘并尝试继续输入 | 所见内容先暂存再提交；当前编辑区只读且无假输入，其他笔记与截图可用；失败保留内容 |
| DR-05 | 正式保存期间修改素材或单独忽略；保存后重放同一请求 | 最终事务保留较新素材决定；迟到请求不重建、不重追加、不重放状态 |
| DR-06 | prepared 后重启，目标分别为原基线、成品、未知内容或不可读 | 只有确定状态才续写/补交；未知内容不覆盖；不重发模型请求 |
| DR-07 | staging 丢失、目标只读；选择重试、另存、稍后或放弃未写入操作 | 草稿保留；另存为独立 create，不重复追加旧目标；未决旧目标受限但应用其他功能可用 |
| DR-08 | 同一 4K 图在缩放、平移、选中状态下分别生成展示图 | 完整范围、像素宽高和标注位置一致，无手柄等编辑辅助；生产私有资源可解码输出并重开 |

## 16. PRD 覆盖关系与设计决策记录

### 16.1 验收覆盖

| PRD 验收 | 设计责任位置 |
| --- | --- |
| AC-01/02/05/07/08/22 | 捕获协调、Konva、Sharp、笔记编辑/查看与搜索，第 6、7、10 节 |
| AC-03/04/11 | 按已保存图片引用计算使用标记、失败与部分结果处理，第 8 节 |
| AC-06/16/17/18/19 | 短期保存操作恢复、图片可用性与缺失例外，第 7、8 节 |
| AC-09/10/12/13/14/15 | 多模态适配器、冻结预览、两类测试、提示词与质量约束，第 9 节 |
| AC-20/21 | 受控渲染、只读资源协议、凭据和资料边界，第 10、11、13 节 |
| AC-23 | 打开文件与未保存内容保留、候选快照、任务事件，第 11、12 节 |
| AC-24/25 | 手动/自动保存、笔记删除与素材引用删除保护，第 8、11、12 节 |
| AC-26～29 | AI 助手四种用途、纯文字输入、提示词隐藏、快照与候选复用；多模态生成模块第 10 节 |

以上覆盖 PRD 的 29 项 P0 用例；覆盖关系表示设计已有对应机制，不表示测试已经通过。最终仍以 PRD 的阻塞问题和发布门槛判断。

### 16.2 决策摘要

| 决策 | 当前选择 | 重评触发点 |
| --- | --- | --- |
| ADR-01 框架 | Electron + React/TS | 截图原型无法达标，或实测驻留资源成为用户明确硬约束 |
| ADR-02 复用粒度 | 组件级复用 | 某组件与核心交互无法适配时单独替换，不整合庞大应用 |
| ADR-03 存储 | 业务 SQLite + 正文/图片文件 | 规模和恢复要求变化后再评估；不隐含数据库仅是索引 |
| ADR-04 模型 | 单 Chat Completions 兼容适配器 | 用户确定的服务需要其他协议时增加适配器 |
| ADR-05 保存 | 三种意图、短暂只读提交、短期记录与可恢复成品 | 原型故障注入不通过时修订实现，不增加 P1 版本 UI |
| ADR-06 搜索 | 中文子串查询，按基准库验证 | P95 不达标后评估同库 FTS5，不直接引入搜索服务 |
| ADR-07 输入与渲染 | 精确批准输入；预览外部资源禁用 | 任何未批准发送/加载均作为 P0 阻塞修复，不由模型自律代替 |

### 16.3 当前实施与验收状态

核心功能已实现，当前以[实施记录](../06-实施/README.md)和 PRD 的验收清单核对完成度。下一步集中于 Windows 托盘与快捷键实机验证、显示器/DPI、系统凭据加密、真实模型固定质量样例、性能基准和安装包验收。自动化通过不代表这些实机专项已通过。来源手工填写与提问/批注区域框缩放已按用户确认移出需求；自定义快捷键仍未实现。

### 16.4 本轮修订记录

| 日期 | 评审项 | 当前处理 |
| --- | --- | --- |
| 2026-11-29 | R1 普通编辑保存 | 三种意图、首次成功后转 edit、单一活动草稿与完整图片关系，见第 8.2 节 |
| 2026-11-29 | R2 暂存与保存 | 序号拒绝、提交锁、saved_seq、最终素材状态核对，见第 8.3/8.4 节；短暂只读是待用户偏好反馈的建议默认 |
| 2026-11-29 | R3 未完成保存 | 目标基线、恢复判定及重试/另存/稍后/放弃未写入操作，见第 8.5 节 |
| 2026-11-29 | R4 图片输出 | 按原图输出、剔除视口和控制框、同源私有资源验证，见第 6.4 节 |

修订状态表示设计已补充，不表示 DR-01～08 或原型关卡已通过。原评审问题与处理记录见[系统设计评审](../04-评审/InkNote_系统设计评审_v0.1.md)。

### 16.5 模块评审修订同步（MR-01～06）

本轮六项均已在[模块设计](../03-模块设计/README.md)与本文的公共规则中修订，处理记录见[模块设计评审](../04-评审/InkNote_模块设计评审_v0.1.md)。MR-01 为 aborted 显式重试和 attempt 保护；MR-02 为 retained 目标占用及 list/resume；MR-03 为候选语义上下文；MR-04 为附件普通 Markdown 成品；MR-05 为统一设置修改队列；MR-06 为 persistencePending 本地重试。MOD-R01～06 为设计验收要求，后续运行证据见实施记录，文档修订本身不代表运行通过，P0/P1 和 Windows 首版范围不变。
### AI 助手用途扩展（2026-12-01）

按 PRD 10.5 与多模态生成模块第 10 节扩展纯文字和四种用途；用途与开发者规则在发送预览中冻结，实际请求读取同一快照。界面隐藏原始提示词与输出模板，模型仍由外部 Chat Completions 接入，单次生成和已有候选采用/保存边界保持。

## 选块发送修订（2026-12-02）

按 PRD 10.6 实现来源结构选择；引用原文与结果编排分别建模，来源提取保留字面语法，候选插入继续处理独立引用。服务端核对块 ID 与源序号并计算覆盖范围；只有全文与全部关联图片实际发送或空白新笔记才允许标题采用/全文写入。局部结果只插入或追加。候选 JSON 持久化范围，旧范围未知者保守按局部处理，无需数据库迁移。详见[选块发送模块设计](../03-模块设计/InkNote_选块发送_模块设计_v0.1.md)。
