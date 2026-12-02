# InkNote 标注与图片模块设计 v0.1

编号 M02。依据：系统设计第 6、7、9.5 节；PRD ANN-01～06、DATA-01/03、AC-07/08/17～20。公共约束见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 设计稿；输出 Adapter、生产同源资源、内存与画布上限待 G1 验证。

## 1. 职责与复用

封装图片发布、当前标注几何、显示到原图的坐标转换、完整展示图/裁切图生成、实际图片读取与缺失判定。Konva/react-konva 负责交互和绘制，Sharp 负责解码校验、原图裁切、缩放和缩略图。原图保持不变；图片资源一旦正式发布不原地改写。

标注编辑数据由 [M03](InkNote_素材与素材篮_模块设计_v0.1.md)保存，M02 提供类型和几何校验。M02 管理 assets 元数据和文件，不决定素材是否采用，不维护图片历史/修复。素材重新编辑后必要时发布新的资源，旧笔记继续引用原文件。

普通矩形、高亮与裁剪框可调整大小；提问/批注区域框支持移动、删除及撤销/重做，不要求缩放。2026-12-01 用户取消区域提问/批注框的缩放需求，不再作为首版缺口。

## 2. 标注数据与坐标

```ts
type Annotation =
  | { id: string; kind: 'pen'; points: number[]; color: string; widthPx: number }
  | { id: string; kind: 'rect' | 'highlight'; rect: RectPx;
      color: string; widthPx: number; opacity: number }
  | { id: string; kind: 'question' | 'comment'; rect?: RectPx; text: string };
type AnnotationDocument = { schemaVersion: 1; items: Annotation[];
  crops: { cropId: string; rect: RectPx }[] };
type OutputSpec = { materialId: string; editSeq: number;
  range: 'full' | { cropId: string }; includeAnnotations: boolean;
  confirmedSize?: { width: number; height: number } };
```

pen 同时覆盖圈画，rect 不等于裁切。text 原文保留；无 rect 为全图问题/批注。cropId 是用户当前裁切的稳定 ID，不是逐段来源。图形位置、线宽均以素材原图像素表达；屏幕 DIP 和 stage 显示坐标不持久化。

逆 stage 变换后，按实际图像显示区域转换像素，先去留白再按横纵实际比例计算。图像矩形采用左闭右开范围；裁切左上 floor、右下 ceil 后 clamp 到原图，保证宽高至少 1px。移动/缩放图形后限界，拒绝 NaN、无穷值、负宽高和畸形 points。颜色只接受应用调色板/合法十六进制值，线宽与透明度为限定数值；不把任意 CSS、URL、字体路径或 Konva 序列化对象当标注输入。越界线条的可见部分由输出场景裁剪，问题区域跨裁切边界时必须预览并明确重新绑定或移除，不自动当成裁切内完整问题。

编辑撤销按完成一次操作记录，只在当前会话保留有界栈（初值 100 步），重开只加载当前标注。拖动中的临时点集不每帧写库，结束操作后触发暂存；文字输入停止 500ms、关闭或切换前冲刷。撤销也形成新的当前 editSeq，不保存历史快照表。

采集中的画布直接叠在屏幕选区原位置，显示比例由 M01 冻结图布局确定；工具栏与问题文字控件浮在选区旁，不挤压或平移画布。素材篮中重新编辑继续采用面板画布与可调缩放；两个入口共用标注、暂存和成品输出规则。

## 3. Interface 与输出 Adapter

```ts
images.importCaptured({ captureHandle, importId, sourceRect })
  -> Result<{ asset: AssetView }>;
images.prepareOutput({ spec: OutputSpec })
  -> Result<{ ticketId: string; sourceAsset: AssetView;
      annotations: AnnotationDocument; targetWidth: number; targetHeight: number }>;
images.completeOutput({ ticketId: string; binaryHandle: string })
  -> Result<{ asset: AssetView }>;
images.inspect({ assetId: string }) -> Result<AssetView>;
images.open({ assetId: string; context: { materialId?: string; noteId?: string } })
  -> Result<void>;
```

importCaptured 和输出协议是内部受控 Interface：captureHandle/binaryHandle 由 main 绑定来源，不能是任意路径或 renderer 随便填的资源 ID。普通工作台只按业务选择发起输出；M09 不暴露通用导入磁盘文件或任意绘图任务。inspect 在实际访问时检查原文件，不能只看 assets 行或缩略图。

**输出 Adapter 的位置：** Konva 需要 renderer 的 DOM/Canvas；utilityProcess 不直接 new Stage。main 为指定窗口发放一次性 ticket，renderer 用独立输出场景绘制并回传编码图；可复用工作台/捕获窗口中的不可见输出场景，不新建常驻渲染进程。若窗口关闭，任务失败可重试，不自动丢标注退化为原图。

ticket 绑定窗口、libraryEpoch、materialId、原图资源、冻结 editSeq/标注、范围、尺寸与有效期；一次完成后失效。服务校验所有权、内容序号、编码格式、实际尺寸、解码上限后发布文件。若期间素材已变更，不将旧输出当新标注展示图；允许显式冻结任务使用已绑定的旧序号输出。内存缓冲传递有字节上限且按图处理，不能把 Base64 在三进程间往返复制。

没有标注时可直接复用原图资源或由 Sharp 生成裁切，不为了形式创建重复整图。已有相同输出规格和 editSeq 的资源可复用；不做全库图片感知去重。输出失败不得静默省略标注；用户若选择仅保留原图和文字，重新展示并确认此分支。

## 4. 完整图与裁切流程

