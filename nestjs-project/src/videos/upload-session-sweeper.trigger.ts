import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { UploadSessionSweeperService } from './upload-session-sweeper.service';
import { UPLOAD_SWEEPER } from './videos.constants';

/**
 * Schedules the sweep in the API process (phase-03-videos/TD-11). Only the
 * trigger lives here; the logic is in UploadSessionSweeperService. Background
 * tasks log instead of rethrowing, so one failed run does not crash the process.
 */
@Injectable()
export class UploadSessionSweeperTrigger {
  private readonly logger = new Logger(UploadSessionSweeperTrigger.name);

  constructor(private readonly sweeper: UploadSessionSweeperService) {}

  @Interval(UPLOAD_SWEEPER.INTERVAL_MS)
  async run(): Promise<void> {
    try {
      await this.sweeper.sweepExpired();
      await this.sweeper.sweepOrphans();
    } catch (error) {
      this.logger.error(`Upload session sweep failed: ${String(error)}`);
    }
  }
}
