import { Injectable, NotFoundException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { WebhooksService } from '../../webhooks/webhooks.service';

@Injectable()
export class InstagramPostsService {
  private readonly logger = new Logger(InstagramPostsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly webhooksService?: WebhooksService,
  ) {}

  /**
   * Dead Letter Queue (DLQ): View failed BackgroundJobs for accounts belonging to a company
   */
  async getFailedBackgroundJobs(companyId: string, limit = 50, offset = 0) {
    const accounts = await this.prisma.instagramAccount.findMany({
      where: { companyId },
      select: { id: true, username: true, isActive: true },
    });

    const accountIds = accounts.map((a) => a.id);
    const accountMap = new Map(accounts.map((a) => [a.id, a]));

    if (accountIds.length === 0) {
      return {
        count: 0,
        hasTokenExpiredError: false,
        jobs: [],
      };
    }

    const [totalCount, failedJobs, tokenExpiredJob] = await Promise.all([
      this.prisma.backgroundJob.count({
        where: {
          status: 'FAILED',
          instagramAccountId: { in: accountIds },
        },
      }),
      this.prisma.backgroundJob.findMany({
        where: {
          status: 'FAILED',
          instagramAccountId: { in: accountIds },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.backgroundJob.findFirst
        ? this.prisma.backgroundJob.findFirst({
          where: {
            status: 'FAILED',
            instagramAccountId: { in: accountIds },
            OR: [
              { lastError: { contains: '190', mode: 'insensitive' } },
              { lastError: { contains: 'oauth', mode: 'insensitive' } },
              { lastError: { contains: 'token', mode: 'insensitive' } },
              { lastError: { contains: 'expired', mode: 'insensitive' } },
              { lastError: { contains: 'invalidated', mode: 'insensitive' } },
            ],
          },
          select: { id: true },
        })
        : null,
    ]);

    const hasTokenExpiredError =
      Boolean(tokenExpiredJob) ||
      failedJobs.some((job) =>
        /190|oauth|token|expired|session has been invalidated|password/i.test(job.lastError || ''),
      );

    return {
      count: totalCount,
      hasTokenExpiredError,
      jobs: failedJobs.map((job) => {
        const payload = (job.payload as any) || {};
        const account = job.instagramAccountId ? accountMap.get(job.instagramAccountId) : null;
        const isTokenExpired = /190|oauth|token|expired|session has been invalidated|password/i.test(job.lastError || '');

        return {
          id: job.id,
          jobType: job.jobType,
          status: job.status,
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
          lastError: job.lastError,
          createdAt: job.createdAt,
          runAfter: job.runAfter,
          instagramAccountId: job.instagramAccountId,
          accountUsername: account?.username || null,
          recipientId: payload.recipientId || null,
          messagePreview: payload.message ? String(payload.message).substring(0, 100) : null,
          isTokenExpired,
        };
      }),
    };
  }

  /**
   * Dead Letter Queue (DLQ): Bulk retry failed BackgroundJobs for accounts belonging to a company
   */
  async retryFailedBackgroundJobs(companyId: string, jobIds?: string[]) {
    const accounts = await this.prisma.instagramAccount.findMany({
      where: { companyId },
      select: { id: true },
    });

    const accountIds = accounts.map((a) => a.id);
    if (accountIds.length === 0) {
      return { success: true, retriedCount: 0 };
    }

    const whereClause: any = {
      status: 'FAILED',
      instagramAccountId: { in: accountIds },
    };

    if (Array.isArray(jobIds) && jobIds.length > 0) {
      whereClause.id = { in: jobIds };
    }

    const result = await this.prisma.backgroundJob.updateMany({
      where: whereClause,
      data: {
        status: 'PENDING',
        attempts: 0,
        runAfter: new Date(),
        lastError: null,
        lockedAt: null,
        lockedBy: null,
      },
    });

    // Also reset associated failed scheduled posts so dashboard UI updates immediately
    await this.prisma.instagramScheduledPost.updateMany({
      where: {
        companyId,
        status: 'FAILED',
      },
      data: {
        status: 'SCHEDULED',
        errorMessage: null,
      },
    }).catch(() => null);

    this.logger.log(
      `[DeadLetterQueue] User triggered retry for company ${companyId}. Reset ${result.count} failed background jobs to PENDING.`,
    );

    return {
      success: true,
      retriedCount: result.count,
    };
  }

  async getScheduledPosts(
    companyId: string,
    accountId?: string,
    startDate?: string,
    endDate?: string,
    status?: string,
  ) {
    const whereClause: any = { companyId };
    if (accountId) whereClause.instagramAccountId = accountId;
    if (status && status !== 'all') whereClause.status = status;
    if (startDate || endDate) {
      whereClause.scheduledAt = {};
      if (startDate) whereClause.scheduledAt.gte = new Date(startDate);
      if (endDate) whereClause.scheduledAt.lte = new Date(endDate);
    }

    const posts = await this.prisma.instagramScheduledPost.findMany({
      where: whereClause,
      include: {
        instagramAccount: {
          select: {
            id: true,
            username: true,
            profilePictureUrl: true,
          },
        },
      },
      orderBy: { scheduledAt: 'asc' },
    });

    return { posts };
  }

  async createScheduledPost(
    companyId: string,
    data: {
      accountId: string;
      mediaUrls: string[];
      coverUrl?: string;
      mediaType?: 'IMAGE' | 'REEL' | 'CAROUSEL' | 'STORY';
      caption?: string;
      scheduledAt?: string;
      status?: 'DRAFT' | 'SCHEDULED' | 'PROCESSING';
      isDraft?: boolean;
      automationRuleId?: string;
    },
  ) {
    const isDraft = data.isDraft || data.status === 'DRAFT';

    if (!data.accountId) {
      throw new BadRequestException('accountId is required');
    }

    if (!isDraft && (!data.mediaUrls || data.mediaUrls.length === 0)) {
      throw new BadRequestException('accountId and mediaUrls are required');
    }

    const account = await this.prisma.instagramAccount.findFirst({
      where: { id: data.accountId, companyId },
    });

    if (!account) {
      throw new NotFoundException('Instagram account not found');
    }

    if (data.automationRuleId) {
      const ownedAutomation = await this.prisma.automation.findFirst({
        where: {
          id: data.automationRuleId,
          folder: { instagramAccountId: data.accountId },
        },
        select: { id: true },
      });
      if (!ownedAutomation) {
        throw new NotFoundException('Automation rule not found for this Instagram account');
      }
    }

    const targetScheduledTime = data.scheduledAt ? new Date(data.scheduledAt) : new Date();
    const isImmediate = !isDraft && targetScheduledTime <= new Date();

    const post = await this.prisma.instagramScheduledPost.create({
      data: {
        companyId,
        instagramAccountId: data.accountId,
        mediaUrls: data.mediaUrls || [],
        coverUrl: data.coverUrl || null,
        mediaType: data.mediaType || 'IMAGE',
        caption: data.caption || null,
        scheduledAt: targetScheduledTime,
        status: isDraft ? 'DRAFT' : (isImmediate ? 'PROCESSING' : 'SCHEDULED'),
        automationRuleId: data.automationRuleId || null,
      },
    });

    // If draft, do not create an executable background job
    if (isDraft) {
      return { success: true, post };
    }

    // Create background job to execute publishing at target time
    const job = await this.prisma.backgroundJob.create({
      data: {
        jobType: 'PUBLISH_INSTAGRAM_POST',
        instagramAccountId: data.accountId,
        payload: {
          scheduledPostId: post.id,
          instagramAccountId: data.accountId,
        },
        status: 'PENDING',
        priority: isImmediate ? 8 : 10,
        runAfter: targetScheduledTime,
      },
    });

    await this.prisma.instagramScheduledPost.update({
      where: { id: post.id },
      data: { backgroundJobId: job.id },
    });

    if (this.webhooksService) {
      this.webhooksService.dispatch(companyId, 'post.scheduled', {
        postId: post.id,
        accountId: data.accountId,
        mediaType: post.mediaType,
        caption: post.caption,
        scheduledAt: post.scheduledAt,
      });
    }

    return { success: true, post };
  }

  async updateScheduledPost(
    companyId: string,
    postId: string,
    data: {
      scheduledAt?: string;
      caption?: string;
      mediaUrls?: string[];
      coverUrl?: string | null;
      mediaType?: 'IMAGE' | 'REEL' | 'CAROUSEL' | 'STORY';
      status?: 'DRAFT' | 'SCHEDULED';
    },
  ) {
    const post = await this.prisma.instagramScheduledPost.findFirst({
      where: { id: postId, companyId },
    });

    if (!post) {
      throw new NotFoundException('Scheduled post not found');
    }

    if (post.status === 'PUBLISHED') {
      throw new BadRequestException('Cannot edit already published post');
    }

    const updateData: any = {};
    if (data.caption !== undefined) updateData.caption = data.caption;
    if (data.mediaUrls !== undefined) updateData.mediaUrls = data.mediaUrls;
    if (data.coverUrl !== undefined) updateData.coverUrl = data.coverUrl;
    if (data.mediaType !== undefined) updateData.mediaType = data.mediaType;

    const transitioningToScheduled = post.status === 'DRAFT' && data.status === 'SCHEDULED';

    if (data.status && data.status !== post.status) {
      updateData.status = data.status;
    }

    if (data.scheduledAt || transitioningToScheduled) {
      const newTime = data.scheduledAt ? new Date(data.scheduledAt) : post.scheduledAt;
      updateData.scheduledAt = newTime;
      if (!data.status && post.status !== 'DRAFT') {
        updateData.status = 'SCHEDULED';
      }
      updateData.errorMessage = null;

      // If activating a draft to scheduled, create background job if missing
      if (transitioningToScheduled && !post.backgroundJobId) {
        const job = await this.prisma.backgroundJob.create({
          data: {
            jobType: 'PUBLISH_INSTAGRAM_POST',
            instagramAccountId: post.instagramAccountId,
            payload: {
              scheduledPostId: post.id,
              instagramAccountId: post.instagramAccountId,
            },
            status: 'PENDING',
            priority: 10,
            runAfter: newTime,
          },
        });
        updateData.backgroundJobId = job.id;
      } else if (post.backgroundJobId) {
        // Update background job's runAfter time
        await this.prisma.backgroundJob.update({
          where: { id: post.backgroundJobId },
          data: {
            runAfter: newTime,
            status: 'PENDING',
          },
        }).catch(() => null);
      }
    }

    const updated = await this.prisma.instagramScheduledPost.update({
      where: { id: postId },
      data: updateData,
    });

    return { success: true, post: updated };
  }

  async deleteScheduledPost(companyId: string, postId: string) {
    const post = await this.prisma.instagramScheduledPost.findFirst({
      where: { id: postId, companyId },
    });

    if (!post) {
      throw new NotFoundException('Scheduled post not found');
    }

    if (post.backgroundJobId) {
      await this.prisma.backgroundJob.delete({
        where: { id: post.backgroundJobId },
      }).catch(() => null);
    }

    await this.prisma.instagramScheduledPost.delete({
      where: { id: postId },
    });

    return { success: true };
  }

}