1. 读取可用原图和与 spec.editSeq 对应的当前标注快照，生成 ticket。原图缺失不能用缩略图冒充；已有正式展示图可作为独立可查看资源，但不宣称原图可编辑。
2. 输出场景原点与原图一致，整图宽高等于原图；裁切场景平移 `(-cx,-cy)` 并裁剪范围。先原图、再确认保留的覆盖层；排除 selection、handles、hover、光标和 UI 编号编辑框。
3. pixelRatio=1，场景不继承显示用 zoom、pan、devicePixelRatio。问号/编号属于用户确认的画面标记可以保留，工具状态不能保留。原文字问题仍由应用独立保留。
4. 单纯裁切取自原图；需要带标注的裁切则将同一范围覆盖层合成。只有发送前明确确认缩放才产生相应尺寸的发送副本；不覆盖正式原图/展示图。
5. 等待解码和字体就绪后编码 PNG，校验实际尺寸/可解码性，再由 M07 写临时文件、持久化和发布，最后登记 assets。失败不建立 ready 资源。
6. 模型局部坐标按 `xSend=(x-cx)*Sw/cw`、`ySend=(y-cy)*Sh/ch` 计算；每张发送图独立 imageId。全图文字需明确标为背景说明，不能把裁切外区域标注原坐标直接发出。

打包 UI 和 assets 使用同源 app://inknote/，见 [M09](InkNote_通信与资源访问_模块设计_v0.1.md)。不能以关闭 webSecurity、读任意 file URL 或加载远程图片解决输出污染。解码后空白可能本来就是空白图，不能靠统一“白色像素比例”自动丢弃；用固定校验图验证输出覆盖/裁断并在实际输出后提供预览。

## 5. 资源生命周期与缺失

| 资源 | 写入/保留规则 |
| --- | --- |
| original | 确认截图/导入时发布，后续不覆盖 |
| rendered/crop | 需要采用某版当前标注时发布；只保存必要结果，不把每次拖动变成文件 |
| thumbnail | cache 中派生，缺失可重建，不代表正式图正常 |
| 发送副本 | preview 私有暂存区冻结；不是普通用户图片 URL；确认后实际使用相同字节 |
| 未完成输出 | 临时缓冲/文件，仅删除确认不被操作或草稿引用的暂存项 |

所有正式文件使用受控随机 assetId 和规范扩展名，路径由 M07 生成。assets 记录 materialId、kind、宽高、mime、relativePath；派生图额外记录生成 editSeq 与输出规格用于当前资源复用，不保存 OCR/布局或长期编辑历史。任务需要的旧素材内容只冻结在当次输入/草稿中，不凭当前标注重建。

首次发布失败返回 STORAGE_UNWRITABLE，不显示素材/笔记完整保存。既有资源外部丢失返回 missing/unreadable：笔记保留引用和正文；原图/展示图分别检查；用户恢复原文件后可重试读取。发送选中资源不可读，必须由用户明确排除或取消，prepare 不静默少发。没有重新关联、磁盘找图、正式派生图自动重建或删除素材文件功能。

## 6. 资源与性能控制

单原始文件 20MB、解码 32MP 为待验证初值；编码前也要核对像素和预计内存。图片处理默认一次一图，必要时小并发但总解码预算受限。缩略图列表懒加载，离开标注页面销毁 Stage/大位图与监听器；不能把整篮图片同时展开。

超限明确说明减少尺寸/重截/裁切等选项，用户确认才缩放。既有超限图可显示受控预览，但无法安全处理时应明确限制，不让崩溃重启循环。初次导入的原始格式通过内容检测而非文件扩展名决定；首版不接受 SVG、动态格式或 HTML 作为可执行图片。

## 7. 错误与验证

| 验证编号 | Interface 场景与要求 |
| --- | --- |
| IMG-T01 | 全图、crop、stage 缩放/平移、混合 DPI 的几何变换与边界取整；问题不串图 |
| IMG-T02 | 同一 4K 样例在不同视口/选中状态输出，尺寸、覆盖、位置一致，无控制框；对应 DR-08 |
| IMG-T03 | 原图缺失、展示图仍在、缩略图仍在、不可解码分别展示真实状态；不自动修复 |
| IMG-T04 | 输出 ticket 重放、跨窗口、旧 epoch、旧 editSeq、错误尺寸/格式一律拒绝 |
| IMG-T05 | 编码、fsync、发布、登记失败不返回 ready；重试不重复登记，不覆盖原图 |
| IMG-T06 | 20MB/32MP 附近图片与多裁切测峰值内存；超限不静默压缩；组件销毁释放资源 |
| IMG-T07 | 生产私有协议可显示、绘制、输出、重开；路径逃逸和远程资源不能成为图像输入 |

错误包括 IMAGE_MISSING、IMAGE_UNREADABLE、IMAGE_TOO_LARGE、OUTPUT_FAILED、STALE_MATERIAL、OUTPUT_TICKET_INVALID、STORAGE_UNWRITABLE；都保留仍有效的原图与文字。几何使用单元测试，文件使用真实临时库，Canvas 和同源路径用生产包验证。

## 补充：本地图片查看（2026-12-01）

`images.inspect({ assetId }) -> Result<AssetView>` 提供资源状态与可选 originalAssetId；后者从既有素材关联推导，不新增路径或图片版本记录。笔记图片可点击或通过 Enter/空格打开查看层，支持缩放、适应窗口、实际尺寸、原图切换、Esc 关闭和焦点返回；图片不可用时保留引用并说明失败。

查看使用既有受控资源 URL，不读取 Markdown 中任意磁盘路径或外部地址。命令经过固定表、窗口与库 epoch 校验；截图窗口只允许 inspect 当前会话已授权的图片。详见[代码评审修复记录](../06-实施/InkNote_代码评审修复与优化_2026-12-01.md)。
