import type Database from 'better-sqlite3';
import type { MaterialSourceGroup } from '../../shared/material-organization';
import type { FrozenDecision, MaterialDecision, MaterialSnapshot, MaterialStamp, MaterialStatus } from '../../shared/contracts';
import { BusinessError } from '../errors';
import { normalizeMaterialName, type MaterialSearchFilter } from '../../shared/materials';
import { relativeAssetUrl } from '../../shared/markdown';
import { annotationSchema, sourceSchema, textAnnotations, type AnnotationDocument, type MaterialSource } from '../../shared/annotations';

interface MaterialRow {
  id: string; original_asset_id: string; status: MaterialStatus; edit_seq: number; state_seq: number;
  in_basket: number; basket_order: number; created_at: number;
  annotations_json: string; source_json: string; name: string;
  width: number; height: number; mime: string;
}
const fail = (code: string): never => { throw new BusinessError(code); };
export function createMaterials(db: Database.Database) {
  const revision = () => (db.prepare("SELECT value FROM library_meta WHERE key='basket_revision'").get() as { value: number }).value;
  const get = ({ materialId }: { materialId: string }): MaterialSnapshot => {
    const row = db.prepare('SELECT m.*,a.width,a.height,a.mime FROM materials m JOIN assets a ON a.id=m.original_asset_id WHERE m.id=? AND m.deleted_at IS NULL').get(materialId) as MaterialRow | undefined;
    if (!row) return fail('MATERIAL_NOT_FOUND');
    return { id: row.id, name: row.name || `图片素材 ${row.basket_order}`, collectionIds: (db.prepare('SELECT collection_id FROM material_collection_memberships WHERE material_id=? ORDER BY collection_id').all(row.id) as { collection_id: string }[]).map(item => item.collection_id), originalAssetId: row.original_asset_id, editSeq: row.edit_seq, stateSeq: row.state_seq,
      status: row.status, used: Boolean(db.prepare('SELECT 1 FROM note_assets n JOIN assets a ON a.id=n.asset_id WHERE a.material_id=? OR a.id=? LIMIT 1').get(row.id, row.original_asset_id)), inBasket: Boolean(row.in_basket), basketOrder: row.basket_order, createdAt: row.created_at,
      annotations: annotationSchema.parse(JSON.parse(row.annotations_json)), source: sourceSchema.parse(JSON.parse(row.source_json)), width: row.width, height: row.height, mime: row.mime };
  };
  return {
    get,
    search: ({ query = '', usage = 'all', collectionId, uncollected, createdFrom, createdBefore, materialId, limit = 30, cursor }: MaterialSearchFilter) => {
      if (query.length > 200) return fail('QUERY_TOO_LONG');
      if (collectionId && uncollected || [createdFrom, createdBefore].some(time => time !== undefined && (!Number.isSafeInteger(time) || time < 0)) || createdFrom !== undefined && createdBefore !== undefined && createdFrom >= createdBefore) return fail('INVALID_SEARCH_FILTER');
      if (collectionId && !db.prepare('SELECT id FROM material_collections WHERE id=?').get(collectionId)) return fail('MATERIAL_COLLECTION_NOT_FOUND');
      const size = Math.max(1, Math.min(200, limit)), pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
      const rows = db.prepare(`SELECT id FROM materials m WHERE deleted_at IS NULL AND name LIKE @pattern ESCAPE '\\'
        AND NOT EXISTS(SELECT 1 FROM pending_captures p WHERE p.material_id=m.id)
        AND (@material IS NULL OR id=@material)
        AND (@collection IS NULL OR EXISTS(SELECT 1 FROM material_collection_memberships r WHERE r.material_id=m.id AND r.collection_id=@collection))
        AND (@uncollected=0 OR NOT EXISTS(SELECT 1 FROM material_collection_memberships r WHERE r.material_id=m.id))
        AND (@from IS NULL OR created_at>=@from) AND (@before IS NULL OR created_at<@before)
        AND (@usage='all' OR EXISTS(SELECT 1 FROM note_assets n JOIN assets a ON a.id=n.asset_id WHERE a.material_id=m.id OR a.id=m.original_asset_id)=@used)
        AND (@at IS NULL OR created_at<@at OR (created_at=@at AND id<@id)) ORDER BY created_at DESC,id DESC LIMIT @limit`).all({
        pattern, material: materialId ?? null, collection: collectionId ?? null, uncollected: uncollected ? 1 : 0, from: createdFrom ?? null, before: createdBefore ?? null,
        usage, used: usage === 'used' ? 1 : 0, at: cursor?.createdAt ?? null, id: cursor?.id ?? '', limit: size + 1,
      }) as { id: string }[];
      const items = rows.slice(0, size).map(row => get({ materialId: row.id })), last = items.at(-1);
      return { items, basketRevision: revision(), ...(rows.length > size && last ? { nextCursor: { createdAt: last.createdAt, id: last.id } } : {}) };
    },
    rename: (input: { materialId: string; name: string; expectedName: string }) => db.transaction(() => {
      const name = normalizeMaterialName(input.name);
      if (!name) return fail('INVALID_MATERIAL_NAME');
      const current = get(input);
      if (current.name === name) return current;
      if (current.name !== input.expectedName) return fail('MATERIAL_NAME_CHANGED');
      db.prepare('UPDATE materials SET name=? WHERE id=?').run(name, current.id);
      return get(input);
    })(),
    freeze: (input: { orderedMaterialIds: string[]; expectedEditSeqs: number[]; selectedAssetIds: string[] }) => {
      if (!input.orderedMaterialIds.length || new Set(input.orderedMaterialIds).size !== input.orderedMaterialIds.length ||
          input.expectedEditSeqs.length !== input.orderedMaterialIds.length) return fail('INVALID_SELECTION');
      const snapshots = input.orderedMaterialIds.map((id, index) => {
        const material = get({ materialId: id });
        if (material.editSeq !== input.expectedEditSeqs[index]) return fail('STALE_MATERIAL');
        return material;
      });
      const allowed = new Set(snapshots.map(material => material.originalAssetId));
      const assetMaterials = new Map(snapshots.map(material => [material.originalAssetId, material.id]));
      for (const material of snapshots) {
        const derived = db.prepare('SELECT id FROM assets WHERE material_id=? AND generated_edit_seq=?').all(material.id, material.editSeq) as { id: string }[];
        for (const asset of derived) { allowed.add(asset.id); assetMaterials.set(asset.id, material.id); }
      }
      if (input.selectedAssetIds.some(id => !allowed.has(id))) return fail('INVALID_ASSET');
      const assetPaths = new Map(input.selectedAssetIds.map(id => [id,
        (db.prepare('SELECT relative_path FROM assets WHERE id=?').get(id) as { relative_path: string }).relative_path]));
      function section(material: MaterialSnapshot, index: number, literal = false) {
        const asText = (value: string) => literal ? value.replace(/[\\[\]<>*_#~]/g, char => '\\' + char) : value;
        const text = [`## 素材 ${index + 1}`];
        const entries = textAnnotations(material.annotations);
        for (const kind of ['question', 'comment'] as const) {
          const group = entries.filter(entry => entry.item.kind === kind && entry.item.text.trim());
          if (group.length) text.push(`### ${kind === 'question' ? '用户问题' : '用户批注'}\n\n${group.map((entry, index) => `${index + 1}. **${entry.label} · ${entry.scope}**\n\n   ${asText(entry.item.text).replace(/\n/g, '\n   ')}`).join('\n\n')}`);
        }
        const source = [material.source.appName, material.source.windowTitle, material.source.url].filter(Boolean);
        if (source.length) text.push(`### 来源\n\n${source.map(value => asText(value!)).join('\n\n')}`);
        return text.length > 1 ? text.join('\n\n') : '';
      }
      const sections = snapshots.map((material, index) => section(material, index));
      const attachments = [...new Set(input.selectedAssetIds)];
      const groupAssets = (id: string) => attachments.filter(assetId => assetMaterials.get(assetId) === id);
      const links = (assetIds: string[], label: string) => assetIds.map(id => `![${label}](${relativeAssetUrl('notes/new.md', assetPaths.get(id)!)})`);
      const insertionMarkdown = snapshots.map((material, index) => {
        const heading = `## 素材 ${index + 1}`;
        return [snapshots.length > 1 || sections[index] ? heading : '',
          ...links(groupAssets(material.id), `素材 ${index + 1}`),
          sections[index].slice(heading.length).trimStart(),
        ].filter(Boolean).join('\n\n');
      }).join('\n\n');
      const groups: MaterialSourceGroup[] = [];
      let offset = 0;
      const organizationMarkdown = snapshots.map((material, index) => {
        const label = `素材 ${index + 1}`, heading = `## ${label}`, assetIds = groupAssets(material.id);
        const intro = [heading, ...links(assetIds, label)].join('\n\n');
        const text = section(material, index, true).slice(heading.length).trimStart();
        const markdown = text ? `${intro}\n\n${text}` : intro;
        groups.push({ label, assetIds, textFrom: offset + intro.length, to: offset + markdown.length });
        offset += markdown.length + 2;
        return markdown;
      }).join('\n\n');
      return { body: ['# 截图笔记', ...sections.filter(Boolean)].join('\n\n'), insertionMarkdown,
        inputs: snapshots.map(material => ({ materialId: material.id, editSeq: material.editSeq, stateSeq: material.stateSeq })),
        attachments, organizationMarkdown, groups };
    },
    validateDecisions: (inputs: MaterialStamp[], decisions: MaterialDecision[]): FrozenDecision[] => {
      if (new Set(decisions.map(item => item.materialId)).size !== decisions.length ||
          decisions.some(item => !inputs.some(input => input.materialId === item.materialId))) return fail('INVALID_DECISION');
      return inputs.filter(input => db.prepare('SELECT id FROM materials WHERE id=? AND deleted_at IS NULL').get(input.materialId)).map(input => {
        const decision = decisions.find(item => item.materialId === input.materialId) ?? {
          materialId: input.materialId, decision: 'pending' as const, expectedEditSeq: input.editSeq, expectedStateSeq: input.stateSeq,
        };
        const current = get({ materialId: input.materialId });
        if (current.editSeq !== decision.expectedEditSeq || current.stateSeq !== decision.expectedStateSeq) return fail('MATERIAL_DECISION_STALE');
        return { ...decision, inputEditSeq: input.editSeq };
      });
    },
    // Called inside the note commit transaction; no file I/O or nested commit.
    applyDecisions: (decisions: FrozenDecision[]): string[] => {
      const warnings = new Set<string>();
      for (const decision of decisions) {
        if (!db.prepare('SELECT id FROM materials WHERE id=? AND deleted_at IS NULL').get(decision.materialId)) { warnings.add('MATERIAL_REMOVED'); continue; }
        const current = get({ materialId: decision.materialId });
        if (current.editSeq !== decision.inputEditSeq) { warnings.add('MATERIAL_CONTENT_CHANGED'); continue; }
        if (current.editSeq !== decision.expectedEditSeq || current.stateSeq !== decision.expectedStateSeq) {
          warnings.add('MATERIAL_DECISION_CHANGED'); continue;
        }
        const status = decision.decision === 'adopt' ? 'adopted' : decision.decision === 'ignore' ? 'ignored' : 'pending';
        db.prepare('UPDATE materials SET status=?,state_seq=state_seq+1 WHERE id=?').run(status, current.id);
      }
      return [...warnings];
    },
    updateAnnotations: (input: { materialId: string; expectedEditSeq: number; annotations: AnnotationDocument; source: MaterialSource }) => db.transaction(() => {
      const material = get(input);
      const annotations = annotationSchema.safeParse(input.annotations);
      const source = sourceSchema.safeParse(input.source);
      if (!annotations.success || !source.success) return fail('INVALID_ANNOTATIONS');
      const asset = db.prepare('SELECT width,height FROM assets WHERE id=?').get(material.originalAssetId) as { width: number; height: number };
      const rectangles = [...annotations.data.crops.map(crop => crop.rect),
        ...annotations.data.items.flatMap(item => 'rect' in item && item.rect ? [item.rect] : [])];
      const ids = annotations.data.items.map(item => item.id);
      if (new Set(ids).size !== ids.length || new Set(annotations.data.crops.map(crop => crop.cropId)).size !== annotations.data.crops.length ||
          rectangles.some(rect => rect.x + rect.width > asset.width || rect.y + rect.height > asset.height)) return fail('INVALID_ANNOTATIONS');
      const same = JSON.stringify(material.annotations) === JSON.stringify(annotations.data) && JSON.stringify(material.source) === JSON.stringify(source.data);
      if (input.expectedEditSeq !== material.editSeq) {
        if (input.expectedEditSeq + 1 === material.editSeq && same) return material;
        return fail('STALE_MATERIAL');
      }
      if (same) return material;
      db.prepare(`UPDATE materials SET annotations_json=?,source_json=?,edit_seq=edit_seq+1,
        state_seq=state_seq+CASE WHEN status='pending' THEN 0 ELSE 1 END,status='pending' WHERE id=?`)
        .run(JSON.stringify(annotations.data), JSON.stringify(source.data), material.id);
      return get(input);
    })(),
    setStatus: (input: { materialId: string; expectedEditSeq: number; expectedStateSeq: number; status: 'ignored' | 'pending' }) => db.transaction(() => {
      if (!['ignored', 'pending'].includes(input.status)) return fail('INVALID_STATUS');
      const material = get(input);
      if (material.editSeq !== input.expectedEditSeq) return fail('STALE_MATERIAL');
      if (material.stateSeq !== input.expectedStateSeq) {
        if (material.stateSeq === input.expectedStateSeq + 1 && material.status === input.status) return material;
        return fail('MATERIAL_DECISION_STALE');
      }
      db.prepare('UPDATE materials SET status=?,state_seq=state_seq+1 WHERE id=?').run(input.status, material.id);
      return get(input);
    })(),
    list: ({ status = 'pending', inBasket, usage, limit = 50, cursor }: {
      status?: MaterialStatus; usage?: 'all' | 'used' | 'unused'; inBasket?: boolean; limit?: number; cursor?: { basketOrder: number; id: string };
    }) => {
      const size = Math.max(1, Math.min(200, limit));
      const rows = db.prepare(`SELECT id FROM materials m WHERE deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM pending_captures p WHERE p.material_id=m.id)
        AND (@catalog=1 OR (status=@status AND in_basket=@inBasket))
        AND (@usage='all' OR EXISTS(SELECT 1 FROM note_assets n JOIN assets a ON a.id=n.asset_id WHERE a.material_id=m.id OR a.id=m.original_asset_id)=@used)
        AND (@order IS NULL OR basket_order > @order OR (basket_order = @order AND id > @id))
        ORDER BY basket_order,id LIMIT @limit`).all({ status, catalog: usage ? 1 : 0, usage: usage ?? 'all', used: usage === 'used' ? 1 : 0, inBasket: (inBasket ?? true) ? 1 : 0,
        order: cursor?.basketOrder ?? null, id: cursor?.id ?? '', limit: size + 1 }) as { id: string }[];
      const items = rows.slice(0, size).map(row => get({ materialId: row.id }));
      const last = items.at(-1);
      return { basketRevision: revision(), items,
        ...(rows.length > size && last ? { nextCursor: { basketOrder: last.basketOrder, id: last.id } } : {}) };
    },
    update: (input: { action: 'include' | 'remove' | 'reorder'; materialIds: string[]; expectedBasketRevision: number; orderedIds?: string[] }) => db.transaction(() => {
      if (input.expectedBasketRevision !== revision()) return fail('BASKET_STALE');
      if (!input.materialIds.length || new Set(input.materialIds).size !== input.materialIds.length) return fail('INVALID_SELECTION');
      for (const id of input.materialIds) get({ materialId: id });
      if (input.action === 'reorder') {
        const selected = new Set(input.materialIds);
        if (!input.orderedIds || input.orderedIds.length !== selected.size || new Set(input.orderedIds).size !== selected.size ||
            input.orderedIds.some(id => !selected.has(id)) || input.materialIds.some(id => !get({ materialId: id }).inBasket)) return fail('INVALID_SELECTION');
        const slots = (db.prepare('SELECT id,basket_order FROM materials WHERE in_basket=1 ORDER BY basket_order,id').all() as { id: string; basket_order: number }[])
          .filter(row => selected.has(row.id));
        for (const [index, id] of input.orderedIds.entries())
          db.prepare('UPDATE materials SET basket_order=? WHERE id=?').run(slots[index].basket_order, id);
      }
      let tail = (db.prepare('SELECT COALESCE(MAX(basket_order),0) AS value FROM materials').get() as { value: number }).value;
      for (const id of input.materialIds) {
        const material = get({ materialId: id });
        if (input.action === 'include' && !material.inBasket)
          db.prepare('UPDATE materials SET in_basket=1,basket_order=? WHERE id=?').run(++tail, id);
        if (input.action === 'include') db.prepare('DELETE FROM pending_captures WHERE material_id=?').run(id);
        if (input.action === 'remove') db.prepare('UPDATE materials SET in_basket=0 WHERE id=?').run(id);
      }
      db.prepare("UPDATE library_meta SET value=value+1 WHERE key='basket_revision'").run();
      return { basketRevision: revision() };
    })(),
  };
}
