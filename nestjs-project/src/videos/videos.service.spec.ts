import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { PG_BOSS } from '../queue/queue.constants';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  InvalidPartNumberException,
  UploadSessionExpiredException,
  VideoNotAvailableException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoNotUploadingException,
} from './videos.exceptions';
import {
  attachmentDisposition,
  titleFromFileName,
  VideosService,
} from './videos.service';

const publicIdCollision = () =>
  new QueryFailedError('INSERT INTO videos', [], {
    code: '23505',
    constraint: 'UQ_videos_public_id',
  } as unknown as Error);

describe('titleFromFileName', () => {
  it.each([
    ['aula.mp4', 'aula'],
    ['aula.final.mov', 'aula.final'],
    ['sem-extensao', 'sem-extensao'],
  ])('should turn %s into %s', (fileName, title) => {
    expect(titleFromFileName(fileName)).toBe(title);
  });
});

describe('attachmentDisposition', () => {
  it('should keep a plain ASCII name and add the UTF-8 form', () => {
    expect(attachmentDisposition('aula.mp4')).toBe(
      `attachment; filename="aula.mp4"; filename*=UTF-8''aula.mp4`,
    );
  });

  it('should neutralize quotes and non-ASCII in the fallback name', () => {
    expect(attachmentDisposition('aula "1" ç.mp4')).toBe(
      `attachment; filename="aula _1_ _.mp4"; filename*=UTF-8''aula%20%221%22%20%C3%A7.mp4`,
    );
  });
});

