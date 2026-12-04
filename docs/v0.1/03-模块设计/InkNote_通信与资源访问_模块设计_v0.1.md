# InkNote 通信与资源访问模块设计 v0.1

2026-12-04 增补：本 Module 的外部编辑、发送预览、编辑基线、存储迁移和通知规则按[外部文件同步与冲突处理](InkNote_外部文件同步与冲突处理_设计与实施计划_v0.1.md)及对应实施记录执行，覆盖旧稿的外部编辑后置限制。

编号 M09。依据：系统设计第 4、6.4、10.2、11、13 节；PRD 第 11.2 节、PRIV-01、AC-20/21。公共消息约定见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 同步 MR-01/02/03/06 的命令授权与恢复契约；生产包 CSP、协议与进程故障待 G0/G3 验证。

## 1. 职责与复用

将 renderer 限制在明确业务 Interface 内，隐藏 Electron IPC/MessagePort、服务生命周期和本地资源路径；使正常本地图片可用而外部资源不能被加载/执行。复用 Electron preload/contextBridge、进程通信、protocol、session、窗口安全设置，以及 react-markdown/remark-gfm 和 Markdown AST。

不是通用 RPC、文件服务器或网络代理。只读图片、复制文字、业务命令均使用专用操作；不开放任意 FS、shell、SQL、fetch、ipcRenderer 或解密 Interface。

### 工作区更换（2026-11-30）

工作台通过已授权的 chooseLibrary 打开原生文件夹选择。M05 先冲刷标注、等待编排/保存并保存未保存笔记；未完成保存恢复或保存失败时不更换。main 保留旧服务并启动候选服务，候选就绪且目录设置保存后才替换 epoch、撤销旧资源能力并停止旧服务。失败销毁候选；已触及目录设置时回写原路径。同一真实目录不重复启动，启动尝试编号阻止迟到启动覆盖较新选择。截图活动与目录选择互斥，快捷键亦受约束。

RuntimeState 增加可选 libraryPath 和 workspaceChanged。明确切换成功时 M05 重建工作台，清空旧标签、搜索与暂存界面状态，再加载新库；意外服务重启仍沿用 stale 保护。取消和打开失败不重建原工作台。此入口打开另一个文件夹，不复制或迁移原笔记库。

## 2. 通信与授权

renderer → preload → main 校验 → utilityProcess。main/服务间使用内部消息通道；无 HTTP 监听端口。preload 以固定方法暴露 M01～M08 已定义命令和固定事件订阅，不能暴露 `invoke(channel, ...args)`。

| 窗口角色 | 允许的主要行为 | 额外约束 |
| --- | --- | --- |
| workbench | 素材/篮、草稿列表/恢复、生成/本地暂存重试、笔记保存/恢复、配置 | 编辑/恢复写入需所有权，保存绑定稿序号，恢复动作绑定 expectedAttempt |
| capture | 当前会话选区、当前素材标注/加入篮内/转草稿 | 会话与 materialId 由 main 绑定，不允许改其他素材 |
| imageViewer | 授权 assetId 读取、关闭、显示缺失 | 无模型/配置/保存命令 |
| 输出任务上下文 | 读取 ticket 指定图、提交编码结果 | 绑定窗口、ticket、尺寸、epoch，只能完成一次 |

授权不能只看 URL 或 payload 中自报 role。main 检查 webContents、顶层 frame、实际窗口角色、session 和当前 capability；子 frame/未知窗口拒绝。Zod 同时校验 payload 类型、字符串/数组/二进制预算、ID 和有限数字。service 进一步校验对象存在、库 epoch、业务归属和期望序号，不将 main 校验当成业务授权完成。

消息封套用 requestId 匹配；超时显示调用结果未知，禁止通用自动重放。notes.save 用 draftId/submittedSeq 查询持久结果，generation.start 用 previewId→jobId，采集使用稳定会话/import ID；其他失效写请求由用户刷新核对。事件在提交后发送，不携带敏感正文/凭据。 明确暴露 drafts.list/resume/changeIntent、notes.getOperation/recover 和 generation.retryPersist，参数/错误有各自 Schema；retryPersist 只转交本地结果处理，不暴露或调用通用网络/凭据方法。notes.save 返回 aborted 只展示显式 retry，旧消息不自动重试；恢复动作的 expectedAttempt 由服务返回，客户端不能用新 requestId 绕过。 UI 也按 operationId/attemptNo 合并响应：旧 attempt 的 aborted/错误不能覆盖新 attempt 进度，同次迟到 saving/pending 不得降级已知 applied/aborted 终态；必要时 getOperation 重读，不直接重放写命令。

