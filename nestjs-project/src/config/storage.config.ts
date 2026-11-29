import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  bucket: process.env.S3_BUCKET as string,
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY as string,
  secretAccessKey: process.env.S3_SECRET_KEY as string,
  internalEndpoint: process.env.S3_INTERNAL_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:9010',
}));
