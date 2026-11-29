import { Body, Controller, Post } from '@nestjs/common';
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
import { StartUploadDto } from './dto/start-upload.dto';
import { VideosService } from './videos.service';
import type { StartUploadResponse } from './videos.types';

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
}