## 3. 服务生命周期与断连

状态为 starting → recovering → ready → unavailable/closing。ready 前 renderer 显示库准备/恢复状态，不发送会改变数据的命令。库级故障不返回空列表伪装成功。

utilityProcess 异常退出时：main 标 unavailable、使旧 epoch/票据/预览失效、通知界面停止写入；保留本地未确认缓冲并置草稿只读。可尝试一次重新启动并执行 M07 恢复；失败后显示重试入口，不无限崩溃重启。重连发放新 epoch，重取所有权/快照，未确认缓冲必须核对数据库结果，不能未经判断自动覆盖。

M06 处理未决文件提交及 aborted 显式重试，M04 将 queued/running/persistencePending 标 interrupted 并拒绝旧结果，M05 列出 active/retained 已暂存稿；M09 不猜业务是否完成，不直接删除锁/staging。main 崩溃后的单实例重新启动也走同样流程。renderer 崩溃只释放对应 lease/ticket，其他窗口与后台任务可继续；结果持久化后重新读取。

## 4. 私有资源协议

生产界面使用同源 `app://inknote/ui/`，普通图片使用 `app://inknote/assets/<assetId>`。协议作为标准安全的应用私有 scheme 注册并在 app ready 前完成必要注册，具体 Electron 选项由 G0 验证；不允许任意 host/路径映射磁盘。

资源路由按资产 ID 查登记信息，校验请求方所属应用 session 和窗口授权，再向 M07 请求实际文件。文件真实路径须仍位于当前库允许 assets 目录；拒绝 `..`、编码变体、file/UNC、软链接越界、未知 ID 和库 epoch 不符。只读 GET/必要 HEAD，固定内容类型、禁止缓存掩盖缺失，拒绝任意 Range/路径代理能力。响应不暴露磁盘路径，decode 失败显示 unreadable。

资源读取使用 main 发放的不可猜测、可撤销 capability；图片渲染地址为 `app://inknote/assets/<assetId>?cap=<短期凭证>`，保持与 UI 同源。cap 绑定 libraryEpoch、窗口生命周期、允许资源范围及用途；路由校验 cap 与 assetId，不依赖可能缺失的 protocol 请求窗口身份或 Referer。cap 不进入 Markdown、SQLite 资源链接或日志。窗口关闭/库失效后立即撤销，过期读取须从业务 Interface 重新获取。

工作台按当前库授予读取已登记相关图的能力；capture 仅当前素材，imageViewer 仅打开时授权的资源集合，输出任务仅 ticket 指定源图。preload 获取资源凭证也检查真实窗口角色与业务 context，不能让窗口自己申请任意资源范围。该机制仍需 G0/G1 验证协议同源和窗口销毁后的失效，但不把技术验证留给调用方自行挑选授权方案。

preview 发送副本通过独立的绑定 previewId 的短期路由读取，不在 assets 中伪登记；关闭/到期立即失效。输出源图只给 ticket 授权范围。主进程不反复解码整图；实际读取/验证由服务处理，字节通过受控通道传给协议响应。缓存只用于缩略图，不能以缓存证明原图仍存在。

## 5. 受控 Markdown

1. react-markdown + remark-gfm 解析 Markdown，不启用 rehype-raw；HTML/SVG/iframe/script 等节点显示不可执行文本/禁用提示。模型输出与用户笔记使用同一策略。
2. 图片解析与 M06 共用 AST 规则：仅已登记库内相对路径可映射 assetId。HTTP(S)、file、UNC、data、未知路径、库外绝对/相对路径不转成 img.src。原文保留并显示“外部资源已禁用”或未知本地资源提示，不下载、不导入。
3. 远程/来源链接仅显示文字并提供受控复制，a 不导航、不调用 shell.openExternal；不允许 Markdown 控件打开网页、系统程序或附件。复制不触发文件读取或网络。
4. 合法本地图的点击只执行 images.open(assetId, context)，由 main 建只读图片窗口并授予必要原图/展示图 ID；缺失显示占位，重试真实读取。
5. font、图标、语法样式均随应用打包；不使用远程高亮脚本、样式或字体。CodeMirror 文本粘贴不执行 HTML；主动图片粘贴走 M01 入库。

AST 解析得到的“库内路径”还须 M07 的登记/realpath 检查；单靠字符串 startsWith 不够。正文中的 raw data URL 被禁用，不影响 M04 可信服务内部构造用于模型请求的 data URL，两者属于不同用途与权限。

## 6. renderer 与传输策略

