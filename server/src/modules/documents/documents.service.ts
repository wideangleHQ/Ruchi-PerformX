import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { writeAudit } from '../../common/helpers/audit.helper';
import { lookupUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { AttachmentsService } from '../attachments/attachments.service';

/** Which kinds of file each record accepts, and the audit entity its trail lives under. */
export const DOCUMENT_ENTITIES = {
  rnd_experiment: { entity: 'rnd_experiments', kinds: ['REPORT', 'DATA', 'PROTOCOL', 'REFERENCE', 'OTHER'] },
  project: { entity: 'projects', kinds: ['PLAN', 'CONTRACT', 'REPORT', 'REFERENCE', 'OTHER'] },
  event: { entity: 'events', kinds: ['BILL', 'QUOTATION', 'PROPOSAL', 'OTHER'] },
  asset: { entity: 'asset_lifecycle', kinds: ['INVOICE', 'WARRANTY', 'MANUAL', 'SERVICE_RECORD', 'DISPOSAL', 'OTHER'] },
} as const;
export type DocumentEntity = keyof typeof DOCUMENT_ENTITIES;

/**
 * One uploader and one table for the files that belong to a record. The module
 * that owns the record decides who may touch it, calls this after that check,
 * and so the file inherits the record's access rules instead of inventing its
 * own. Nothing here is reachable by URL on its own.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attachments: AttachmentsService,
  ) {}

  /**
   * Store a file against a record. Throws `BadRequestException` for a missing
   * file, an unknown kind for this kind of record, or whatever the shared
   * uploader refuses (type, size). The stored file is removed again if the row
   * cannot be written.
   */
  async attach(
    type: DocumentEntity,
    entityId: string,
    file: UploadedFile | undefined,
    kind: string,
    note: string | undefined,
    user: JwtPayload,
  ) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    const rule = DOCUMENT_ENTITIES[type];
    if (!(rule.kinds as readonly string[]).includes(kind)) {
      throw new BadRequestException(`A ${type.replace('_', ' ')} document is one of: ${rule.kinds.join(', ')}`);
    }

    const stored = await this.attachments.uploadToStorage(file, `${type}/${entityId}`);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.workspace_documents.create({
          data: {
            entity_type: type,
            entity_id: entityId,
            kind,
            file_name: stored.file_name,
            storage_path: stored.storage_path,
            file_type: stored.file_type,
            file_size_kb: stored.file_size_kb,
            note: note?.trim() || null,
            uploaded_by_id: user.sub,
          },
        });
        await writeAudit(tx, {
          userId: user.sub,
          action: 'DOCUMENT_ADDED',
          entity: rule.entity,
          entityId,
          after: { document: row.id, file: row.file_name, kind },
          description: `${kind.toLowerCase().replace('_', ' ')} added: ${row.file_name}`,
        });
        return row;
      });
    } catch (error) {
      await this.attachments.removeStoredFile(stored.storage_path).catch(() => undefined);
      throw error;
    }
  }

  /** The record's files, newest first, each with a freshly signed link and who uploaded it. */
  async list(type: DocumentEntity, entityId: string) {
    const rows = await this.prisma.workspace_documents.findMany({
      where: { entity_type: type, entity_id: entityId, deleted_at: null },
      orderBy: { created_at: 'desc' },
    });
    const people = await lookupUsers(this.prisma, [...new Set(rows.map((r) => r.uploaded_by_id))]);
    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        kind: row.kind,
        file_name: row.file_name,
        file_type: row.file_type,
        file_size_kb: row.file_size_kb,
        note: row.note,
        created_at: row.created_at,
        uploaded_by: people.get(row.uploaded_by_id)?.full_name ?? null,
        url: await this.attachments.signStoredFile(row.storage_path),
      })),
    );
  }

  /**
   * Take a file off a record. The row is marked deleted rather than erased, so
   * the history still shows it existed; the stored object stays for the same
   * reason. `canRemove` is the owning module's decision about this caller.
   *
   * Throws `NotFoundException` when the file is not on this record.
   */
  async remove(type: DocumentEntity, entityId: string, documentId: string, canRemove: (uploadedBy: string) => boolean, user: JwtPayload) {
    const row = await this.prisma.workspace_documents.findFirst({
      where: { id: documentId, entity_type: type, entity_id: entityId, deleted_at: null },
    });
    if (!row) throw new NotFoundException('Document not found');
    if (!canRemove(row.uploaded_by_id)) {
      throw new ForbiddenException('Only the person who uploaded it or an owner of the record can remove this file');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.workspace_documents.update({ where: { id: row.id }, data: { deleted_at: new Date() } });
      await writeAudit(tx, {
        userId: user.sub,
        action: 'DOCUMENT_REMOVED',
        entity: DOCUMENT_ENTITIES[type].entity,
        entityId,
        before: { document: row.id, file: row.file_name, kind: row.kind },
        description: `Removed ${row.file_name}`,
      });
    });
    return { message: 'Document removed' };
  }
}
