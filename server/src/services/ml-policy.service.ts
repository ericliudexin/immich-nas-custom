import { Injectable } from '@nestjs/common';
import type { Updateable } from 'kysely';
import { DatabaseLock, JobName, JobStatus } from 'src/enum.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { MlPolicyRepository } from 'src/repositories/ml-policy.repository.js';
import type { UserTable } from 'src/schema/tables/user.table.js';
import type { JobItem, JobOf } from 'src/types.js';
import { batched } from 'src/utils/misc.js';

@Injectable()
export class MlPolicyService {
  constructor(
    private policy: MlPolicyRepository,
    private database: DatabaseRepository,
  ) {}

  async *eligibleBatches<T extends { id: string; assetId?: string }>(items: AsyncIterable<T>) {
    for await (const batch of batched(items)) {
      const excluded = new Set(await this.policy.getExcludedAssetIds(batch.map((item) => item.assetId ?? item.id)));
      const eligible = batch.filter((item) => !excluded.has(item.assetId ?? item.id));
      if (eligible.length > 0) yield eligible;
    }
  }

  async eligibleAssetIds(ids: string[]) {
    const excluded = new Set(await this.policy.getExcludedAssetIds(ids));
    return ids.filter((id) => !excluded.has(id));
  }

  async getAnalysisJobs(
    asset: { id: string; ownerId: string },
    data: JobOf<JobName.AssetGenerateThumbnails>,
  ): Promise<JobItem[]> {
    if (await this.isExcluded(asset.ownerId, asset.id)) {
      return [];
    }

    return [
      { name: JobName.SmartSearch, data },
      { name: JobName.AssetDetectFaces, data },
      { name: JobName.Ocr, data },
    ];
  }

  isExcluded(ownerId: string, assetId: string) {
    return this.policy.isExcludedFromMl(ownerId, assetId);
  }

  withEnabled<T>(ownerId: string, assetId: string, write: () => Promise<T>): Promise<T | JobStatus.Skipped> {
    return this.database.withLock(
      DatabaseLock.UserMlResults,
      async () => ((await this.isExcluded(ownerId, assetId)) ? JobStatus.Skipped : write()),
      ownerId,
    );
  }

  excludeAndClear(ownerId: string, update: Updateable<UserTable>) {
    return this.database.withLock(
      DatabaseLock.UserMlResults,
      () => this.policy.updateAndClearMlResults(ownerId, update),
      ownerId,
    );
  }
}
