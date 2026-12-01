import { Injectable } from '@nestjs/common';
import type { Kysely, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { GenerateSql } from 'src/decorators.js';
import { SourceType } from 'src/enum.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import type { DB } from 'src/schema/index.js';
import type { UserTable } from 'src/schema/tables/user.table.js';
import { anyUuid } from 'src/utils/database.js';

@Injectable()
export class MlPolicyRepository {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private users: UserRepository,
  ) {}

  @GenerateSql()
  getExcludedFromMlIds() {
    return this.db
      .selectFrom('user')
      .select('user.id')
      .where('user.excludeFromMl', '=', true)
      .execute()
      .then((users) => users.map(({ id }) => id));
  }

  async isExcludedFromMl(id: string): Promise<boolean> {
    const user = await this.db.selectFrom('user').select('excludeFromMl').where('id', '=', id).executeTakeFirst();
    return user?.excludeFromMl ?? true;
  }

  async updateAndClearMlResults(id: string, dto: Updateable<UserTable>) {
    return this.db.transaction().execute(async (trx) => {
      const user = await this.users.update(id, dto, trx);
      const assets = trx.selectFrom('asset').select('id').where('ownerId', '=', id);
      const faces = trx.selectFrom('asset_face').where('ownerId', '=', id);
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
        .where('ownerId', '=', id)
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