describe('VideosService', () => {
  let service: VideosService;
  const videoRepository = {
    create: jest.fn((row: Partial<Video>) => row),
    save: jest.fn<Promise<Partial<Video>>, [Partial<Video>]>(),
    findOne: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
    listParts: jest.fn(),
    presignGetObject: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    videoRepository.create.mockImplementation((row: Partial<Video>) => row);
    videoRepository.save.mockImplementation((row: Partial<Video>) =>
      Promise.resolve(row),
    );
    channelsService.findByUserId.mockResolvedValue({ id: 'channel-1' });
    storageService.createMultipartUpload.mockResolvedValue('upload-1');

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        { provide: PG_BOSS, useValue: { send: jest.fn() } },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('startUpload', () => {
    const dto = {
      fileName: 'aula.mp4',
      sizeBytes: 104857600,
      contentType: 'video/mp4',
    };

    it('should derive title and part layout and return the open session', async () => {
      const result = await service.startUpload('user-1', dto);

      expect(result).toMatchObject({
        title: 'aula',
        status: 'draft',
        processingStatus: 'uploading',
        sizeBytes: 104857600,
        partSize: 67108864,
        partCount: 2,
      });
      expect(result.publicId).toHaveLength(11);
      const saved = videoRepository.save.mock.calls[0][0];
      expect(saved.channel_id).toBe('channel-1');
      expect(saved.upload_id).toBe('upload-1');
      expect(saved.original_key).toBe(`videos/${saved.id}/original`);
    });

    it('should compute 160 parts for a 10 GiB file', async () => {
      const result = await service.startUpload('user-1', {
        ...dto,
        sizeBytes: 10737418240,
      });

      expect(result.partCount).toBe(160);
    });

    it('should create the multipart before inserting the row', async () => {
      await service.startUpload('user-1', dto);

      expect(
        storageService.createMultipartUpload.mock.invocationCallOrder[0],
      ).toBeLessThan(videoRepository.save.mock.invocationCallOrder[0]);
    });

    it('should retry with a new public_id when the unique constraint collides', async () => {
      videoRepository.save
        .mockRejectedValueOnce(publicIdCollision())
        .mockImplementationOnce((row: Partial<Video>) => Promise.resolve(row));

      await service.startUpload('user-1', dto);

      expect(videoRepository.save).toHaveBeenCalledTimes(2);
      const firstId = videoRepository.save.mock.calls[0][0].public_id;
      const secondId = videoRepository.save.mock.calls[1][0].public_id;
      expect(secondId).not.toBe(firstId);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should abort the multipart and rethrow when the insert fails for another reason', async () => {
      const failure = new Error('database down');
      videoRepository.save.mockRejectedValueOnce(failure);

      await expect(service.startUpload('user-1', dto)).rejects.toBe(failure);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original$/),
        'upload-1',
      );
    });

    it('should still surface the insert error when the best-effort abort also fails', async () => {
      const failure = new Error('database down');
      videoRepository.save.mockRejectedValueOnce(failure);
      storageService.abortMultipartUpload.mockRejectedValueOnce(
        new Error('storage down'),
      );

      await expect(service.startUpload('user-1', dto)).rejects.toBe(failure);
    });
  });

  describe('upload session operations', () => {
    const openVideo = (overrides: Partial<Video> = {}): Video =>
      ({
        id: 'video-1',
        public_id: 'abcdefghijk',
        channel_id: 'channel-1',
        processing_status: 'uploading',
        upload_id: 'upload-1',
        part_size: 67108864,
        part_count: 2,
        original_key: 'videos/video-1/original',
        upload_expires_at: new Date(Date.now() + 3600 * 1000),
        ...overrides,
      }) as Video;

    beforeEach(() => {
      storageService.presignUploadPart.mockImplementation(
        (_key: string, _uploadId: string, partNumber: number) =>
          Promise.resolve({
            url: `https://storage/part-${partNumber}`,
            expiresAt: new Date(),
          }),
      );
      storageService.listParts.mockResolvedValue([
        { partNumber: 1, size: 67108864, etag: '"e1"' },
      ]);
    });

    it('should scope the lookup to the caller channel', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());

      await service.requestPartUrls('user-1', 'abcdefghijk', {
        partNumbers: [1],
      });

      expect(videoRepository.findOne).toHaveBeenCalledWith({
        where: { public_id: 'abcdefghijk', channel_id: 'channel-1' },
      });
    });

    it('should presign one URL per requested part', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());

      const result = await service.requestPartUrls('user-1', 'abcdefghijk', {
        partNumbers: [1, 2],
      });

      expect(result.parts.map((part) => part.partNumber)).toEqual([1, 2]);
      expect(storageService.presignUploadPart).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
        2,
      );
    });

    it('should reject a part number above part_count without presigning', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());

      await expect(
        service.requestPartUrls('user-1', 'abcdefghijk', { partNumbers: [3] }),
      ).rejects.toBeInstanceOf(InvalidPartNumberException);
      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should report VIDEO_NOT_FOUND for another channel without touching storage', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      await expect(
        service.listUploadedParts('user-2', 'abcdefghijk'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(storageService.listParts).not.toHaveBeenCalled();
    });

    it('should report UPLOAD_SESSION_EXPIRED once upload_expires_at has passed', async () => {
      videoRepository.findOne.mockResolvedValue(
        openVideo({ upload_expires_at: new Date(Date.now() - 1000) }),
      );

      await expect(
        service.requestPartUrls('user-1', 'abcdefghijk', { partNumbers: [1] }),
      ).rejects.toBeInstanceOf(UploadSessionExpiredException);
    });

    it('should report UPLOAD_SESSION_EXPIRED for a swept session', async () => {
      videoRepository.findOne.mockResolvedValue(
        openVideo({ processing_status: 'upload_expired', upload_id: null }),
      );

      await expect(
        service.listUploadedParts('user-1', 'abcdefghijk'),
      ).rejects.toBeInstanceOf(UploadSessionExpiredException);
    });

    it('should report VIDEO_NOT_UPLOADING once the upload was completed', async () => {
      videoRepository.findOne.mockResolvedValue(
        openVideo({ processing_status: 'queued', upload_id: null }),
      );

      await expect(
        service.requestPartUrls('user-1', 'abcdefghijk', { partNumbers: [1] }),
      ).rejects.toBeInstanceOf(VideoNotUploadingException);
    });

    it('should return the confirmed parts with the session layout', async () => {
      videoRepository.findOne.mockResolvedValue(openVideo());

      const result = await service.listUploadedParts('user-1', 'abcdefghijk');

      expect(result).toMatchObject({
        partSize: 67108864,
        partCount: 2,
        parts: [{ partNumber: 1, size: 67108864, etag: '"e1"' }],
      });
    });
  });

  describe('read operations', () => {
    const ownedVideo = (overrides: Partial<Video> = {}): Partial<Video> => ({
      id: 'video-1',
      public_id: 'abcdefghijk',
      channel_id: 'channel-1',
      title: 'aula',
      status: 'draft',
      processing_status: 'ready',
      size_bytes: 1024,
      content_type: 'video/mp4',
      original_file_name: 'aula.mp4',
      original_key: 'videos/video-1/original',
      thumbnail_key: 'videos/video-1/thumbnail.jpg',
      duration_seconds: 2,
      metadata: null,
      processing_error: null,
      created_at: new Date('2026-11-28T10:00:00Z'),
      updated_at: new Date('2026-11-28T10:05:00Z'),
      ...overrides,
    });

    beforeEach(() => {
      storageService.presignGetObject.mockResolvedValue({
        url: 'https://storage/signed',
        expiresAt: new Date(),
      });
    });

    it('should map the owner view with hasThumbnail from the thumbnail key', async () => {
      videoRepository.findOne.mockResolvedValue(ownedVideo());

      const result = await service.getOwnedVideo('user-1', 'abcdefghijk');

      expect(result).toMatchObject({
        publicId: 'abcdefghijk',
        processingStatus: 'ready',
        durationSeconds: 2,
        hasThumbnail: true,
        processingError: null,
        createdAt: '2026-11-28T10:00:00.000Z',
      });
      expect(videoRepository.findOne).toHaveBeenCalledWith({
        where: { public_id: 'abcdefghijk', channel_id: 'channel-1' },
      });
    });

    it('should return 404 for a video of another channel before any storage call', async () => {
      videoRepository.findOne.mockResolvedValue(null);

      for (const call of [
        () => service.getOwnedVideo('user-2', 'abcdefghijk'),
        () => service.getPlaybackUrl('user-2', 'abcdefghijk'),
        () => service.getDownloadUrl('user-2', 'abcdefghijk'),
        () => service.getThumbnailUrl('user-2', 'abcdefghijk'),
      ]) {
        await expect(call()).rejects.toBeInstanceOf(VideoNotFoundException);
      }
      expect(storageService.presignGetObject).not.toHaveBeenCalled();
    });

    it.each(['queued', 'processing', 'ready', 'failed'] as const)(
      'should presign playback of the original when %s',
      async (processingStatus) => {
        videoRepository.findOne.mockResolvedValue(
          ownedVideo({ processing_status: processingStatus }),
        );

        await expect(
          service.getPlaybackUrl('user-1', 'abcdefghijk'),
        ).resolves.toEqual({ url: 'https://storage/signed', statusCode: 302 });
        expect(storageService.presignGetObject).toHaveBeenCalledWith(
          'videos/video-1/original',
        );
      },
    );

    it.each(['uploading', 'upload_expired'] as const)(
      'should refuse playback and download while %s',
      async (processingStatus) => {
        videoRepository.findOne.mockResolvedValue(
          ownedVideo({ processing_status: processingStatus }),
        );

        await expect(
          service.getPlaybackUrl('user-1', 'abcdefghijk'),
        ).rejects.toBeInstanceOf(VideoNotAvailableException);
        await expect(
          service.getDownloadUrl('user-1', 'abcdefghijk'),
        ).rejects.toBeInstanceOf(VideoNotAvailableException);
      },
    );

    it('should presign the download with an attachment disposition', async () => {
      videoRepository.findOne.mockResolvedValue(ownedVideo());

      await service.getDownloadUrl('user-1', 'abcdefghijk');

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/original',
        { contentDisposition: attachmentDisposition('aula.mp4') },
      );
    });

    it.each(['uploading', 'queued', 'processing', 'failed'] as const)(
      'should refuse the thumbnail while %s',
      async (processingStatus) => {
        videoRepository.findOne.mockResolvedValue(
          ownedVideo({
            processing_status: processingStatus,
            thumbnail_key: null,
          }),
        );

        await expect(
          service.getThumbnailUrl('user-1', 'abcdefghijk'),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
      },
    );

    it('should presign the thumbnail once ready', async () => {
      videoRepository.findOne.mockResolvedValue(ownedVideo());

      await expect(
        service.getThumbnailUrl('user-1', 'abcdefghijk'),
      ).resolves.toEqual({ url: 'https://storage/signed', statusCode: 302 });
      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/thumbnail.jpg',
      );
    });
  });
});
