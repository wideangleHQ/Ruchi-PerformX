import { Module } from '@nestjs/common';

import { AttachmentsModule } from '../attachments/attachments.module';
import { DocumentsService } from './documents.service';

@Module({
  imports: [AttachmentsModule],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule {}
