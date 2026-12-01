import { Injectable } from '@nestjs/common';
import type { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { AlbumUserRole, AssetStatus, AssetVisibility } from 'src/enum.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import type { DB } from 'src/schema/index.js';
import type { SmartAlbumRuleTable } from 'src/schema/tables/smart-album-rule.table.js';
import { anyUuid, asUuid } from 'src/utils/database.js';

const smartAlbumRuleColumns = ['albumId', 'startDate', 'endDate', 'ownerIds', 'createdAt', 'updatedAt'] as const;

@Injectable()
export class SmartAlbumRepository {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private albumRepository: AlbumRepository,
  ) {}

  async reconcileSmartAlbum(albumId: string): Promise<boolean> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const rule = await trx
          .selectFrom('smart_album_rule')
          .select(smartAlbumRuleColumns)
          .where('albumId', '=', albumId)
          .forUpdate()
          .executeTakeFirst();
        if (!rule) {
          return false;
        }

        const { ownerIds, startDate, endDate } = rule;
        const matching = trx
          .selectFrom('asset')
          .where('asset.deletedAt', 'is', null)
          .where('asset.status', '=', AssetStatus.Active)
          .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
          .where('asset.ownerId', '=', anyUuid(ownerIds))
          .$if(!!startDate, (qb) => qb.where('asset.fileCreatedAt', '>=', startDate!))
          .$if(!!endDate, (qb) => qb.where('asset.fileCreatedAt', '<=', endDate!));

        const added = await trx
          .insertInto('album_asset')
          .columns(['albumId', 'assetId'])
          .expression(
            matching
              .select([asUuid(albumId).as('albumId'), 'asset.id as assetId'])
              .where(({ not, exists, selectFrom }) =>
                not(
                  exists(
                    selectFrom('album_asset')
                      .select('assetId')
                      .where('albumId', '=', albumId)
                      .whereRef('assetId', '=', 'asset.id'),
                  ),
                ),
              ),
          )
          .onConflict((oc) => oc.columns(['albumId', 'assetId']).doNothing())
          .executeTakeFirst();
        const removed = await trx
          .deleteFrom('album_asset')
          .where('albumId', '=', albumId)
          .where('assetId', 'not in', matching.select('asset.id'))
          .executeTakeFirst();

        const changed = (added.numInsertedOrUpdatedRows ?? 0n) > 0n || removed.numDeletedRows > 0n;
        if (changed) {
          await this.albumRepository.updateThumbnails(trx, albumId);
        }
        return changed;
      });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getSmartAlbumRule(albumId: string) {
    return this.db
      .selectFrom('smart_album_rule')
      .select(smartAlbumRuleColumns)
      .where('albumId', '=', albumId)
      .executeTakeFirst();
  }

  @GenerateSql()
  getSmartAlbumRules() {
    return this.db.selectFrom('smart_album_rule').select(smartAlbumRuleColumns).execute();
  }

  upsertSmartAlbumRule(rule: Insertable<SmartAlbumRuleTable>) {
    return this.db.transaction().execute(async (trx) => {
      const { albumId, ownerIds } = rule;
      const album = await trx
        .selectFrom('album')
        .select('id')
        .where('id', '=', albumId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
      if (!album) {
        return;
      }

      const saved = await trx
        .insertInto('smart_album_rule')
        .values(rule)
        .onConflict((oc) =>
          oc.column('albumId').doUpdateSet((eb) => ({
            startDate: eb.ref('excluded.startDate'),
            endDate: eb.ref('excluded.endDate'),
            ownerIds: eb.ref('excluded.ownerIds'),
          })),
        )
        .returning(smartAlbumRuleColumns)
        .executeTakeFirstOrThrow();

      await this.deleteSmartAlbumGrants(trx, albumId, ownerIds);
      if (ownerIds.length > 0) {
        await trx
          .insertInto('album_user')
          .values(ownerIds.map((userId) => ({ albumId, userId, role: AlbumUserRole.Editor, smartAlbumManaged: true })))
          .onConflict((oc) => oc.columns(['albumId', 'userId']).doNothing())
          .execute();
      }

      return saved;
    });
  }

  async deleteSmartAlbumRule(albumId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const rule = await trx
        .deleteFrom('smart_album_rule')
        .where('albumId', '=', albumId)
        .returning('albumId')
        .executeTakeFirst();
      if (rule) {
        await this.deleteSmartAlbumGrants(trx, albumId, []);
      }
    });
  }

  private async deleteSmartAlbumGrants(db: Kysely<DB>, albumId: string, keepUserIds: string[]): Promise<void> {
    await db
      .deleteFrom('album_user')
      .where('albumId', '=', albumId)
      .where('smartAlbumManaged', '=', true)
      .where('role', '=', AlbumUserRole.Editor)
      .$if(keepUserIds.length > 0, (qb) => qb.where((eb) => eb.not(eb('userId', '=', anyUuid(keepUserIds)))))
      .execute();
  }
}
