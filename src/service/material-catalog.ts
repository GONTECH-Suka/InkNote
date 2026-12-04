import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { BusinessError } from './errors';
import { normalizeMaterialName, type MaterialCollection } from '../shared/materials';
import type { MembershipChange } from '../shared/note-catalog';

export function createMaterialCatalog(db: Database.Database) {
  function requireCollection(id: string) {
    if (!db.prepare('SELECT id FROM material_collections WHERE id=?').get(id)) throw new BusinessError('MATERIAL_COLLECTION_NOT_FOUND');
  }
  function nameFor(input: string, except = '') {
    const name = normalizeMaterialName(input);
    if (!name) throw new BusinessError('INVALID_MATERIAL_COLLECTION_NAME');
    if (db.prepare('SELECT id FROM material_collections WHERE name=? AND id<>?').get(name, except)) throw new BusinessError('MATERIAL_COLLECTION_NAME_EXISTS');
    return name;
  }
  return {
    list(_input: Record<string, never>): MaterialCollection[] {
      return db.prepare(`SELECT id,name,(SELECT count(*) FROM material_collection_memberships r JOIN materials m ON m.id=r.material_id
        WHERE r.collection_id=c.id AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM pending_captures p WHERE p.material_id=m.id)) AS materialCount FROM material_collections c ORDER BY name COLLATE NOCASE,id`).all() as MaterialCollection[];
    },
    create({ name: input }: { name: string }): MaterialCollection {
      const name = nameFor(input), id = randomUUID(); db.prepare('INSERT INTO material_collections(id,name) VALUES (?,?)').run(id, name);
      return { id, name, materialCount: 0 };
    },
    rename({ collectionId, name: input }: { collectionId: string; name: string }) {
      requireCollection(collectionId); const name = nameFor(input, collectionId);
      db.prepare('UPDATE material_collections SET name=? WHERE id=?').run(name, collectionId); return { id: collectionId, name };
    },
    remove({ collectionId }: { collectionId: string }) { db.prepare('DELETE FROM material_collections WHERE id=?').run(collectionId); return { collectionId }; },
    updateMemberships: db.transaction(({ materialIds, changes }: { materialIds: string[]; changes: MembershipChange[] }) => {
      if (!materialIds.length || materialIds.length > 200 || new Set(materialIds).size !== materialIds.length || changes.length > 200 || new Set(changes.map(c => c.collectionId)).size !== changes.length) throw new BusinessError('INVALID_SELECTION');
      for (const id of materialIds) if (!db.prepare('SELECT id FROM materials WHERE id=? AND deleted_at IS NULL').get(id)) throw new BusinessError('MATERIAL_NOT_FOUND');
      for (const change of changes) requireCollection(change.collectionId);
      for (const id of materialIds) for (const change of changes) {
        if (change.included) db.prepare('INSERT OR IGNORE INTO material_collection_memberships VALUES (?,?)').run(id, change.collectionId);
        else db.prepare('DELETE FROM material_collection_memberships WHERE material_id=? AND collection_id=?').run(id, change.collectionId);
      }
      return { updated: materialIds.length };
    }),
    bindImported(materialId: string, collectionId?: string) {
      if (collectionId && db.prepare('SELECT id FROM material_collections WHERE id=?').get(collectionId)) db.prepare('INSERT OR IGNORE INTO material_collection_memberships VALUES (?,?)').run(materialId, collectionId);
    },
  };
}
