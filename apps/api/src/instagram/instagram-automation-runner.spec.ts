import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InstagramAutomationRunnerService, interpolateExecutionVariables } from './services/instagram-automation-runner.service';

describe('InstagramAutomationRunnerService - Email Capture & Retry Validation', () => {
  let runner: InstagramAutomationRunnerService;
  let mockPrisma: any;

  const mockAccount = { id: 'acc_123', instagramId: 'meta_inst_123' };
  const senderId = 'user_999';

  const mockAutomationWithCaptureEmail = {
    id: 'auto_1',
    isActive: true,
    nodes: [
      {
        nodeId: 'node_dm_1',
        type: 'ACTION_SEND_DM',
        config: {
          message: 'What is your email address?',
          waitForReplyAfterSend: true,
          captureEmail: true,
          emailRetryMessage: 'Please provide a valid email address:',
          emailMaxRetries: 2,
        },
        nextNodeIds: ['node_dm_2'],
      },
      {
        nodeId: 'node_dm_2',
        type: 'ACTION_SEND_DM',
        config: {
          message: 'Thank you! Link sent.',
          waitForReplyAfterSend: false,
        },
        nextNodeIds: [],
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends retry DM and keeps execution WAITING when user replies with an invalid email', async () => {
    const waitingExecution = {
      id: 'exec_100',
      automationId: 'auto_1',
      currentNodeId: 'node_dm_1',
      status: 'WAITING',
      startedAt: new Date(),
      variables: {},
      automation: mockAutomationWithCaptureEmail,
    };

    let updatedExecutionData: any = null;
    let createdJobData: any = null;

    mockPrisma = {
      automationExecution: {
        findFirst: vi.fn().mockResolvedValue(waitingExecution),
        update: vi.fn().mockImplementation(({ data }) => {
          updatedExecutionData = data;
          return Promise.resolve({ ...waitingExecution, ...data });
        }),
      },
      instagramUserProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'prof_1', fullName: 'Alex Smith', username: 'alex' }),
        update: vi.fn().mockResolvedValue({}),
      },
      backgroundJob: {
        create: vi.fn().mockImplementation(({ data }) => {
          createdJobData = data;
          return Promise.resolve({ id: 'job_1', ...data });
        }),
      },
      contactCapture: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({ id: 'cc_1' }),
      },
      audienceListMember: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    runner = new InstagramAutomationRunnerService(mockPrisma as any);

    // User replies with "idk" instead of an email
    const handled = await runner.resumeWaitingExecution(
      mockAccount,
      senderId,
      'conv_1',
      'idk not sure',
    );

    expect(handled).toBe(true);
    // Verified: Execution stays WAITING with retry count incremented
    expect(updatedExecutionData.status).toBe('WAITING');
    expect(updatedExecutionData.variables._emailRetryCount).toBe(1);

    // Verified: BackgroundJob created to send retry DM
    expect(createdJobData).toBeDefined();
    expect(createdJobData.jobType).toBe('SEND_DM');
    expect(createdJobData.payload.message).toBe('Please provide a valid email address:');
    expect(createdJobData.payload.recipientId).toBe(senderId);

    // Verified: Profile email was NOT updated with garbage text
    expect(mockPrisma.instagramUserProfile.update).not.toHaveBeenCalled();
  });

  it('captures email, clears retry counter, and proceeds to next node when valid email is sent', async () => {
    const waitingExecution = {
      id: 'exec_100',
      automationId: 'auto_1',
      currentNodeId: 'node_dm_1',
      status: 'WAITING',
      startedAt: new Date(),
      variables: { _emailRetryCount: 1 },
      automation: mockAutomationWithCaptureEmail,
    };

    let profileUpdatedData: any = null;
    let createdJobData: any = null;
    let executionUpdateData: any = null;

    mockPrisma = {
      automationExecution: {
        findFirst: vi.fn().mockResolvedValue(waitingExecution),
        update: vi.fn().mockImplementation(({ data }) => {
          executionUpdateData = data;
          return Promise.resolve({ ...waitingExecution, ...data });
        }),
      },
      instagramUserProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'prof_1', fullName: 'Alex Smith', username: 'alex' }),
        update: vi.fn().mockImplementation(({ data }) => {
          profileUpdatedData = data;
          return Promise.resolve({ id: 'prof_1', ...data });
        }),
      },
      backgroundJob: {
        create: vi.fn().mockImplementation(({ data }) => {
          createdJobData = data;
          return Promise.resolve({ id: 'job_2', ...data });
        }),
      },
      contactCapture: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({ id: 'cc_1' }),
      },
      audienceListMember: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    runner = new InstagramAutomationRunnerService(mockPrisma as any);

    // User replies with a valid email
    const handled = await runner.resumeWaitingExecution(
      mockAccount,
      senderId,
      'conv_1',
      'My email is alex@example.com thanks!',
    );

    expect(handled).toBe(true);

    // Verified: CRM profile updated with extracted email
    expect(profileUpdatedData).toBeDefined();
    expect(profileUpdatedData.email).toBe('alex@example.com');

    // Verified: ContactCapture upserted
    expect(mockPrisma.contactCapture.upsert).toHaveBeenCalled();

    // Verified: Retry count was cleaned up from variables
    expect(executionUpdateData.variables._emailRetryCount).toBeUndefined();
    expect(executionUpdateData.variables.email).toBe('alex@example.com');

    // Verified: Downstream node (node_dm_2) was triggered
    expect(executionUpdateData.currentNodeId).toBe('node_dm_2');
    expect(createdJobData.payload.message).toBe('Thank you! Link sent.');
  });

  it('proceeds downstream when max retries limit is exceeded without locking the user', async () => {
    const waitingExecution = {
      id: 'exec_100',
      automationId: 'auto_1',
      currentNodeId: 'node_dm_1',
      status: 'WAITING',
      startedAt: new Date(),
      variables: { _emailRetryCount: 2 }, // already at maxRetries (2)
      automation: mockAutomationWithCaptureEmail,
    };

    let executionUpdateData: any = null;
    let createdJobData: any = null;

    mockPrisma = {
      automationExecution: {
        findFirst: vi.fn().mockResolvedValue(waitingExecution),
        update: vi.fn().mockImplementation(({ data }) => {
          executionUpdateData = data;
          return Promise.resolve({ ...waitingExecution, ...data });
        }),
      },
      instagramUserProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'prof_1', fullName: 'Alex Smith', username: 'alex' }),
        update: vi.fn().mockResolvedValue({}),
      },
      backgroundJob: {
        create: vi.fn().mockImplementation(({ data }) => {
          createdJobData = data;
          return Promise.resolve({ id: 'job_3', ...data });
        }),
      },
      contactCapture: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({ id: 'cc_1' }),
      },
      audienceListMember: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    runner = new InstagramAutomationRunnerService(mockPrisma as any);

    // User replies with non-email again after reaching max retries
    const handled = await runner.resumeWaitingExecution(
      mockAccount,
      senderId,
      'conv_1',
      'still not giving email',
    );

    expect(handled).toBe(true);

    // Verified: It did not loop indefinitely, but continued to the downstream node
    expect(executionUpdateData.currentNodeId).toBe('node_dm_2');
    expect(createdJobData.payload.message).toBe('Thank you! Link sent.');
    expect(executionUpdateData.variables._emailRetryCount).toBeUndefined();
  });

  it('ignores cross-company targetAudienceListId when capturing contact info', async () => {
    const waitingExecution = {
      id: 'exec_cross_tenant',
      automationId: 'auto_1',
      currentNodeId: 'node_dm_1',
      status: 'WAITING',
      startedAt: new Date(),
      variables: {},
      automation: {
        ...mockAutomationWithCaptureEmail,
        nodes: [
          {
            ...mockAutomationWithCaptureEmail.nodes[0],
            config: {
              ...mockAutomationWithCaptureEmail.nodes[0].config,
              targetAudienceListId: 'list_company_b',
            },
          },
          mockAutomationWithCaptureEmail.nodes[1],
        ],
      },
    };

    const contactCaptureUpsert = vi.fn().mockResolvedValue({ id: 'cap_1' });
    const audienceListFindFirst = vi.fn().mockResolvedValue(null);
    const audienceListMemberUpsert = vi.fn().mockResolvedValue({});
    const dispatchDualWrite = vi.fn().mockResolvedValue(undefined);

    mockPrisma = {
      automationExecution: {
        findFirst: vi.fn().mockResolvedValue(waitingExecution),
        update: vi.fn().mockResolvedValue({}),
      },
      instagramUserProfile: {
        findUnique: vi.fn().mockResolvedValue({ username: 'alice' }),
        update: vi.fn().mockResolvedValue({}),
      },
      contactCapture: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: contactCaptureUpsert,
      },
      audienceList: {
        findFirst: audienceListFindFirst,
      },
      audienceListMember: {
        upsert: audienceListMemberUpsert,
      },
      backgroundJob: {
        create: vi.fn().mockResolvedValue({ id: 'job_1' }),
      },
    };

    runner = new InstagramAutomationRunnerService(
      mockPrisma,
      undefined,
      undefined,
      { dispatchDualWrite } as any,
    );

    await runner.resumeWaitingExecution(
      { id: 'acc_123', companyId: 'company_a', instagramId: 'meta_inst_123' },
      senderId,
      'conv_1',
      'alice@example.com',
    );

    expect(audienceListFindFirst).toHaveBeenCalledWith({
      where: { id: 'list_company_b', companyId: 'company_a' },
      select: { id: true },
    });
    expect(contactCaptureUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ targetAudienceListId: null }),
      }),
    );
    expect(audienceListMemberUpsert).not.toHaveBeenCalled();
    expect(dispatchDualWrite).toHaveBeenCalledWith(
      expect.objectContaining({ targetAudienceListId: null }),
    );
  });

  it('links targetAudienceListId when the audience list belongs to the same company', async () => {
    const waitingExecution = {
      id: 'exec_same_tenant',
      automationId: 'auto_1',
      currentNodeId: 'node_dm_1',
      status: 'WAITING',
      startedAt: new Date(),
      variables: {},
      automation: {
        ...mockAutomationWithCaptureEmail,
        nodes: [
          {
            ...mockAutomationWithCaptureEmail.nodes[0],
            config: {
              ...mockAutomationWithCaptureEmail.nodes[0].config,
              targetAudienceListId: 'list_company_a',
            },
          },
          mockAutomationWithCaptureEmail.nodes[1],
        ],
      },
    };

    const contactCaptureUpsert = vi.fn().mockResolvedValue({ id: 'cap_2' });
    const audienceListFindFirst = vi.fn().mockResolvedValue({ id: 'list_company_a' });
    const audienceListMemberUpsert = vi.fn().mockResolvedValue({});
    const dispatchDualWrite = vi.fn().mockResolvedValue(undefined);

    mockPrisma = {
      automationExecution: {
        findFirst: vi.fn().mockResolvedValue(waitingExecution),
        update: vi.fn().mockResolvedValue({}),
      },
      instagramUserProfile: {
        findUnique: vi.fn().mockResolvedValue({ username: 'bob' }),
        update: vi.fn().mockResolvedValue({}),
      },
      contactCapture: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: contactCaptureUpsert,
      },
      audienceList: {
        findFirst: audienceListFindFirst,
      },
      audienceListMember: {
        upsert: audienceListMemberUpsert,
      },
      backgroundJob: {
        create: vi.fn().mockResolvedValue({ id: 'job_2' }),
      },
    };

    runner = new InstagramAutomationRunnerService(
      mockPrisma,
      undefined,
      undefined,
      { dispatchDualWrite } as any,
    );

    await runner.resumeWaitingExecution(
      { id: 'acc_123', companyId: 'company_a', instagramId: 'meta_inst_123' },
      senderId,
      'conv_1',
      'bob@example.com',
    );

    expect(contactCaptureUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ targetAudienceListId: 'list_company_a' }),
      }),
    );
    expect(audienceListMemberUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { audienceListId: 'list_company_a', contactCaptureId: 'cap_2' },
      }),
    );
    expect(dispatchDualWrite).toHaveBeenCalledWith(
      expect.objectContaining({ targetAudienceListId: 'list_company_a' }),
    );
  });

});

describe('interpolateExecutionVariables', () => {
  it('escapes regex metacharacters in variable names without throwing', () => {
    const vars = {
      'price($)': '$19.99',
      'item[0]': 'Widget',
      promo_code: 'SAVE20',
    };

    expect(
      interpolateExecutionVariables('Cost {{price($)}} for {item[0]} with {{PROMO_CODE}}', vars),
    ).toBe('Cost $19.99 for Widget with SAVE20');

    expect(
      interpolateExecutionVariables('Single braces: {price($)} and {promo_code}', vars),
    ).toBe('Single braces: $19.99 and SAVE20');
  });
});
