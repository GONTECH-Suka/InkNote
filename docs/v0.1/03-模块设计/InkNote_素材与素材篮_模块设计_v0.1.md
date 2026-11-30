# InkNote 素材与素材篮模块设计 v0.1

编号 M03。依据：PRD 第 5.2 节、BAS-01～07、AC-03/04/25。2026-11-30 按用户确认修订，当前已实现离线素材管理及外部多模态模型接入。公共约束见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。

## 1. 职责与模型

统一管理截图/导入图片、标注、问题、来源与图片输出，提供持久列表、选择、分页、使用筛选和删除。M02 负责原图与成品，M06 提交笔记图片引用，M07 持久化与受控文件清理。

对外 MaterialSnapshot 包含 id、originalAssetId、width/height、createdAt、editSeq、annotations、source、used。used 是只读派生值，不是用户设置或模型判断结果。

界面使用左侧缩略目录与右侧标注区，缩略预览沿用本地资源访问并延迟加载。查看项与勾选项分别呈现；只有选择素材后才显示写入新笔记、批量删除与取消选择，保留勾选顺序。筛选与刷新置顶，删除使用图标入口且继续执行确认与引用保护；使用说明按需展开。

素材编辑不展示“来源”文字。新问题/批注可打开待输入框，但空白内容只保留在当前编辑画面，不保存为空记录；存在空白条目时新增会提示填写并定位原条目，不能连续堆积。输入非空后沿用自动保存。图片效果预览提供展开/收起，切换图片范围或修改标注继续使旧预览失效。

空白校验提示紧邻当前输入框上方，输入框通过 aria-describedby 关联提示，并显示无效状态；切换条目或修改内容清除过期提示。问题/批注的类型和范围位于编辑区标题栏，删除为右侧有提示文字的垃圾桶图标。素材篮问号说明点击外部、Esc 或键盘焦点移出时收起，内部操作不关闭；Esc 返回问号焦点。

- 已保存 note_assets 引用了该素材的原图或任何裁剪/标注成品，即 used=true。
- 原图通过 originalAssetId 识别；成品通过 assets.material_id 归属。兼容旧库原图 material_id 为空的情况。
- 未保存内容、选择素材、模型任务或只生成文字均不单独构成使用。删除最后一篇引用笔记、或保存后移除最后一处引用，才变回未使用。
- 标注变化推进 editSeq，图片成品不可变，已保存笔记的图片不会被新标注覆盖；使用标记不会因改标注重置。

旧 status、stateSeq、inBasket、素材决定接口保留供旧存档和提交恢复兼容，不再驱动当前界面。原设计中采用/忽略/待整理确认与篮内/篮外筛选已被本节替代；其他模块文档中相关描述仅适用于旧适配流程。

## 2. 公共接口

- materials.get({ materialId }) → MaterialSnapshot：已删除项返回 MATERIAL_NOT_FOUND。
- basket.list({ usage: all|used|unused, limit?, cursor? }) → { items, basketRevision, nextCursor? }：usage 指定时不受旧 status/inBasket 过滤，默认界面传 all。
- materials.updateAnnotations({ materialId, expectedEditSeq, annotations, source })：校验原图坐标与预期编辑序号，返回新快照。
- materials.prepareDraft({ orderedMaterialIds, expectedEditSeqs, selectedAssetIds, trackUsageOnly: true }) → { seedId }：冻结离线笔记输入和图片，不添加旧式素材状态确认；seed 绑定窗口与有效期。内部兼容名不对应独立草稿产品流程。
- materials.remove({ materialIds, expectedBasketRevision, retainedAssetIds? }) → { removed, retainedCount, pendingCount }：删除无保存引用的素材，返回素材移除数、保留资源数及待重试文件数。

所有 renderer 动作通过命名 preload 和 Zod 验证进入 service。删除每次 1～200 个不同 ID，客户端不传文件路径。retainedAssetIds 仅用于保护当前打开文件的未保存图片，由 App 汇总全部打开缓冲的 Markdown 引用和附件。

## 3. 列表与交互

默认全部素材，筛选只有全部/未使用/已使用。列表按稳定 basketOrder、id 分页；当前页全选明确显示数量，选中顺序用于写入新笔记。跨页不暗中选择其他素材。

每项显示使用文字标记、尺寸和时间，点击查看或编辑图片。已使用项删除按钮禁用并解释原因；混合选择包含已使用项时整批删除禁用。未使用项可单项/批量删除，需确认，取消不改变内容。服务端仍校验当前引用，不信任界面缓存。

切换详情、关闭或执行命令前刷新标注保存队列；失败保留编辑现场和错误。保存笔记后再次进入素材篮或点击刷新，重新读取使用标记；不要求实时推送跨窗口列表。

## 4. 删除与资源保护

1. service 校验 basketRevision、非空唯一 ID、素材存在性及当前 used。任一被引用则整批返回 MATERIAL_IN_USE，不移除任何素材；列表已变化则返回 BASKET_STALE。
2. 单个 SQLite 事务写 materials.deleted_at、in_basket=0，将原图及所有成品加入 material_cleanup，并推进 basket_revision。保留关系元数据作为墓碑，避免破坏旧恢复记录/外键，不再允许重新编辑或生成图片输出。
3. 清理队列排除已保存笔记引用、所有 active/retained 兼容编辑记录中的 Markdown/附件、以及 renderer 提供的未保存缓冲引用。被保护文件保留并出队；这是内容保护，不是永久资源回收服务。
4. 对其余资源仅调用 M07 assets 范围内的受控 unlink，ENOENT 视为已清理。失败留在队列，返回 pendingCount，界面显示“素材已移除，部分文件暂未清理，重启后重试”。
5. 启动完成兼容保存/笔记删除恢复后再重试 material_cleanup。已删除素材不出现在列表；重复 importId 不得使墓碑复活。

笔记删除本身只清理笔记与引用，不自动删除素材。素材无回收站。保护的未保存图片可以随文件后续保存成为笔记引用；当前不承诺这些保留文件之后自动回收。

## 5. 错误与边界

MATERIAL_IN_USE、MATERIAL_NOT_FOUND、BASKET_STALE、INVALID_SELECTION、STALE_MATERIAL、STORAGE_UNAVAILABLE 分别表示引用保护、已删除/不存在、列表过期、选择无效、标注过期与存储不可用。事务成功但文件清理未完成通过 pendingCount 区分，不虚假承诺文件已删除。

旧素材决定和旧列表入篮/状态接口继续服务兼容记录，新界面不调用。已完成模型任务也必须依据最终保存的实际图片引用显示使用情况；无段落级文字溯源或 OCR 元数据。

## 6. 验证

- tests/material-catalog.test.ts：保存前后使用标记、移除引用、跨笔记裁剪引用、混合批次拒绝、无引用文件清理、未保存资源保护、重启持久性及清理失败重试。
- tests/material-basket-ui.test.ts：真实 React 与本地库，筛选文案、已使用禁删、混合选择禁删、取消/确认、最后引用移除后刷新可删。
- 生产 renderer + Chrome + 真实构建 service：筛选、单删、取消、批删和引用释放后可删，检查页面异常与布局；OS/preload 桥接使用测试 Adapter，不等同 Electron 原生窗口验收。
- 旧材料测试继续验证已有恢复协议，避免更新界面时破坏用户资料。
