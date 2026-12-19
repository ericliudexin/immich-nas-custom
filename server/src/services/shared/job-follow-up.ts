import { JobName, JobStatus } from 'src/enum.js';
import type { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import type { JobItem } from 'src/types.js';

export function shouldRunFollowUp(job: JobItem, status: JobStatus, assets: AssetJobRepository) {
  // A bulk scan can skip an unchanged sidecar even when the asset still needs metadata.
  if (job.name === JobName.SidecarCheck && status === JobStatus.Skipped && !job.data.source) {
    return assets.needsMetadataExtraction(job.data.id);
  }

  return status === JobStatus.Success || status === JobStatus.Skipped;
}
