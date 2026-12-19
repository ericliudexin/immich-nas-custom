import { AssetJobName } from 'src/dtos/asset.dto.js';
import { AssetVisibility, ImmichWorker, JobName, JobStatus } from 'src/enum.js';
import { AssetService } from 'src/services/asset.service.js';
import { DuplicateService } from 'src/services/duplicate.service.js';
import { OcrService } from 'src/services/ocr.service.js';
import { PersonService } from 'src/services/person.service.js';
import { SmartInfoService } from 'src/services/smart-info.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { makeStream, newTestService } from 'test/utils.js';

describe('Machine learning exclusions', () => {
  describe(AssetService.name, () => {
    it('should not run the refresh faces job for a user excluded from machine learning', async () => {
      const { sut, mocks } = newTestService(AssetService);
      const asset = AssetFactory.create({ id: 'asset-1' });
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.asset.getByIds.mockResolvedValue([asset]);
      mocks.mlPolicy.getExcludedAssetIds.mockResolvedValue([asset.id]);

      await sut.run(authStub.admin, { assetIds: ['asset-1'], name: AssetJobName.REFRESH_FACES });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([]);
    });
  });

  describe(DuplicateService.name, () => {
    it('should not queue assets of users excluded from machine learning', async () => {
      const { sut, mocks } = newTestService(DuplicateService);
      const excluded = AssetFactory.create();
      const kept = AssetFactory.create();
      mocks.assetJob.streamForSearchDuplicates.mockReturnValue(makeStream([excluded, kept]));
      mocks.mlPolicy.getExcludedAssetIds.mockResolvedValue([excluded.id]);

      await sut.handleQueueSearchDuplicates({});

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectDuplicates,
          data: { id: kept.id },
        },
      ]);
    });
  });

  describe(OcrService.name, () => {
    it('should not queue assets of users excluded from machine learning', async () => {
      const { sut, mocks } = newTestService(OcrService);
      mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
      const excluded = AssetFactory.create();
      const kept = AssetFactory.create();
      mocks.assetJob.streamForOcrJob.mockReturnValue(makeStream([excluded, kept]));
      mocks.mlPolicy.getExcludedAssetIds.mockResolvedValue([excluded.id]);

      await sut.handleQueueOcr({ force: false });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.Ocr, data: { id: kept.id } }]);
    });

    it('should discard finished OCR results if the account was excluded during inference', async () => {
      const { sut, mocks } = newTestService(OcrService);
      mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
      const asset = AssetFactory.create();
      mocks.assetJob.getForOcr.mockResolvedValue({
        ownerId: asset.ownerId,
        visibility: AssetVisibility.Timeline,
        previewFile: 'preview.jpg',
      });
      mocks.mlPolicy.isExcludedFromMl.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      mocks.machineLearning.ocr.mockResolvedValue({ box: [], boxScore: [], text: [], textScore: [] });

      await expect(sut.handleOcr({ id: asset.id })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.machineLearning.ocr).toHaveBeenCalled();
      expect(mocks.ocr.upsert).not.toHaveBeenCalled();
      expect(mocks.asset.upsertJobStatus).not.toHaveBeenCalled();
    });
  });

  describe(PersonService.name, () => {
    it('should not queue assets of users excluded from machine learning', async () => {
      const { sut, mocks } = newTestService(PersonService);
      const excluded = AssetFactory.create();
      const kept = AssetFactory.create();
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([excluded, kept]));
      mocks.mlPolicy.getExcludedAssetIds.mockResolvedValue([excluded.id]);

      await sut.handleQueueDetectFaces({ force: false });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.AssetDetectFaces, data: { id: kept.id } }]);
    });
  });

  describe(SmartInfoService.name, () => {
    it('should not queue assets of users excluded from machine learning', async () => {
      const { sut, mocks } = newTestService(SmartInfoService);
      mocks.asset.getByIds.mockResolvedValue([AssetFactory.create()]);
      mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
      const excluded = AssetFactory.create();
      const kept = AssetFactory.create();
      mocks.assetJob.streamForEncodeClip.mockReturnValue(makeStream([excluded, kept]));
      mocks.mlPolicy.getExcludedAssetIds.mockResolvedValue([excluded.id]);

      await sut.handleQueueEncodeClip({ force: false });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SmartSearch, data: { id: kept.id } }]);
    });
  });
});
