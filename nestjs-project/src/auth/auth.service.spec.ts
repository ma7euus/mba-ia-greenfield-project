import * as argon2 from 'argon2';
import * as crypto from 'crypto';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { FindOneOptions } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import authConfig from '../config/auth.config';
import {
  EmailAlreadyExistsException,
  EmailNotConfirmedException,
  InvalidCredentialsException,
  InvalidTokenException,
  TokenExpiredException,
  TokenReuseDetectedException,
} from '../common/exceptions/domain.exception';
import { MailService } from '../mail/mail.service';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { RefreshToken } from './entities/refresh-token.entity';
import {
  VerificationToken,
  VerificationTokenType,
} from './entities/verification-token.entity';

const mockAuthConfig = {
  jwtSecret: 'test-secret',
  jwtRefreshSecret: 'test-refresh-secret',
  jwtAccessExpiration: '15m',
  jwtRefreshExpiration: '7d',
  confirmationTokenExpirationHours: 1,
  passwordResetTokenExpirationHours: 1,
};

function buildUser(fields: Partial<User> = {}, channelName = 'nick'): User {
  const channel = new Channel();
  channel.name = channelName;
  return Object.assign(
    new User(),
    { id: 'u1', email: 'user@example.com', channel },
    fields,
  );
}

function createUpdateQueryMock() {
  return {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue(undefined),
  };
}

function buildToken<T extends VerificationToken | RefreshToken>(
  tokenType: new () => T,
  fields: Partial<T>,
): T {
  return Object.assign(new tokenType(), fields);
}

function createTokenRepositoryMock<T extends VerificationToken | RefreshToken>(
  entity: new () => T,
) {
  return {
    create: jest.fn((fields: Partial<T>) => buildToken(entity, fields)),
    save: jest.fn((record: T) => Promise.resolve(record)),
    findOne: jest.fn<Promise<T | null>, [FindOneOptions<T>]>(),
    createQueryBuilder: jest.fn(createUpdateQueryMock),
  };
}

type TokenRepositoryMock<T extends VerificationToken | RefreshToken> =
  ReturnType<typeof createTokenRepositoryMock<T>>;

function createUsersServiceMock() {
  return {
    findByEmail: jest.fn<Promise<User | null>, [email: string]>(),
    findByEmailWithChannel: jest.fn<Promise<User | null>, [email: string]>(),
    createUserWithChannel: jest.fn<
      Promise<User>,
      [email: string, password: string]
    >(),
    save: jest.fn((user: User) => Promise.resolve(user)),
  };
}

function createMailServiceMock() {
  return {
    sendConfirmationEmail: jest
      .fn<Promise<void>, Parameters<MailService['sendConfirmationEmail']>>()
      .mockResolvedValue(undefined),
    sendPasswordResetEmail: jest
      .fn<Promise<void>, Parameters<MailService['sendPasswordResetEmail']>>()
      .mockResolvedValue(undefined),
  };
}

