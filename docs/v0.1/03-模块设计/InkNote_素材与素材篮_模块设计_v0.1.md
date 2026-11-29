# InkNote 素材与素材篮模块设计 v0.1

编号 M03。依据：系统设计第 7.3、8.1/8.3 节；PRD BAS-01～06、AC-02～04/11/23。公共契约见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 设计稿，尚未实现。

## 1. 职责与数据

提供唯一素材篮、素材当前内容、用户整理状态和最终决定规则。React/Zustand 只保留当前选择、筛选与未提交编辑；SQLite materials 是权威数据。图片本身由 [M02](InkNote_标注与图片_模块设计_v0.1.md)管理。生成完成、篮内移除或正文删改都不能隐式改变素材是否采用。

| 字段 | 含义与变更条件 |
| --- | --- |
| id/original_asset_id/created_at | 稳定身份、原图、采集时间；重复画面也可不同身份 |
| source/annotations_json | 当前来源和用户编辑内容，不含 OCR；按 expectedEditSeq 更新 |
| edit_seq | 任一会影响本次输入的来源/标注/问题变化后递增 |
| status/state_seq | pending/adopted/ignored；状态决定成功写入后递增 state_seq |
| in_basket/basket_order | 是否在唯一篮内及相对顺序，与 status 分开 |

新素材 status=pending、editSeq=0、stateSeq=0；首次进入采集标注时 inBasket=false。采集成功加入篮内不创建第二个素材。已 adopted/ignored 仍可从状态筛选中查看；篮内移除不等于忽略，素材和图片都保留。生成任务 overlay 只表现“处理中”，底层 status 不变。

## 2. Interface

```ts
materials.get({ materialId }) -> Result<MaterialSnapshot>;
materials.prepareDraft({ orderedMaterialIds, expectedEditSeqs, selectedAssetIds })
  -> Result<{ seedId: string }>;
materials.updateAnnotations({ materialId, expectedEditSeq, annotations, source })
  -> Result<MaterialSnapshot>;
basket.list({ status?, inBasket?, cursor?, limit? }) -> Result<MaterialPage>;
basket.update({ action: 'include' | 'remove' | 'reorder',
  materialIds, expectedBasketRevision, orderedIds? }) -> Result<BasketSnapshot>;
materials.setStatus({ materialId, expectedEditSeq, expectedStateSeq,
  status: 'ignored' | 'pending' }) -> Result<MaterialSnapshot>;
```

prepareDraft 是不用 AI 的入口：冻结所选当前素材的原始问题/批注、来源、图片 ID 和输入序号，形成仅当前库/窗口可消费的短期 seedId，供 M05 drafts.open 建立草稿；不调用模型或读取旧笔记。所选图片必须属于这些素材且已登记，冻结失败保留素材；种子超时可重新准备，不删除正式图片。seed 在草稿建立后即释放，重启恢复依赖已暂存草稿和素材而非长期种子表。

stable materialId 由采集注册流程分配；registerCaptured 是服务内部用例，不接受 renderer 任意文件路径。updateAnnotations 复用 M02 Schema，整份当前内容比较并替换，防止乱序写入；失败保持 renderer 未暂存标记，不能用旧响应覆盖新缓冲。

setStatus 只提供独立忽略/重新待整理，adopted 只能由正式保存提交。相同期望序号、相同内容请求可返回原确认；较旧序号且内容不同返回 STALE_MATERIAL/MATERIAL_DECISION_STALE。所有改变用户状态的成功操作都推进 stateSeq，不能因两次都为 pending 而丢掉较新明确决定的顺序信息。

## 3. 列表与排序

默认待整理列表筛选 inBasket=true 且 status=pending；已忽略/已采用通过切换筛选查看并重新加入。不在篮内但存在即时草稿的素材由草稿入口继续，不依赖默认篮内显示。UI 选择只含已返回素材的稳定 ID，“全选”明确是当前过滤结果还是当前页；首版采用当前已加载页全选并显示数量，不默默选择未加载数据。

排序仅对明确列出的篮内 ID 生效。服务维护 basketRevision（库内业务元数据），校验请求 revision 及 ID 集合，事务内更新顺序；不接受重复 ID 或把未知素材混入。较新采集在列表尾部加入并推进 revision，旧排序请求提示刷新，不能丢掉新素材。筛选后重排时将所选可见项放回原有槽位，未出现的项相对顺序不变。

