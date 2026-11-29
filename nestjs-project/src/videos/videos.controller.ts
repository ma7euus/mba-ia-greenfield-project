import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { RequestPartUrlsDto } from './dto/request-part-urls.dto';
import { StartUploadDto } from './dto/start-upload.dto';
import { VideosService } from './videos.service';
import type {
  CompleteUploadResponse,
  PartUrlsResponse,
  RedirectTarget,
  StartUploadResponse,
  UploadedPartsResponse,
  VideoDetailsResponse,
} from './videos.types';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates the draft in the caller channel and opens a multipart upload session; the client then sends parts directly to storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created with an open upload session',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        publicId: { type: 'string', minLength: 11, maxLength: 11 },
        title: { type: 'string' },
        status: { type: 'string', enum: ['draft'] },
        processingStatus: { type: 'string', enum: ['uploading'] },
        sizeBytes: { type: 'integer' },
        partSize: { type: 'integer' },
        partCount: { type: 'integer' },
        uploadExpiresAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
  })
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: StartUploadDto,
  ): Promise<StartUploadResponse> {
    return this.videosService.startUpload(user.sub, dto);
  }

  @Post(':publicId/upload/parts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request presigned upload-part URLs',
    description:
      'Returns presigned UploadPart URLs (valid for 1 h) that the client PUTs directly to storage.',
  })
  @ApiResponse({ status: 200, description: 'Presigned URLs per part' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'Session not open (VIDEO_NOT_UPLOADING) or expired (UPLOAD_SESSION_EXPIRED)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Part number outside 1..partCount (INVALID_PART_NUMBER)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async requestPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: RequestPartUrlsDto,
  ): Promise<PartUrlsResponse> {
    return this.videosService.requestPartUrls(user.sub, publicId, dto);
  }

  @Get(':publicId/upload/parts')
  @ApiOperation({
    summary: 'List uploaded parts',
    description:
      'Lists the parts the storage already confirmed, so an interrupted upload resumes with only the missing parts.',
  })
  @ApiResponse({ status: 200, description: 'Confirmed parts' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'Session not open (VIDEO_NOT_UPLOADING) or expired (UPLOAD_SESSION_EXPIRED)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadedPartsResponse> {
    return this.videosService.listUploadedParts(user.sub, publicId);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete the upload',
    description:
      'Closes the multipart, validates the received bytes and queues video processing. Idempotent: a repeated call returns the current state.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload completed (queued) or current state on repetition',
    schema: {
      properties: {
        publicId: { type: 'string' },
        processingStatus: {
          type: 'string',
          enum: ['queued', 'processing', 'ready', 'failed'],
        },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload session expired (UPLOAD_SESSION_EXPIRED)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Parts missing or sizes do not match (UPLOAD_INCOMPLETE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<CompleteUploadResponse> {
    return this.videosService.completeUpload(user.sub, publicId);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Owner view of the video state and processing result (duration, metadata, thumbnail availability, error).',
  })
  @ApiResponse({ status: 200, description: 'Video state' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetailsResponse> {
    return this.videosService.getOwnedVideo(user.sub, publicId);
  }

  @Get(':publicId/stream')
  @Redirect()
  @ApiOperation({
    summary: 'Stream the original',
    description:
      'Redirects (302) to a short-lived presigned GET of the original; the storage serves Range requests (206/416).',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Original not complete yet (VIDEO_NOT_AVAILABLE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<RedirectTarget> {
    return this.videosService.getPlaybackUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @Redirect()
  @ApiOperation({
    summary: 'Download the original',
    description:
      'Redirects (302) to a presigned GET whose response carries Content-Disposition: attachment.',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Original not complete yet (VIDEO_NOT_AVAILABLE)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<RedirectTarget> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }

  @Get(':publicId/thumbnail')
  @Redirect()
  @ApiOperation({
    summary: 'Get the thumbnail',
    description:
      'Redirects (302) to a presigned GET of the JPEG thumbnail, available once the video is ready.',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned URL' })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video not ready (VIDEO_NOT_READY)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async thumbnail(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<RedirectTarget> {
    return this.videosService.getThumbnailUrl(user.sub, publicId);
  }
}
