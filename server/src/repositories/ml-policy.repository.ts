import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { SourceType } from 'src/enum.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import type { DB } from 'src/schema/index.js';
import type { UserTable } from 'src/schema/tables/user.table.js';
import { anyUuid } from 'src/utils/database.js';

function folderMatches(folders: ReturnType<typeof sql.ref> | string[]) {
  return sql<boolean>`EXISTS (SELECT 1 FROM unnest(${folders}::text[]) AS folder WHERE starts_with("asset"."originalPath", rtrim(folder, '/') || '/'))`;
}

@Injectable()
export class MlPolicyRepository {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private users: UserRepository,
  ) {}

  private excludedAssets() {
    return this.db
      .selectFrom('asset')
      .innerJoin('user', 'user.id', 'asset.ownerId')
      .select('asset.id')
      .where((eb) => eb.or([eb('user.excludeFromMl', '=', true), folderMatches(sql.ref('user.mlExcludedFolders'))]));
  }

  async getExcludedAssetIds(ids: string[]) {
    const rows = await this.excludedAssets().where('asset.id', '=', anyUuid(ids)).execute();
    return rows.map(({ id }) => id);
  }

  async isExcludedFromMl(ownerId: string, assetId: string) {
    return !!(await this.excludedAssets()
      .where('asset.ownerId', '=', ownerId)
      .where('asset.id', '=', assetId)
      .executeTakeFirst());
  }

  async updateAndClearMlResults(id: string, dto: Updateable<UserTable>) {
    return this.db.transaction().execute(async (trx) => {
      const user = await this.users.update(id, dto, trx);
      const assets = trx
        .selectFrom('asset')
        .select('id')
        .where('ownerId', '=', id)
        .$if(!user.excludeFromMl, (qb) => qb.where(folderMatches(user.mlExcludedFolders)));
      const faces = trx.selectFrom('asset_face').where('assetId', 'in', assets);
      const mlFaces = faces.where('sourceType', '=', SourceType.MachineLearning);
      const groups = await mlFaces.select('personGroupId').distinct().where('personGroupId', 'is not', null).execute();

      await trx.deleteFrom('asset_ocr').where('assetId', 'in', assets).execute();
      await trx.deleteFrom('ocr_search').where('assetId', 'in', assets).execute();
      await trx.deleteFrom('smart_search').where('assetId', 'in', assets).execute();
      // Detection can also generate embeddings for manually or externally marked faces.
      await trx
        .deleteFrom('face_search')
        .where('faceId', 'in', faces.select('id').where('sourceType', '!=', SourceType.MachineLearning))
        .execute();
      await trx.deleteFrom('asset_face').where('id', 'in', mlFaces.select('id')).execute();

      await trx
        .updateTable('asset')
        .set({ duplicateId: null })
        .where('id', 'in', assets)
        .where('duplicateId', 'is not', null)
        .execute();
      await trx
        .updateTable('asset_job_status')
        .set({ ocrAt: null, facesRecognizedAt: null, duplicatesDetectedAt: null })
        .where('assetId', 'in', assets)
        .where((eb) =>
          eb.or([
            eb('ocrAt', 'is not', null),
            eb('facesRecognizedAt', 'is not', null),
            eb('duplicatesDetectedAt', 'is not', null),
          ]),
        )
        .execute();

      const groupIds = groups.map(({ personGroupId }) => personGroupId).filter((id) => id !== null);
      const removedPeople =
        groupIds.length === 0
          ? []
          : await trx
              .deleteFrom('person')
              .where('ownerId', '=', id)
              .where('personGroupId', '=', anyUuid(groupIds))
              .where(({ not, exists, selectFrom }) =>
                not(
                  exists(
                    selectFrom('asset_face')
                      .select('id')
                      .whereRef('ownerId', '=', 'person.ownerId')
                      .whereRef('personGroupId', '=', 'person.personGroupId'),
                  ),
                ),
              )
              .returning('thumbnailPath')
              .execute();

      return { user, thumbnails: removedPeople.map(({ thumbnailPath }) => thumbnailPath).filter(Boolean) };
    });
  }
}