describe('AuthService — register', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let mailService: ReturnType<typeof createMailServiceMock>;
  let verificationTokenRepository: TokenRepositoryMock<VerificationToken>;

  beforeEach(async () => {
    const module = await buildTestModule();

    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    mailService = module.get(MailService);
    verificationTokenRepository = module.get(
      getRepositoryToken(VerificationToken),
    );
  });

  it('throws EmailAlreadyExistsException when email is already registered', async () => {
    usersService.findByEmail.mockResolvedValue(
      buildUser({ email: 'test@example.com' }),
    );

    await expect(
      authService.register({
        email: 'test@example.com',
        password: 'password123',
      }),
    ).rejects.toThrow(EmailAlreadyExistsException);
  });

  it('hashes the password before creating the user', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    usersService.createUserWithChannel.mockResolvedValue(
      buildUser({ email: 'new@example.com' }, 'new'),
    );

    await authService.register({
      email: 'new@example.com',
      password: 'plaintext',
    });

    const [, hashedPassword] = usersService.createUserWithChannel.mock.calls[0];
    expect(hashedPassword).not.toBe('plaintext');
    expect(hashedPassword).toMatch(/^\$argon2/);
  });

  it('calls createUserWithChannel with the correct email', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    usersService.createUserWithChannel.mockResolvedValue(
      buildUser({ email: 'new@example.com' }, 'new'),
    );

    await authService.register({
      email: 'new@example.com',
      password: 'password123',
    });

    expect(usersService.createUserWithChannel).toHaveBeenCalledWith(
      'new@example.com',
      expect.any(String),
    );
  });

  it('stores a verification token with EMAIL_CONFIRMATION type', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    usersService.createUserWithChannel.mockResolvedValue(
      buildUser({ email: 'new@example.com' }, 'new'),
    );
    const createdToken = new VerificationToken();
    createdToken.type = VerificationTokenType.EMAIL_CONFIRMATION;
    verificationTokenRepository.create.mockReturnValue(createdToken);

    await authService.register({
      email: 'new@example.com',
      password: 'password123',
    });

    expect(verificationTokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: VerificationTokenType.EMAIL_CONFIRMATION,
        user_id: 'u1',
      }),
    );
    expect(verificationTokenRepository.save).toHaveBeenCalledWith(createdToken);
  });

  it('sends a confirmation email with the raw token', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    usersService.createUserWithChannel.mockResolvedValue(
      buildUser({ email: 'new@example.com' }, 'mynick'),
    );

    await authService.register({
      email: 'new@example.com',
      password: 'password123',
    });

    expect(mailService.sendConfirmationEmail).toHaveBeenCalledWith(
      'new@example.com',
      'mynick',
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
  });

  it('returns the user id and email', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    usersService.createUserWithChannel.mockResolvedValue(
      buildUser({ email: 'new@example.com' }, 'new'),
    );

    const result = await authService.register({
      email: 'new@example.com',
      password: 'password123',
    });

    expect(result).toEqual({ id: 'u1', email: 'new@example.com' });
  });
});

function buildTestModule() {
  return Test.createTestingModule({
    imports: [
      JwtModule.register({
        secret: 'test-secret',
        signOptions: { expiresIn: '15m' },
      }),
    ],
    providers: [
      AuthService,
      {
        provide: UsersService,
        useValue: createUsersServiceMock(),
      },
      {
        provide: MailService,
        useValue: createMailServiceMock(),
      },
      {
        provide: getRepositoryToken(VerificationToken),
        useValue: createTokenRepositoryMock(VerificationToken),
      },
      {
        provide: getRepositoryToken(RefreshToken),
        useValue: createTokenRepositoryMock(RefreshToken),
      },
      {
        provide: authConfig.KEY,
        useValue: mockAuthConfig,
      },
    ],
  }).compile();
}

describe('AuthService — confirm', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let verificationTokenRepository: TokenRepositoryMock<VerificationToken>;

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    verificationTokenRepository = module.get(
      getRepositoryToken(VerificationToken),
    );
  });

  it('marks user as confirmed and token as used for a valid token', async () => {
    const rawToken = 'a'.repeat(64);
    const tokenHash = crypto
      .createHash('sha256')
      .update(rawToken)
      .digest('hex');
    const user = buildUser({ is_confirmed: false });
    const record = buildToken(VerificationToken, {
      token_hash: tokenHash,
      type: VerificationTokenType.EMAIL_CONFIRMATION,
      used_at: null,
      expires_at: new Date(Date.now() + 60_000),
      user,
    });

    verificationTokenRepository.findOne.mockResolvedValue(record);

    await authService.confirm(rawToken);

    expect(record.used_at).toBeInstanceOf(Date);
    expect(user.is_confirmed).toBe(true);
    expect(verificationTokenRepository.save).toHaveBeenCalledWith(record);
    expect(usersService.save).toHaveBeenCalledWith(user);
  });

  it('throws InvalidTokenException when token is not found', async () => {
    verificationTokenRepository.findOne.mockResolvedValue(null);

    await expect(authService.confirm('nonexistent-token')).rejects.toThrow(
      InvalidTokenException,
    );
  });

  it('throws TokenExpiredException when token is expired', async () => {
    const rawToken = 'b'.repeat(64);
    const record = buildToken(VerificationToken, {
      token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
      type: VerificationTokenType.EMAIL_CONFIRMATION,
      used_at: null,
      expires_at: new Date(Date.now() - 1000),
      user: buildUser({ is_confirmed: false }),
    });

    verificationTokenRepository.findOne.mockResolvedValue(record);

    await expect(authService.confirm(rawToken)).rejects.toThrow(
      TokenExpiredException,
    );
  });
});

