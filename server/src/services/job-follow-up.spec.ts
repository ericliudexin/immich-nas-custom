import { AssetType, ImmichWorker, JobName, JobStatus, QueueName } from 'src/enum.js';
import { JobService } from 'src/services/job.service.js';
import type { JobItem } from 'src/types.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe('Sidecar and machine learning follow-up jobs', () => {
  let sut: JobService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(JobService));

    mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
  });

  it.each([false, true])(
    'should check whether metadata is needed after an unchanged bulk sidecar check (%s)',
    async (needed) => {
      const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1' } };
      mocks.job.run.mockResolvedValue(JobStatus.Skipped);
      mocks.assetJob.needsMetadataExtraction.mockResolvedValue(needed);

      await sut.onJobRun(QueueName.Sidecar, job);

      expect(mocks.assetJob.needsMetadataExtraction).toHaveBeenCalledWith(job.data.id);
      if (needed) {
        expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
          name: JobName.AssetExtractMetadata,
          data: job.data,
        });
      } else {
        expect(mocks.job.queue).not.toHaveBeenCalled();
      }
    },
  );

  it('should extract metadata after a bulk sidecar check changes a file association', async () => {
    const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1' } };
    mocks.job.run.mockResolvedValue(JobStatus.Success);

    await sut.onJobRun(QueueName.Sidecar, job);

    expect(mocks.assetJob.needsMetadataExtraction).not.toHaveBeenCalled();
    expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({ name: JobName.AssetExtractMetadata, data: job.data });
  });

  it('should not queue machine learning jobs when the asset owner is excluded from ML', async () => {
    const asset = AssetFactory.create({ id: 'asset-1', type: AssetType.Video });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset] as any);
    mocks.mlPolicy.isExcludedFromMl.mockResolvedValue(true);
    mocks.job.run.mockResolvedValue(JobStatus.Success);

    await sut.onJobRun(QueueName.BackgroundTask, {
      name: JobName.AssetGenerateThumbnails,
      data: { id: 'asset-1', source: 'upload' },
    });

    expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.AssetEncodeVideo, data: expect.anything() }]);
  });
});
