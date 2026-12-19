import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import type { SyncItem } from 'src/dtos/sync.dto.js';
import { SyncEntityType } from 'src/enum.js';
import { waitForDrain } from 'src/utils/response.js';
import { serialize, type SerializeOptions } from 'src/utils/sync.js';

export class SyncStreamTiming {
  readonly id = randomUUID();
  readonly startedAt = performance.now();
  stage = 'prepare';
  stageStartedAt = this.startedAt;
  firstRecordMs: number | undefined;
  records = 0;
  bytes = 0;
  writeMs = 0;
  drainMs = 0;
  drainStartedAt: number | undefined;

  constructor(private readonly log: (message: string) => void) {}

  report(event: string) {
    this.log(`Sync stream timing ${JSON.stringify({ request: this.id, event, ...this.summary() })}`);
  }

  finishStage() {
    if (this.records > 0 || performance.now() - this.stageStartedAt >= 250) {
      this.report('stage');
    }
  }

  startStage(stage: string) {
    this.stage = stage;
    this.stageStartedAt = performance.now();
    this.firstRecordMs = undefined;
    this.records = 0;
    this.bytes = 0;
    this.writeMs = 0;
    this.drainMs = 0;
  }

  private summary() {
    const now = performance.now();
    return {
      stage: this.stage,
      elapsedMs: Math.round(now - this.startedAt),
      stageMs: Math.round(now - this.stageStartedAt),
      firstRecordMs: this.firstRecordMs,
      records: this.records,
      bytes: this.bytes,
      writeMs: Math.round(this.writeMs),
      drainMs: Math.round(this.drainMs + (this.drainStartedAt === undefined ? 0 : now - this.drainStartedAt)),
    };
  }
}

const timings = new WeakMap<Writable, SyncStreamTiming>();

export function startSyncTiming(response: Writable, log: (message: string) => void) {
  const timing = new SyncStreamTiming(log);
  timings.set(response, timing);
  const finish = () => {
    response.off('close', close);
    timing.report('finish');
  };
  const close = () => {
    response.off('finish', finish);
    timing.report(response.writableFinished ? 'finish' : 'close');
  };
  response.once('finish', finish);
  response.once('close', close);
  timing.report('start');
  return timing;
}

export function stopSyncTiming(response: Writable) {
  timings.delete(response);
}

export async function writeSyncItem<T extends keyof SyncItem, D extends SyncItem[T]>(
  response: Writable,
  item: SerializeOptions<T, D>,
) {
  const timing = timings.get(response);
  if (
    timing &&
    timing.firstRecordMs === undefined &&
    item.type !== SyncEntityType.SyncAckV1 &&
    item.type !== SyncEntityType.SyncCompleteV1 &&
    item.type !== SyncEntityType.SyncResetV1
  ) {
    timing.firstRecordMs = Math.round(performance.now() - timing.stageStartedAt);
  }

  const payload = serialize(item);
  const writeStartedAt = timing ? performance.now() : 0;
  const ready = response.write(payload);
  if (timing) {
    timing.writeMs += performance.now() - writeStartedAt;
    timing.records++;
    timing.bytes += Buffer.byteLength(payload);
  }

  if (ready) {
    return;
  }
  if (timing) {
    timing.drainStartedAt = performance.now();
  }
  try {
    await waitForDrain(response);
  } finally {
    if (timing?.drainStartedAt !== undefined) {
      timing.drainMs += performance.now() - timing.drainStartedAt;
      timing.drainStartedAt = undefined;
    }
  }
}