describe('AuthService — resendConfirmation', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let mailService: ReturnType<typeof createMailServiceMock>;
  let verificationTokenRepository: TokenRepositoryMock<VerificationToken>;

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    mailService = module.get(MailService);
    verificationTokenRepository = module.get(
      getRepositoryToken(VerificationToken),
    );
  });

  it('returns silently when email is not found', async () => {
    usersService.findByEmailWithChannel.mockResolvedValue(null);

    await expect(
      authService.resendConfirmation('unknown@example.com'),
    ).resolves.toBeUndefined();
    expect(mailService.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('returns silently when user is already confirmed', async () => {
    usersService.findByEmailWithChannel.mockResolvedValue(
      buildUser(
        {
          is_confirmed: true,
        },
        'nick',
      ),
    );

    await expect(
      authService.resendConfirmation('confirmed@example.com'),
    ).resolves.toBeUndefined();
    expect(mailService.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it('invalidates old tokens and sends a new confirmation email', async () => {
    const user = buildUser({ is_confirmed: false });
    usersService.findByEmailWithChannel.mockResolvedValue(user);

    const qbMock = createUpdateQueryMock();
    verificationTokenRepository.createQueryBuilder.mockReturnValue(qbMock);

    await authService.resendConfirmation('user@example.com');

    expect(qbMock.execute).toHaveBeenCalled();
    expect(verificationTokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: VerificationTokenType.EMAIL_CONFIRMATION,
        user_id: 'u1',
      }),
    );
    expect(mailService.sendConfirmationEmail).toHaveBeenCalledWith(
      'user@example.com',
      'nick',
      expect.any(String),
    );
  });
});

describe('AuthService — login', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let refreshTokenRepository: TokenRepositoryMock<RefreshToken>;
  let hashedTestPassword: string;

  beforeAll(async () => {
    hashedTestPassword = await argon2.hash('correctpassword');
  });

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    refreshTokenRepository = module.get(getRepositoryToken(RefreshToken));
  });

  it('throws InvalidCredentialsException when email is not found', async () => {
    usersService.findByEmail.mockResolvedValue(null);

    await expect(
      authService.login({
        email: 'nobody@example.com',
        password: 'password123',
      }),
    ).rejects.toThrow(InvalidCredentialsException);
  });

  it('throws InvalidCredentialsException when password is wrong', async () => {
    usersService.findByEmail.mockResolvedValue(
      buildUser({
        email: 'user@example.com',
        password: hashedTestPassword,
        is_confirmed: true,
      }),
    );

    await expect(
      authService.login({
        email: 'user@example.com',
        password: 'wrongpassword',
      }),
    ).rejects.toThrow(InvalidCredentialsException);
  });

  it('throws EmailNotConfirmedException when user is not confirmed', async () => {
    usersService.findByEmail.mockResolvedValue(
      buildUser({
        email: 'user@example.com',
        password: hashedTestPassword,
        is_confirmed: false,
      }),
    );

    await expect(
      authService.login({
        email: 'user@example.com',
        password: 'correctpassword',
      }),
    ).rejects.toThrow(EmailNotConfirmedException);
  });

  it('returns access_token and refresh_token on valid credentials', async () => {
    usersService.findByEmail.mockResolvedValue(
      buildUser({
        email: 'user@example.com',
        password: hashedTestPassword,
        is_confirmed: true,
      }),
    );

    const result = await authService.login({
      email: 'user@example.com',
      password: 'correctpassword',
    });

    expect(result.access_token).toBeDefined();
    expect(result.refresh_token).toBeDefined();
    expect(typeof result.access_token).toBe('string');
    expect(typeof result.refresh_token).toBe('string');
    expect(refreshTokenRepository.save).toHaveBeenCalled();
  });
});