请求中的生成顺序由用户选定 orderedMaterialIds 冻结，不能在发送时重新按数据库 basket_order 排序。来源、问题可空，显示可获得字段，不生成猜测 URL。

## 4. 内容变更与任务并行

标注/问题/来源改变后 editSeq 递增；对已采用或已忽略素材出现新内容，status 设 pending 并推进 stateSeq，提示有新修改。对本来 pending 的内容变更也以 editSeq 表达新输入；不需要无意义频繁推进状态决定。将忽略素材仅重新设 pending 不改变 editSeq。

M04 冻结输入中的 materialId/inputEditSeq；后续编辑不改变 preview 或已发请求。活动任务可继续显示旧输入标记；新素材继续加入。UI 重新整理同一任务素材时优先提供已有任务入口，不重复调用；原任务结束后才可明确发起下一次。

## 5. 正式保存中的决定规则

草稿持有 inputMaterialSeqs 和 decisions：每项包含 decision、用户最终确认的 expectedEditSeq/expectedStateSeq；旧任务 inputEditSeq 不能因用户看到了较新状态就被改成新序号。选图与素材决定分开，删除段落或图片引用不推断 decision。

M06 调用两个内部 Interface：validateDecisions 在文件提交前给出需重新确认项；applyDecisions(tx, frozenDecisions) 在最终数据库事务内重新判断并返回 applied/skippedNewerContent/skippedNewerDecision 清单。apply 只使用给定事务，不执行 I/O，不另开事务。M06 负责统一提交，M03 负责状态规则。

| 最终检查 | 行为 |
| --- | --- |
| 不在本次确认范围的素材 | 完全不改状态 |
| 在范围内、用户未作决定/报告遗漏 | 确认面板默认 pending；保存前展示这一默认值 |
| inputEditSeq 与当前不同，且无更晚独立状态决定 | 不能 adopt 新内容，保留新内容 pending，并警告 |
| 确认时 expectedStateSeq 已过期 | 文件提交前要求重确认；文件已写后最终事务发现则保留较新决定，返回警告 |
| editSeq/stateSeq 均符合冻结条件 | adopt→adopted，ignore→ignored，pending→pending，并推进 stateSeq |
| 素材在操作期间被重新编辑或独立忽略 | 以较新当前状态为准，旧操作不得覆盖；笔记仍可保存冻结内容 |

若 inputEditSeq 已过期，确认面板可以保存旧输入笔记，但不能借重新确认把旧结果标成新内容已采用。忽略新内容应从素材列表独立明确操作，不由旧任务顺带执行。内容变化与独立决定先后以数据库序号和当前状态判断，不用时间戳猜。

正式保存失败时，本批 adopt/ignore/pending 均不提交；独立忽略已经提交则不受保存失败影响。保存恢复补交时使用相同冻结决定，再次核对序号，不在重试中读取并消费草稿的新决定。相同 operationId 已 applied 则不再应用一次。

## 6. 错误与界面

STALE_MATERIAL 保留未暂存标注，并提供重新读取当前稿核对；不自动覆盖。BASKET_STALE 刷新列表后重新排序；MATERIAL_DECISION_STALE 展示变化项后再保存。素材不存在/数据库不可用时显示明确错误，不把失败当作空篮。篮内数量超出模型容量不影响素材保存，只在 M04 准备发送时限制实际图片数。

处理状态以 jobId 叠加；任务失败/取消/重启不需要把 status 从 processing 改回，直接移除 overlay。批量状态确认不显示精确段落来源关系，不提供资源删除操作。

## 7. 验证

- MAT-T01：新建/加入/移除/再加入重启后状态与顺序一致；原图文件不受影响，同一素材不重复创建。
- MAT-T02：排序期间新增截图、重复 ID、过滤后排序、过期 revision，未选项和新素材不丢失。
- MAT-T03：生成成功但不保存、整批保存失败、明确独立忽略，分别验证状态提交时机。
- MAT-T04：最终 adopt/ignore/pending 混合；漏项默认 pending；正文删改不自动推断状态。
- MAT-T05：处理旧输入时更新标注、独立忽略或重新待整理，在保存前/最终事务/恢复时分别注入，保留新状态；对应 DR-05。
- MAT-T06：同 operation 重试不推进两次 stateSeq；部分结果只按最终确认改变；已忽略项可重新待整理。

状态函数做纯规则测试，实际决定提交用真实 SQLite 事务测试；UI 验证批量确认和处理中继续采集。