生产所有窗口设置 nodeIntegration=false、contextIsolation=true、sandbox=true、webSecurity=true。CSP 默认拒绝外部内容，script/style/font 仅打包应用所需内容，connect-src 'none'、object-src 'none'、frame-src 'none'；img 仅当前私有同源。Konva 需要的临时 Blob 图像由受控输出流程创建，若必须允许 blob:，仅限图片用途并在 G1 验证，不放开 data/HTTP 网络来解决输出。

拒绝所有非批准导航/弹窗、webview、下载与新窗口请求；session 请求拦截只允许打包路径和私有已授权资源。渲染窗口无直接模型网络。Electron 自身权限请求默认拒绝；未来如验证媒体捕获路径，只授予该次内部捕获所需能力，不能将笔记内容变成权限请求来源。

开发 HMR 可在开发配置允许本地服务器；发布打包必须去掉该例外，并实际检查最终窗口/session/CSP。主进程 M04 请求只到已批准模型配置，禁重定向；笔记预览禁外部资源不影响用户主动模型调用。

## 7. 日志、容量与错误

统一稳定错误码、messageKey、可执行 action 与相关业务 ID；不传 SDK 原始 error 对象/headers/body/堆栈给 UI。普通日志只记操作 ID、码、必要计时，禁止完整图片、用户正文、提示词、Token 与路径归档。生产不默认上传诊断、遥测或截图历史。

普通命令初值限制为 1MB 序列化 payload，草稿完整内容单独初值 2MB；超限返回明确错误不截断，工程基准后可调整。图片二进制走专用受控通道并使用 M02 限额，不借调高所有 IPC 限额传任意大对象。事件有订阅清理，长列表分页，慢窗口不能让主进程堆积无限图片缓冲。

## 8. 验证

| 编号 | 生产包需要观察的结果 |
| --- | --- |
| TRUST-T01 | 未知 channel、伪造角色、子 frame、跨窗口 ID、旧 epoch、畸形/超大 payload 都被拒绝 |
| TRUST-T02 | 远程图片/链接、HTML/script/iframe/SVG、CSS/font、file/UNC/data/库外路径均无加载或执行，原文仍可检查 |
| TRUST-T03 | 应用本地图显示/打开/Canvas 输出/重开正常，合法图片不被过度拦截；对应 DR-08 |
| TRUST-T04 | 私有协议未知 ID、路径穿越、符号链接、过期 capability、错误窗口无法读取；cache 不掩盖缺图 |
| TRUST-T05 | utilityProcess 在保存各阶段/模型运行时退出，UI 不假成功、不清空缓冲，恢复按业务 Module 执行 |
| TRUST-T06 | renderer/main 重启、事件丢失、断连后重新读快照，旧消息不能覆盖新状态，无无限重启/请求重放 |
| TRUST-T07 | 检查生产 CSP、无 HMR 例外、网络监测与日志，只有用户主动模型测试/生成会发资料到配置目标 |
| MOD-R01 | 重复 notes.save 不重启 aborted；旧 expectedAttempt 不触发下一次重试，未授权窗口不能恢复写入 |
| MOD-R02 | 工作台草稿列表/恢复入口可用，retained 不因页面或服务重连失去目标占用 |
| MOD-R03 | 更换目标/丢弃后的迟到消息不得采用旧候选或重开页面 |
| MOD-R06 | retryPersist 授权后只触发本地调用，网络监测显示无第二次模型请求 |

UI 测试可用 Playwright Electron，网络/协议、窗口授权和 Canvas 同源输出必须在安装后的生产配置验证；开发窗口能跑不等于安全策略或正常图片已经通过。
## 补充：模型与发送图（2026-11-30）

模型配置为 main 的命名 getConfiguration/configure IPC；generation 命令经过既有 Zod、窗口和 epoch 校验。worker 的专用 modelRuntimeRequest/Reply 仅在当前 utilityProcess 通道及 epoch 下受理，支持读取公开配置、读取批准 revision 的短作用域 Token 和合并测试结果，普通 renderer 无此通道。

发送副本通过 app://inknote/previews/{previewId}/{imageId}?cap 提供同源只读图；cap 绑定工作台窗口、库 epoch 与短期有效期，服务再次校验 owner、preview 与副本摘要。窗口/renderer 终止或服务重启撤销 capability。原生协议待正常 Electron 环境验收；Chrome 中使用受控测试资源桥接。

2026-12-01 补充：图片查看通过 `images.inspect` 获取 AssetView 和可选 originalAssetId，再申请既有短期资源 URL；不新增任意文件打开通道。截图窗口的 inspect 仅限本次 assets 授权集合。服务不可用时，工作台保留打开文件的只读正文、标签切换与复制入口，不允许旧编辑连接继续写入。