describe('AuthService — refresh', () => {
  let authService: AuthService;
  let refreshTokenRepository: TokenRepositoryMock<RefreshToken>;

  const mockUser = buildUser();
  const rawToken = 'a'.repeat(64);
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    refreshTokenRepository = module.get(getRepositoryToken(RefreshToken));
  });

  it('throws InvalidTokenException when token is not found', async () => {
    refreshTokenRepository.findOne.mockResolvedValue(null);

    await expect(authService.refresh(rawToken)).rejects.toThrow(
      InvalidTokenException,
    );
  });

  it('throws TokenExpiredException when token is expired', async () => {
    const record = buildToken(RefreshToken, {
      token_hash: tokenHash,
      family: 'family-uuid',
      user_id: 'u1',
      user: mockUser,
      expires_at: new Date(Date.now() - 1000),
      revoked_at: null,
    });
    refreshTokenRepository.findOne.mockResolvedValue(record);

    await expect(authService.refresh(rawToken)).rejects.toThrow(
      TokenExpiredException,
    );
  });

  it('rotates token: revokes old, persists new, returns both tokens', async () => {
    const record = buildToken(RefreshToken, {
      token_hash: tokenHash,
      family: 'family-uuid',
      user_id: 'u1',
      user: mockUser,
      expires_at: new Date(Date.now() + 60_000),
      revoked_at: null,
    });
    refreshTokenRepository.findOne.mockResolvedValue(record);

    const result = await authService.refresh(rawToken);

    expect(record.revoked_at).toBeInstanceOf(Date);
    expect(refreshTokenRepository.save).toHaveBeenCalledWith(record);
    expect(refreshTokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ family: 'family-uuid', user_id: 'u1' }),
    );
    expect(result.access_token).toBeDefined();
    expect(result.refresh_token).toBeDefined();
    expect(result.refresh_token).not.toBe(rawToken);
  });

  it('returns new access token without revoking family when reuse is within grace period', async () => {
    const revokedAt = new Date(Date.now() - 5_000);
    const record = buildToken(RefreshToken, {
      token_hash: tokenHash,
      family: 'family-uuid',
      user_id: 'u1',
      user: mockUser,
      expires_at: new Date(Date.now() + 60_000),
      revoked_at: revokedAt,
    });
    refreshTokenRepository.findOne.mockResolvedValue(record);

    const result = await authService.refresh(rawToken);

    expect(result.access_token).toBeDefined();
    expect(result.refresh_token).toBe(rawToken);
    expect(refreshTokenRepository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('revokes entire family and throws TokenReuseDetectedException beyond grace period', async () => {
    const revokedAt = new Date(Date.now() - 15_000);
    const record = buildToken(RefreshToken, {
      token_hash: tokenHash,
      family: 'family-uuid',
      user_id: 'u1',
      user: mockUser,
      expires_at: new Date(Date.now() + 60_000),
      revoked_at: revokedAt,
    });
    refreshTokenRepository.findOne.mockResolvedValue(record);

    const qbMock = createUpdateQueryMock();
    refreshTokenRepository.createQueryBuilder.mockReturnValue(qbMock);

    await expect(authService.refresh(rawToken)).rejects.toThrow(
      TokenReuseDetectedException,
    );

    expect(qbMock.execute).toHaveBeenCalled();
    expect(qbMock.where).toHaveBeenCalledWith('family = :family', {
      family: 'family-uuid',
    });
  });
});

describe('AuthService — logout', () => {
  let authService: AuthService;
  let refreshTokenRepository: TokenRepositoryMock<RefreshToken>;

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    refreshTokenRepository = module.get(getRepositoryToken(RefreshToken));
  });

  it('revokes all active refresh tokens for the user', async () => {
    const qbMock = createUpdateQueryMock();
    refreshTokenRepository.createQueryBuilder.mockReturnValue(qbMock);

    await authService.logout('user-id-123');

    const revokedAt: unknown = expect.any(Date);
    expect(qbMock.set).toHaveBeenCalledWith({ revoked_at: revokedAt });
    expect(qbMock.where).toHaveBeenCalledWith('user_id = :userId', {
      userId: 'user-id-123',
    });
    expect(qbMock.andWhere).toHaveBeenCalledWith('revoked_at IS NULL');
    expect(qbMock.execute).toHaveBeenCalled();
  });
});

