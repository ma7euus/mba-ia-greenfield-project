import { Test } from '@nestjs/testing';
import { DataSource, QueryFailedError, type FindOneOptions } from 'typeorm';
import { ChannelsService } from './channels.service';
import { Channel } from './entities/channel.entity';

function makeManager() {
  return {
    findOne: jest
      .fn<Promise<Channel | null>, [typeof Channel, FindOneOptions<Channel>]>()
      .mockResolvedValue(null),
    create: jest.fn((target: typeof Channel, fields: Partial<Channel>) =>
      Object.assign(new target(), fields),
    ),
    save: jest.fn((channel: Channel) => Promise.resolve(channel)),
  };
}

describe('ChannelsService', () => {
  let manager: ReturnType<typeof makeManager>;
  let service: ChannelsService;

  beforeEach(async () => {
    manager = makeManager();
    const module = await Test.createTestingModule({
      providers: [
        ChannelsService,
        {
          provide: DataSource,
          useValue: {
            transaction: (
              callback: (txManager: typeof manager) => Promise<Channel>,
            ) => callback(manager),
          },
        },
      ],
    }).compile();
    service = module.get(ChannelsService);
  });

  describe('createChannel', () => {
    it('derives nickname from email prefix and saves when no collision', async () => {
      const result = await service.createChannel('user-id', 'test@example.com');

      expect(manager.findOne).toHaveBeenCalledWith(Channel, {
        where: { nickname: 'test' },
      });
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(result.nickname).toBe('test');
    });

    it('retries with suffix when pre-check finds existing nickname', async () => {
      manager.findOne.mockResolvedValueOnce(new Channel());

      const result = await service.createChannel('user-id', 'john@example.com');

      expect(manager.findOne).toHaveBeenCalledTimes(2);
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(result.nickname).toMatch(/^john_[a-z0-9]{3}$/);
    });

    it('retries with suffix on concurrent unique constraint violation', async () => {
      const driverError = Object.assign(new Error(), {
        code: '23505',
        detail: 'Key (nickname)=(alice) already exists.',
      });
      manager.save.mockRejectedValueOnce(
        new QueryFailedError('INSERT', [], driverError),
      );

      const result = await service.createChannel(
        'user-id',
        'alice@example.com',
      );

      expect(manager.save).toHaveBeenCalledTimes(2);
      expect(result.nickname).toMatch(/^alice_[a-z0-9]{3}$/);
    });

    it('throws after exhausting max retries', async () => {
      manager.findOne.mockResolvedValue(new Channel());

      await expect(
        service.createChannel('user-id', 'bob@example.com'),
      ).rejects.toThrow(
        'Nickname conflict could not be resolved after max retries',
      );
    });

    it('re-throws non-unique-constraint errors immediately', async () => {
      manager.save.mockRejectedValue(new Error('Connection lost'));

      await expect(
        service.createChannel('user-id', 'carol@example.com'),
      ).rejects.toThrow('Connection lost');
      expect(manager.save).toHaveBeenCalledTimes(1);
    });
  });
});
