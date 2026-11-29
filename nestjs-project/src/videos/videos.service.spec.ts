import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { titleFromFileName, VideosService } from './videos.service';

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

describe('VideosService', () => {
  let service: VideosService;
  const videoRepository = {
    create: jest.fn((row: Partial<Video>) => row),
    save: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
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
      const saved = videoRepository.save.mock.calls[0][0] as Video;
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
      const firstId = (videoRepository.save.mock.calls[0][0] as Video)
        .public_id;
      const secondId = (videoRepository.save.mock.calls[1][0] as Video)
        .public_id;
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
});
