import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { Prisma, type InstagramUserProfile } from '@instance/db';
import { PrismaService } from '../prisma/prisma.service';
import { LeadQueryDto } from './dto/lead-query.dto';
import { UpdateContactDto } from './dto/update-contact.dto';
import { EmailListQueryDto } from './dto/email-list-query.dto';
import { CrmExportService } from './services/crm-export.service';
import { CrmAudienceListService } from './services/crm-audience-list.service';
import { CrmPipelineService } from './services/crm-pipeline.service';

const SORT_FIELDS = [
  'createdAt',
  'username',
  'fullName',
  'qualificationScore',
  'firstInteractionAt',
] as const;

type SortField = typeof SORT_FIELDS[number];

const LEAD_EXPORT_BATCH_SIZE = 500;
const MAX_LEAD_EXPORT_ROWS = 10000;

@Injectable()
export class CrmService {
  private readonly exportService: CrmExportService;
  private readonly audienceListService: CrmAudienceListService;
  private readonly pipelineService: CrmPipelineService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() exportService?: CrmExportService,
    @Optional() audienceListService?: CrmAudienceListService,
    @Optional() pipelineService?: CrmPipelineService,
  ) {
    this.exportService = exportService ?? new CrmExportService(prisma);
    this.audienceListService = audienceListService ?? new CrmAudienceListService(prisma);
    this.pipelineService = pipelineService ?? new CrmPipelineService(prisma);
  }

  async getLeads(userId: string, userCompanyId: string | null, query: LeadQueryDto) {
    const accountId = query.accountId;
    if (!accountId) {
      throw new BadRequestException('Missing accountId parameter');
    }

    if (!userCompanyId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: { company: true },
      });
      if (!user?.company) {
        throw new NotFoundException('Company not found');
      }
      userCompanyId = user.company.id;
    }

    const instagramAccount = await this.prisma.instagramAccount.findFirst({
      where: {
        id: accountId,
        companyId: userCompanyId,
      },
    });

    if (!instagramAccount) {
      throw new NotFoundException('Instagram account not found or access denied');
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const offset = (page - 1) * limit;

    const needsFollowUp = query.needsFollowUp === 'true';

    if (needsFollowUp) {
      if (query.export) {
        throw new BadRequestException('Export not supported for needsFollowUp filter');
      }
      const { leads, total } = await this.getNeedsFollowUpLeads(accountId, {
        limit,
        offset,
        assignedToUserId: query.assignedToUserId,
        currentUserId: userId,
      });
      const stats = await this.getLeadStats(accountId);
      return {
        leads,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasMore: offset + leads.length < total,
        },
        stats,
      };
    }

    const where: any = this.exportService.buildWhereClause(accountId, query);
    if (query.assignedToUserId && query.assignedToUserId !== 'all') {
      if (query.assignedToUserId === 'unassigned') {
        const assignedConvs = await this.prisma.conversation.findMany({
          where: { instagramAccountId: accountId, assignedToUserId: { not: null } },
          select: { participantId: true },
        });
        const assignedPids = assignedConvs.map((c) => c.participantId);
        if (assignedPids.length > 0) {
          where.instagramUserId = { notIn: assignedPids };
        }
      } else {
        const targetRepId = query.assignedToUserId === 'me' ? userId : query.assignedToUserId;
        const repConvs = await this.prisma.conversation.findMany({
          where: { instagramAccountId: accountId, assignedToUserId: targetRepId },
          select: { participantId: true },
        });
        const repPids = repConvs.map((c) => c.participantId);
        where.instagramUserId = { in: repPids };
      }
    }
    const sortBy: SortField = SORT_FIELDS.includes(query.sortBy as SortField)
      ? (query.sortBy as SortField)
      : 'createdAt';
    const sortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.InstagramUserProfileOrderByWithRelationInput = { [sortBy]: sortOrder };

    if (query.export === 'csv' || query.export === 'xml') {
      const fieldList = query.fields?.split(',').map((field) => field.trim()).filter(Boolean);
      const batches = this.exportLeadBatches(accountId, userCompanyId, where, [orderBy, { id: sortOrder }]);
      return {
        isExport: true,
        format: query.export,
        content: await this.exportService.exportLeads(batches, query.export, fieldList),
      };
    }

    const [rawLeads, total] = await Promise.all([
      this.prisma.instagramUserProfile.findMany({
        where,
        orderBy,
        take: limit,
        skip: offset,
        include: {
          qualificationScoreRecord: true,
        },
      }),
      this.prisma.instagramUserProfile.count({ where }),
    ]);

    const leads = await this.enrichLeads(rawLeads, accountId, userCompanyId, true);
    const stats = await this.getLeadStats(accountId);

    return {
      leads,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: offset + leads.length < total,
      },
      stats,
    };
  }

  private async *exportLeadBatches(
    accountId: string,
    companyId: string,
    where: Prisma.InstagramUserProfileWhereInput,
    orderBy: Prisma.InstagramUserProfileOrderByWithRelationInput[],
  ) {
    const selected = await this.prisma.instagramUserProfile.findMany({
      where,
      orderBy,
      take: MAX_LEAD_EXPORT_ROWS + 1,
      select: { id: true },
    });
    if (selected.length > MAX_LEAD_EXPORT_ROWS) {
      throw new BadRequestException('Lead export is limited to 10,000 rows. Apply filters and try again.');
    }

    // Keep the selection and order fixed even if a filter or sort value changes during hydration.
    for (let start = 0; start < selected.length; start += LEAD_EXPORT_BATCH_SIZE) {
      const ids = selected.slice(start, start + LEAD_EXPORT_BATCH_SIZE).map(({ id }) => id);
      const profiles = await this.prisma.instagramUserProfile.findMany({
        where: { instagramAccountId: accountId, id: { in: ids } },
      });
      const byId = new Map(profiles.map((profile) => [profile.id, profile]));
      const leads = ids.map((id) => {
        const lead = byId.get(id);
        if (!lead) throw new ConflictException('Leads changed during export. Try again.');
        return lead;
      });
      yield await this.enrichLeads(leads, accountId, companyId, false);
    }
  }

  private async latestLeadExecutions(accountId: string, participantIds: string[], includeDetails: boolean) {
    // Select the newest IDs in PostgreSQL before asking Prisma to hydrate any workflow nodes.
    const latest = await this.prisma.client.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT ON (execution."instagramUserId") execution.id
      FROM "AutomationExecution" AS execution
      JOIN "Automation" AS automation ON automation.id = execution."automationId"
      JOIN "AutomationFolder" AS folder ON folder.id = automation."folderId"
      WHERE folder."instagramAccountId" = ${accountId}
        AND execution."instagramUserId" IN (${Prisma.join(participantIds)})
      ORDER BY execution."instagramUserId", execution."startedAt" DESC, execution.id DESC
    `;
    if (!latest.length) return [];
    return this.prisma.automationExecution.findMany({
      where: {
        id: { in: latest.map((execution) => execution.id) },
        automation: { folder: { instagramAccountId: accountId } },
      },
      select: {
        instagramUserId: true,
        automation: {
          select: {
            id: true,
            name: true,
            nodes: includeDetails,
            folder: { select: { id: true, name: true, color: true } },
          },
        },
      },
    });
  }

  private async enrichLeads<T extends InstagramUserProfile>(
    rawLeads: T[],
    accountId: string,
    companyId: string,
    includeDetails: boolean,
  ) {
    if (rawLeads.length === 0) return [];
    const participantIds = rawLeads.map((l) => l.instagramUserId);
    const [captures, convs, executions] = await Promise.all([
      this.prisma.contactCapture.findMany({
        where: {
          instagramAccountId: accountId,
          instagramUserId: { in: participantIds },
        },
        include: {
          audienceListMembers: {
            where: { audienceList: { companyId } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: {
              audienceList: {
                select: {
                  id: true,
                  name: true,
                  color: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.conversation.findMany({
        where: {
          instagramAccountId: accountId,
          participantId: { in: participantIds },
        },
        select: {
          id: true,
          participantId: true,
          currentFunnelStage: true,
          isAiActive: true,
          aiAgentConfig: includeDetails,
          assignedToUserId: true,
          archivedAt: true,
          assignedTo: includeDetails && {
            select: { id: true, name: true, email: true, role: true },
          },
        },
      }),
      this.latestLeadExecutions(accountId, participantIds, includeDetails),
    ]);

    const captureMap = new Map<string, (typeof captures)[number]>(
      captures.map((c) => [c.instagramUserId, c]),
    );
    const convMap = new Map<string, (typeof convs)[number]>(
      convs.map((c) => [c.participantId, c]),
    );
    const executionMap = new Map<
      string,
      { automationId: string; automationName: string; folderName?: string | null; folderColor?: string | null; selectedStages?: string[] }
    >();
    for (const exec of executions) {
      if (!executionMap.has(exec.instagramUserId) && exec.automation) {
        let stages: string[] | undefined = undefined;
        try {
          const nodes = Array.isArray(exec.automation.nodes) ? (exec.automation.nodes as any[]) : [];
          const agentNode = nodes.find((n) => n?.type === 'ACTION_AI_AGENT' || n?.data?.nodeType === 'ACTION_AI_AGENT');
          const nodeConfig = agentNode?.data?.config || agentNode?.config;
          if (Array.isArray(nodeConfig?.crmSync?.selectedStages) && nodeConfig.crmSync.selectedStages.length > 0) {
            stages = nodeConfig.crmSync.selectedStages;
          }
        } catch {
          // ignore error
        }
        executionMap.set(exec.instagramUserId, {
          automationId: exec.automation.id,
          automationName: exec.automation.name,
          folderName: exec.automation.folder?.name ?? null,
          folderColor: exec.automation.folder?.color ?? null,
          selectedStages: stages,
        });
      }
    }

    return rawLeads.map((lead) => {
      const capture = captureMap.get(lead.instagramUserId);
      const conv = convMap.get(lead.instagramUserId);
      const originAutomation = executionMap.get(lead.instagramUserId) || null;

      const capturedEmails: string[] = Array.isArray(capture?.emails)
        ? (capture.emails as string[])
        : [];
      const capturedPhones: string[] = Array.isArray(capture?.phoneNumbers)
        ? (capture.phoneNumbers as string[])
        : [];

      const emails = [
        ...(lead.email ? [lead.email] : []),
        ...capturedEmails,
      ].filter((v, i, a) => a.indexOf(v) === i);

      const phoneNumbers = [
        ...(lead.phone ? [lead.phone] : []),
        ...capturedPhones,
      ].filter((v, i, a) => a.indexOf(v) === i);

      const convConfig = conv?.aiAgentConfig as any;
      if (originAutomation && !originAutomation.selectedStages && Array.isArray(convConfig?.selectedPipelineStages) && convConfig.selectedPipelineStages.length > 0) {
        originAutomation.selectedStages = convConfig.selectedPipelineStages;
      }

      const audienceLists = capture?.audienceListMembers.map((m) => m.audienceList) ?? [];

      return {
        ...lead,
        originAutomation,
        status: lead.status || (lead.isQualified ? 'Qualified' : 'New'),
        tags: Array.isArray(lead.tags) ? (lead.tags as string[]) : [],
        emails,
        phoneNumbers,
        contactCaptureId: capture?.id || null,
        audienceLists,
        primaryAudienceList: audienceLists[0] || null,
        conversationId: conv?.id || null,
        currentFunnelStage: conv?.currentFunnelStage || null,
        assignedToUserId: conv?.assignedToUserId || null,
        assignedTo: conv?.assignedTo || null,
        archivedAt: conv?.archivedAt || null,
        isAiActive: conv?.isAiActive ?? true,
        aiAgentConfig: convConfig || null,
      };
    });
  }

  async updateContact(userCompanyId: string, dto: UpdateContactDto) {
    if (!userCompanyId) {
      throw new ForbiddenException('User has no company assigned');
    }

    const profile = await this.prisma.instagramUserProfile.findUnique({
      where: { id: dto.profileId },
      include: {
        instagramAccount: {
          select: { companyId: true },
        },
      },
    });

    if (!profile || profile.instagramAccount?.companyId !== userCompanyId) {
      throw new NotFoundException('Profile not found');
    }

    const updatedProfile = await this.prisma.instagramUserProfile.update({
      where: { id: dto.profileId },
      data: {
        email: dto.email || null,
        phone: dto.phone || null,
        updatedAt: new Date(),
      },
    });

    return {
      success: true,
      profile: updatedProfile,
    };
  }

  private async getLeadStats(instagramAccountId: string) {
    const [total, qualified, avgScore, followUpCount] = await Promise.all([
      this.prisma.instagramUserProfile.count({
        where: { instagramAccountId },
      }),
      this.prisma.instagramUserProfile.count({
        where: { instagramAccountId, isQualified: true },
      }),
      this.prisma.instagramUserProfile.aggregate({
        where: { instagramAccountId },
        _avg: { qualificationScore: true },
      }),
      this.prisma.pendingFollowUp.count({
        where: {
          instagramAccountId,
          status: 'PENDING',
        },
      }),
    ]);

    return {
      total,
      qualified,
      averageScore: avgScore._avg.qualificationScore ?? 0,
      followUpCount,
    };
  }

  private async getNeedsFollowUpLeads(
    instagramAccountId: string,
    options: { limit: number; offset: number; assignedToUserId?: string; currentUserId?: string },
  ) {
    const pendingFollowUps = await this.prisma.pendingFollowUp.findMany({
      where: {
        instagramAccountId,
        status: 'PENDING',
      },
      select: {
        instagramUserId: true,
        conversationId: true,
        scheduledFor: true,
        followUpNumber: true,
        message: true,
      },
      orderBy: { scheduledFor: 'asc' },
    });

    const followUpDueProfiles = await this.prisma.instagramUserProfile.findMany({
      where: {
        instagramAccountId,
        status: 'Follow-up Due',
      },
      select: { instagramUserId: true },
    });

    const pendingMap = new Map<string, (typeof pendingFollowUps)[0]>();
    for (const p of pendingFollowUps) {
      if (!pendingMap.has(p.instagramUserId)) {
        pendingMap.set(p.instagramUserId, p);
      }
    }

    let userIds = Array.from(
      new Set([
        ...Array.from(pendingMap.keys()),
        ...followUpDueProfiles.map((p) => p.instagramUserId),
      ]),
    );

    if (options.assignedToUserId && options.assignedToUserId !== 'all' && userIds.length > 0) {
      if (options.assignedToUserId === 'unassigned') {
        const assignedConvs = await this.prisma.conversation.findMany({
          where: { instagramAccountId, participantId: { in: userIds }, assignedToUserId: { not: null } },
          select: { participantId: true },
        });
        const assignedSet = new Set(assignedConvs.map((c) => c.participantId));
        userIds = userIds.filter((uid) => !assignedSet.has(uid));
      } else {
        const targetRepId = options.assignedToUserId === 'me' ? options.currentUserId : options.assignedToUserId;
        const repConvs = targetRepId
          ? await this.prisma.conversation.findMany({
              where: { instagramAccountId, participantId: { in: userIds }, assignedToUserId: targetRepId },
              select: { participantId: true },
            })
          : [];
        const repSet = new Set(repConvs.map((c) => c.participantId));
        userIds = userIds.filter((uid) => repSet.has(uid));
      }
    }

    if (userIds.length === 0) {
      return { leads: [], total: 0 };
    }

    const [rawLeads, total] = await Promise.all([
      this.prisma.instagramUserProfile.findMany({
        where: {
          instagramAccountId,
          instagramUserId: { in: userIds },
        },
        take: options.limit,
        skip: options.offset,
        include: {
          qualificationScoreRecord: true,
        },
      }),
      this.prisma.instagramUserProfile.count({
        where: {
          instagramAccountId,
          instagramUserId: { in: userIds },
        },
      }),
    ]);

    const participantIds = rawLeads.map((l) => l.instagramUserId);
    const [captures, convs] = await Promise.all([
      this.prisma.contactCapture.findMany({
        where: {
          instagramAccountId,
          instagramUserId: { in: participantIds },
        },
        include: {
          audienceListMembers: {
            include: {
              audienceList: {
                select: { id: true, name: true, color: true },
              },
            },
          },
        },
      }),
      this.prisma.conversation.findMany({
        where: {
          instagramAccountId,
          participantId: { in: participantIds },
        },
        select: { id: true, participantId: true },
      }),
    ]);

    const captureMap = new Map(captures.map((c) => [c.instagramUserId, c]));
    const convMap = new Map(convs.map((c) => [c.participantId, c.id]));

    const leads = rawLeads.map((lead) => {
      const capture = captureMap.get(lead.instagramUserId);
      const conversationId =
        convMap.get(lead.instagramUserId) || pendingMap.get(lead.instagramUserId)?.conversationId;
      const pendingInfo = pendingMap.get(lead.instagramUserId);

      const capturedEmails = Array.isArray(capture?.emails)
        ? (capture.emails as string[])
        : [];
      const capturedPhones = Array.isArray(capture?.phoneNumbers)
        ? (capture.phoneNumbers as string[])
        : [];

      const emails = Array.from(
        new Set([...(lead.email ? [lead.email] : []), ...capturedEmails]),
      );
      const phoneNumbers = Array.from(
        new Set([...(lead.phone ? [lead.phone] : []), ...capturedPhones]),
      );

      return {
        ...lead,
        conversationId,
        emails,
        phoneNumbers,
        tags: Array.isArray(lead.tags) ? (lead.tags as string[]) : [],
        status: lead.status || (lead.isQualified ? 'Qualified' : 'New'),
        nextFollowUpAt: pendingInfo?.scheduledFor
          ? pendingInfo.scheduledFor.toISOString()
          : null,
        pendingFollowUpMessage: pendingInfo?.message || null,
        followUpNumber: pendingInfo?.followUpNumber || 1,
      };
    });

    return { leads, total };
  }

  async getEmailList(companyId: string, query: EmailListQueryDto) {
    return this.exportService.getEmailList(companyId, query);
  }

  async getAudienceLists(companyId: string) {
    return this.audienceListService.getAudienceLists(companyId);
  }

  async createAudienceList(companyId: string, data: { name: string; description?: string; color?: string; isPinned?: boolean }) {
    return this.audienceListService.createAudienceList(companyId, data);
  }

  async updateAudienceList(companyId: string, listId: string, data: { name?: string; description?: string; color?: string; isPinned?: boolean; pinnedOrder?: number }) {
    return this.audienceListService.updateAudienceList(companyId, listId, data);
  }

  async deleteAudienceList(companyId: string, listId: string) {
    return this.audienceListService.deleteAudienceList(companyId, listId);
  }

  async togglePinAudienceList(companyId: string, listId: string) {
    return this.audienceListService.togglePinAudienceList(companyId, listId);
  }

  async reassignContactAudienceList(companyId: string, contactCaptureId: string, audienceListId: string, action: 'assign' | 'unassign' | 'set' = 'set') {
    return this.audienceListService.reassignContactAudienceList(companyId, contactCaptureId, audienceListId, action);
  }

  async bulkAssignAudienceList(companyId: string, contactCaptureIds: string[], audienceListId: string, action: 'assign' | 'move' | 'remove' = 'assign') {
    return this.audienceListService.bulkAssignAudienceList(companyId, contactCaptureIds, audienceListId, action);
  }

  async updateLeadStatus(userCompanyId: string, profileId: string, status: string) {
    return this.pipelineService.updateLeadStatus(userCompanyId, profileId, status);
  }

  async updateLeadTags(userCompanyId: string, profileId: string, tags: string[]) {
    return this.pipelineService.updateLeadTags(userCompanyId, profileId, tags);
  }

  async getPipelineConfig(userCompanyId: string) {
    return this.pipelineService.getPipelineConfig(userCompanyId);
  }

  async updatePipelineConfig(
    userCompanyId: string,
    data: {
      customStatuses?: string[];
      customTags?: string[];
      cannedShortcuts?: any[];
    },
  ) {
    return this.pipelineService.updatePipelineConfig(userCompanyId, data);
  }
}
