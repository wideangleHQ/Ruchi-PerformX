import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RndModule } from '../rnd/rnd.module';
import { DocumentsModule } from '../documents/documents.module';

import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { ProjectExecutionController } from './project-execution.controller';
import { ProjectExecutionService } from './project-execution.service';
import { ProjectCollabController } from './project-collab.controller';
import { ProjectCollabService } from './project-collab.service';
import { ProjectClosureController } from './project-closure.controller';
import { ProjectClosureService } from './project-closure.service';
import { ProjectPlanningController } from './project-planning.controller';
import { ProjectPlanningService } from './project-planning.service';
import { ProjectDeadlineCron } from './project-deadline.cron';

// Controllers and services are split by concern so that concurrent work on
// this module edits different files. Registered here up front for the same
// reason the Phase 2 spine registered the modules: this file is the one every
// projects branch would otherwise touch.
@Module({
  // RndModule for RndService.isMember, which guards the `is_rnd` flag on
  // create and update. RndModule does not import this one, so no cycle.
  imports: [AuthModule, PrismaModule, NotificationsModule, RndModule, DocumentsModule],
  controllers: [
    ProjectsController,
    ProjectExecutionController,
    ProjectCollabController,
    ProjectClosureController,
    ProjectPlanningController,
  ],
  providers: [
    ProjectsService,
    ProjectExecutionService,
    ProjectCollabService,
    ProjectClosureService,
    ProjectPlanningService,
    ProjectDeadlineCron,
  ],
  exports: [ProjectsService],
})
export class ProjectsModule {}
