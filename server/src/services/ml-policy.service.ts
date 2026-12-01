import { Injectable } from '@nestjs/common';
import type { Updateable } from 'kysely';
import { DatabaseLock, JobStatus } from 'src/enum.js';
import type { AssetRepository } from 'src/repositories/asset.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { MlPolicyRepository } from 'src/repositories/ml-policy.repository.js';
import type { UserTable } from 'src/schema/tables/user.table.js';
import { batched } from 'src/utils/misc.js';

@Injectable()
export class MlPolicyService {
  constructor(
    private policy: MlPolicyRepository,
    private database: DatabaseRepository,
  ) {}

  async *eligibleBatches<T extends { ownerId: string }>(items: AsyncIterable<T>) {
    const excluded = new Set(await this.policy.getExcludedFromMlIds());
    for await (const batch of batched(items)) {
      const eligible = batch.filter(({ ownerId }) => !excluded.has(ownerId));
      if (eligible.length > 0) {
        yield eligible;
      }
    }
  }

  async eligibleAssetIds(ids: string[], assets: AssetRepository) {
    const excluded = new Set(await this.policy.getExcludedFromMlIds());
    if (excluded.size === 0) {
      return ids;
    }
    const records = await assets.getByIds(ids);
    const skipped = new Set(records.filter(({ ownerId }) => excluded.has(ownerId)).map(({ id }) => id));
    return ids.filter((id) => !skipped.has(id));
  }

  isExcluded(ownerId: string) {
    return this.policy.isExcludedFromMl(ownerId);
  }

  withEnabled<T>(ownerId: string, write: () => Promise<T>): Promise<T | JobStatus.Skipped> {
    return this.database.withLock(
      DatabaseLock.UserMlResults,
      async () => ((await this.isExcluded(ownerId)) ? JobStatus.Skipped : write()),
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
