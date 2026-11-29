import type { MailService } from '../mail/mail.service';

export function captureMailToken(
  mailService: MailService,
  method: 'sendConfirmationEmail' | 'sendPasswordResetEmail',
): () => string {
  let capturedToken: string | undefined;
  jest
    .spyOn(mailService, method)
    .mockImplementationOnce((_email, _name, token) => {
      capturedToken = token;
      return Promise.resolve();
    });
  return () => {
    if (!capturedToken) {
      throw new Error(`Expected ${method} to deliver a token`);
    }
    return capturedToken;
  };
}
