import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { UPLOAD_LIMITS } from '../videos.constants';

/** Body of POST /videos (phase-03-videos/TD-06 revision, TD-05). */
export class StartUploadDto {
  @ApiProperty({ example: 'aula.mp4', minLength: 1, maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  @ApiProperty({
    example: 104857600,
    minimum: 1,
    maximum: UPLOAD_LIMITS.MAX_SIZE_BYTES,
  })
  @IsInt()
  @Min(1)
  @Max(UPLOAD_LIMITS.MAX_SIZE_BYTES)
  sizeBytes: number;

  @ApiProperty({ example: 'video/mp4', pattern: '^video/' })
  @IsString()
  @Matches(/^video\/[\w.+-]+$/)
  contentType: string;
}