describe('AuthService — forgotPassword', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let mailService: ReturnType<typeof createMailServiceMock>;
  let verificationTokenRepository: TokenRepositoryMock<VerificationToken>;

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    mailService = module.get(MailService);
    verificationTokenRepository = module.get(
      getRepositoryToken(VerificationToken),
    );
  });

  it('returns silently when email is not registered', async () => {
    usersService.findByEmailWithChannel.mockResolvedValue(null);

    await expect(
      authService.forgotPassword('unknown@example.com'),
    ).resolves.toBeUndefined();
    expect(mailService.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('invalidates previous reset tokens and sends a reset email', async () => {
    const user = buildUser();
    usersService.findByEmailWithChannel.mockResolvedValue(user);

    const qbMock = createUpdateQueryMock();
    verificationTokenRepository.createQueryBuilder.mockReturnValue(qbMock);

    await authService.forgotPassword('user@example.com');

    expect(qbMock.execute).toHaveBeenCalled();
    expect(qbMock.andWhere).toHaveBeenCalledWith('type = :type', {
      type: VerificationTokenType.PASSWORD_RESET,
    });
    expect(verificationTokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: VerificationTokenType.PASSWORD_RESET,
        user_id: 'u1',
      }),
    );
    expect(mailService.sendPasswordResetEmail).toHaveBeenCalledWith(
      'user@example.com',
      'nick',
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
  });
});

describe('AuthService — resetPassword', () => {
  let authService: AuthService;
  let usersService: ReturnType<typeof createUsersServiceMock>;
  let verificationTokenRepository: TokenRepositoryMock<VerificationToken>;
  let refreshTokenRepository: TokenRepositoryMock<RefreshToken>;

  beforeEach(async () => {
    const module = await buildTestModule();
    authService = module.get(AuthService);
    usersService = module.get(UsersService);
    verificationTokenRepository = module.get(
      getRepositoryToken(VerificationToken),
    );
    refreshTokenRepository = module.get(getRepositoryToken(RefreshToken));
  });

  it('throws InvalidTokenException when token is not found', async () => {
    verificationTokenRepository.findOne.mockResolvedValue(null);

    await expect(
      authService.resetPassword('badtoken', 'newpassword'),
    ).rejects.toThrow(InvalidTokenException);
  });

  it('throws TokenExpiredException when token is expired', async () => {
    const rawToken = 'c'.repeat(64);
    const record = buildToken(VerificationToken, {
      token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
      type: VerificationTokenType.PASSWORD_RESET,
      used_at: null,
      expires_at: new Date(Date.now() - 1000),
      user: buildUser({ password: 'oldhash' }),
    });
    verificationTokenRepository.findOne.mockResolvedValue(record);

    await expect(
      authService.resetPassword(rawToken, 'newpassword'),
    ).rejects.toThrow(TokenExpiredException);
  });

  it('hashes the new password, marks token used, and revokes refresh tokens', async () => {
    const rawToken = 'd'.repeat(64);
    const user = buildUser({ password: 'oldhash' });
    const record = buildToken(VerificationToken, {
      token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
      type: VerificationTokenType.PASSWORD_RESET,
      used_at: null,
      expires_at: new Date(Date.now() + 60_000),
      user,
    });
    verificationTokenRepository.findOne.mockResolvedValue(record);

    const qbMock = createUpdateQueryMock();
    refreshTokenRepository.createQueryBuilder.mockReturnValue(qbMock);

    await authService.resetPassword(rawToken, 'newplaintext');

    expect(record.used_at).toBeInstanceOf(Date);
    expect(user.password).not.toBe('oldhash');
    expect(user.password).toMatch(/^\$argon2/);
    expect(verificationTokenRepository.save).toHaveBeenCalledWith(record);
    expect(usersService.save).toHaveBeenCalledWith(user);
    expect(qbMock.where).toHaveBeenCalledWith('user_id = :userId', {
      userId: 'u1',
    });
    expect(qbMock.execute).toHaveBeenCalled();
  });
});
