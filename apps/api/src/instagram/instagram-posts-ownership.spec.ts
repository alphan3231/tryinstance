import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { InstagramPostsService } from './services/instagram-posts.service';
import { InstagramMediaService } from './services/instagram-media.service';

describe('Scheduled post automationRuleId account ownership (#96)', () => {
  let mockPrisma: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = {
      instagramAccount: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'acc_a',
          companyId: 'company_a',
          instagramUserId: 'ig_a',
          isActive: true,
          accessToken: 'tok_a',
        }),
      },
      automation: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
      },
      instagramScheduledPost: {
        create: vi.fn().mockResolvedValue({ id: 'post_1', mediaType: 'IMAGE', scheduledAt: new Date() }),
        update: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([]),
      },
      backgroundJob: {
        create: vi.fn().mockResolvedValue({ id: 'job_1' }),
      },
    };
  });

  it('rejects createScheduledPost when automationRuleId does not belong to account', async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    const service = new InstagramPostsService(mockPrisma);

    await expect(
      service.createScheduledPost('company_a', {
        accountId: 'acc_a',
        mediaUrls: ['https://example.com/a.jpg'],
        automationRuleId: 'auto_from_company_b',
      }),
    ).rejects.toThrow(NotFoundException);

    expect(mockPrisma.automation.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'auto_from_company_b',
        folder: { instagramAccountId: 'acc_a' },
      },
      select: { id: true },
    });
    expect(mockPrisma.instagramScheduledPost.create).not.toHaveBeenCalled();
  });

  it('allows createScheduledPost when automationRuleId belongs to account', async () => {
    mockPrisma.automation.findFirst.mockResolvedValue({ id: 'auto_from_company_a' });
    const service = new InstagramPostsService(mockPrisma);

    const res = await service.createScheduledPost('company_a', {
      accountId: 'acc_a',
      mediaUrls: ['https://example.com/a.jpg'],
      automationRuleId: 'auto_from_company_a',
      isDraft: true,
    });

    expect(res.success).toBe(true);
    expect(mockPrisma.instagramScheduledPost.create).toHaveBeenCalled();
  });

  it('scopes scheduled automation lookup in getMedia to instagramAccount.id', async () => {
    mockPrisma.instagramScheduledPost.findMany.mockResolvedValue([
      {
        id: 'sp_1',
        automationRuleId: 'auto_foreign',
        mediaType: 'IMAGE',
        mediaUrls: ['https://example.com/a.jpg'],
        caption: 'test',
        scheduledAt: new Date(),
      },
    ]);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [] }),
    }) as any;

    const mediaService = new InstagramMediaService(mockPrisma);
    await mediaService.getMedia('company_a', 'acc_a');

    expect(mockPrisma.automation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ['auto_foreign'] },
          folder: { instagramAccountId: 'acc_a' },
        }),
      }),
    );
  });
});
