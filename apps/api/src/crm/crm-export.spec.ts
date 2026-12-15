import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import englishMessages from '../../../web/locales/en.json';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';
import type { PrismaService } from '../prisma/prisma.service';

const accountId = 'account-a';
const companyId = 'company-a';
const leadFields = ['originAutomation', 'originFolder', 'audienceList', 'inSalesChat', 'conversationStage'];
const requestedFields = ['id', ...Object.keys(englishMessages.crmExport)].join(',');

const profile = (index: number) => ({
  id: `lead-${String(index).padStart(5, '0')}`,
  instagramUserId: `participant-${index}`,
  instagramAccountId: accountId,
  username: 'synthetic',
  inSalesChat: index === 0,
});

const run = (id: string, name: string, startedAt: number, account = accountId) => ({
  id,
  instagramUserId: profile(0).instagramUserId,
  startedAt,
  automation: {
    id: `automation-${id}`,
    name,
    folder: { id: 'folder-a', name: `Folder & ${account}`, color: 'blue', instagramAccountId: account },
    nodes: [{ type: 'ACTION_AI_AGENT', config: { crmSync: { selectedStages: ['FOLLOW_UP'] } } }],
  },
});

function fixture(size = 2) {
  const leads = Array.from({ length: size }, (_, index) => profile(index));
  const runs = [
    run('old', 'Old automation', 1),
    run('latest-a', 'Lower ID at same time', 3),
    run('latest-z', 'Latest, "quoted"', 3),
    run('foreign', 'Other account automation', 4, 'account-b'),
  ];
  const membership = {
    createdAt: new Date('2026-01-01T00:00:00Z'),
    audienceList: { id: 'list-a', name: 'Returning & active', color: 'blue', companyId },
  };
  const stores = {
    instagramAccount: { findFirst: vi.fn(async ({ where }) =>
      where.id === accountId && where.companyId === companyId ? { id: accountId } : null) },
    instagramUserProfile: {
      findMany: vi.fn(async ({ where, take, skip = 0, cursor, select }) => {
        if (where.id) {
          expect(where.instagramAccountId).toBe(accountId);
          return leads.filter(({ id }) => where.id.in.includes(id)).reverse();
        }
        expect(where.AND).toContainEqual({ instagramAccountId: accountId });
        const start = cursor ? leads.findIndex((lead) => lead.id === cursor.id) + skip : skip;
        const matching = leads.slice(start, take ? start + take : undefined);
        return select?.id ? matching.map(({ id }) => ({ id })) : matching;
      }),
      count: vi.fn(async () => leads.length),
      aggregate: vi.fn(async () => ({ _avg: { qualificationScore: null } })),
    },
    contactCapture: { findMany: vi.fn(async ({ where, include }) => {
      expect(where.instagramAccountId).toBe(accountId);
      const audienceLists = [membership, { audienceList: { companyId: 'company-b', name: 'Foreign list' } }];
      const filter = include?.audienceListMembers?.where?.audienceList?.companyId;
      return where.instagramUserId.in.includes(profile(0).instagramUserId) ? [{
        id: 'capture-a', instagramUserId: profile(0).instagramUserId,
        audienceListMembers: filter ? audienceLists.filter((m) => m.audienceList.companyId === filter) : audienceLists,
      }] : [];
    }) },
    conversation: { findMany: vi.fn(async ({ where }) => {
      expect(where.instagramAccountId).toBe(accountId);
      return [
        { id: 'convo-a', participantId: profile(0).instagramUserId, currentFunnelStage: 'FOLLOW_UP' },
        { id: 'convo-b', participantId: profile(1).instagramUserId, currentFunnelStage: 'INITIAL_CONTACT' },
      ].filter((conv) => where.participantId.in.includes(conv.participantId));
    }) },
    client: { $queryRaw: vi.fn(async (_sql: TemplateStringsArray, account: string, ids: { values: string[] }) => {
      const sql = _sql.join('?');
      expect(sql).toContain('DISTINCT ON (execution."instagramUserId")');
      expect(sql).toContain('folder."instagramAccountId" = ?');
      expect(sql).toContain('execution."startedAt" DESC, execution.id DESC');
      expect(account).toBe(accountId);
      const matched = runs
        .filter((execution) => ids.values.includes(execution.instagramUserId) && execution.automation.folder.instagramAccountId === account)
        .sort((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id));
      return matched.length ? [{ id: matched[0].id }] : [];
    }) },
    automationExecution: { findMany: vi.fn(async ({ where }) => {
      const matching = runs.filter((execution) => execution.automation.folder.instagramAccountId === where.automation.folder.instagramAccountId);
      return where.id
        ? matching.filter((execution) => where.id.in.includes(execution.id))
        : matching.filter((execution) => where.instagramUserId.in.includes(execution.instagramUserId))
          .sort((left, right) => right.startedAt - left.startedAt);
    }) },
    pendingFollowUp: { count: vi.fn(async () => 0) },
  };
  const controller = new CrmController(new CrmService(stores as unknown as PrismaService));
  const request = async (query: Parameters<CrmService['getLeads']>[2]) => {
    const response = { json: vi.fn(), send: vi.fn(), setHeader: vi.fn() };
    await controller.getLeads({ id: 'operator-a', companyId }, { accountId, ...query }, response as never);
    return response;
  };
  return { stores, request };
}

describe('CRM leads export', () => {
  it('reconciles the dashboard’s opt-in fields across page, CSV and XML', async () => {
    const { request, stores } = fixture();
    expect(Object.keys(englishMessages.crmExport)).toEqual(leadFields);
    const paged = await request({ page: 1, limit: 1 });
    const [lead] = paged.json.mock.calls[0][0].leads;
    expect(lead).toMatchObject({
      originAutomation: { automationName: 'Latest, "quoted"', folderName: 'Folder & account-a', selectedStages: ['FOLLOW_UP'] },
      primaryAudienceList: { name: 'Returning & active' },
      audienceLists: [{ name: 'Returning & active' }],
      inSalesChat: true,
      currentFunnelStage: 'FOLLOW_UP',
    });
    expect(lead.audienceLists).toHaveLength(1);
    expect(paged.json.mock.calls[0][0].pagination).toMatchObject({ total: 2, hasMore: true });
    const [latestLookup] = stores.automationExecution.findMany.mock.calls;
    expect(latestLookup[0]).toMatchObject({
      where: { id: { in: ['latest-z'] } },
    });

    const csv = await request({ export: 'csv', fields: requestedFields });
    expect(csv.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv');
    expect(csv.send.mock.calls[0][0]).toBe([
      'ID,Origin Automation,Origin Folder,Audience List,In Sales Chat,Sales Chat Funnel Stage',
      'lead-00000,"Latest, ""quoted""",Folder & account-a,Returning & active,Yes,FOLLOW_UP',
      'lead-00001,,,,No,INITIAL_CONTACT',
    ].join('\n'));

    const xml = await request({ export: 'xml', fields: requestedFields });
    expect(xml.setHeader).toHaveBeenCalledWith('Content-Type', 'application/xml');
    const content = xml.send.mock.calls[0][0];
    expect(content).toContain('count="2"');
    expect(content).toContain('<originAutomation>Latest, &quot;quoted&quot;</originAutomation>');
    expect(content).toContain('<originFolder>Folder &amp; account-a</originFolder>');
    expect(content).toContain('<audienceList>Returning &amp; active</audienceList>');
    expect(content).toContain('<inSalesChat>Yes</inSalesChat>');
    expect(content).toContain('<conversationStage>FOLLOW_UP</conversationStage>');
    expect(content).toContain('<id>lead-00001</id>');
    expect(content).toContain('<audienceList></audienceList>');
    expect(content).toContain('<conversationStage>INITIAL_CONTACT</conversationStage>');
    expect(content).not.toMatch(/Foreign list|Other account automation/);
    expect(stores.automationExecution.findMany.mock.calls.slice(1)).toHaveLength(2);
    expect(stores.automationExecution.findMany.mock.calls.slice(1).every(([query]) => query.select.automation.select.nodes === false)).toBe(true);

    const defaults = await request({ export: 'csv' });
    expect(defaults.send.mock.calls[0][0].split('\n')[0]).toBe(
      'ID,Instagram User ID,Username,Full Name,Biography,Website,Qualification Score,Is Qualified,First Interaction Type,First Interaction At,Created At,Updated At',
    );
  });

  it('never queries a different account or enriches an empty export', async () => {
    const { request, stores } = fixture(0);
    await expect(request({ accountId: 'account-b', export: 'csv' })).rejects.toThrow(NotFoundException);
    expect(stores.instagramUserProfile.findMany).not.toHaveBeenCalled();
    const csv = await request({ export: 'csv', fields: 'id' });
    expect(csv.send).toHaveBeenCalledWith('ID');
    expect(stores.contactCapture.findMany).not.toHaveBeenCalled();
    expect(stores.client.$queryRaw).not.toHaveBeenCalled();
  });

  it('freezes the ordered account-scoped IDs before bounded hydration, even when scores move', async () => {
    const { request, stores } = fixture(501);
    const leads = Array.from({ length: 501 }, (_, index) => ({ ...profile(index), qualificationScore: index }));
    const initialIds = leads.map(({ id }) => id);
    let changed = false;
    const changeScores = () => {
      if (changed) return;
      changed = true;
      leads[0].qualificationScore = 1000;
      leads[500].qualificationScore = -1000;
    };
    stores.instagramUserProfile.findMany.mockImplementation(async ({ where, orderBy, take, skip = 0, cursor, select }) => {
      if (where.id) {
        expect(where.instagramAccountId).toBe(accountId);
        const details = leads.filter(({ id }) => where.id.in.includes(id)).reverse();
        changeScores();
        return details;
      }
      expect(where.AND).toContainEqual({ instagramAccountId: accountId });
      expect(orderBy).toEqual([{ qualificationScore: 'asc' }, { id: 'asc' }]);
      const sorted = [...leads].sort((left, right) => left.qualificationScore - right.qualificationScore);
      const start = cursor ? sorted.findIndex((lead) => lead.id === cursor.id) + skip : skip;
      const matching = sorted.slice(start, start + take);
      if (select?.id) return matching.map(({ id }) => ({ id }));
      changeScores();
      return matching;
    });

    const csv = await request({ export: 'csv', fields: 'id', sortBy: 'qualificationScore', sortOrder: 'asc' });
    const [, ...ids] = csv.send.mock.calls[0][0].split('\n');
    expect(changed).toBe(true);
    expect(ids).toEqual(initialIds);
    expect(new Set(ids).size).toBe(501);

    const queries = stores.instagramUserProfile.findMany.mock.calls.map(([query]) => query);
    expect(queries).toHaveLength(3);
    expect(queries[0]).toMatchObject({ take: 10001, select: { id: true } });
    expect(queries[1].where).toEqual({ instagramAccountId: accountId, id: { in: initialIds.slice(0, 500) } });
    expect(queries[2].where).toEqual({ instagramAccountId: accountId, id: { in: [initialIds[500]] } });
    expect(stores.contactCapture.findMany).toHaveBeenCalledTimes(2);
    expect(stores.conversation.findMany).toHaveBeenCalledTimes(2);
    expect(stores.client.$queryRaw).toHaveBeenCalledTimes(2);
    expect(stores.automationExecution.findMany).toHaveBeenCalledTimes(1);
  });

  it('signals a conflict when a selected lead disappears before its batch is hydrated', async () => {
    const { request, stores } = fixture(501);
    const findMany = stores.instagramUserProfile.findMany.getMockImplementation()!;
    stores.instagramUserProfile.findMany.mockImplementation((query) =>
      query.where.id?.in.includes(profile(500).id) ? Promise.resolve([]) : findMany(query),
    );
    await expect(request({ export: 'xml', fields: 'id' })).rejects.toMatchObject({
      status: 409,
      message: 'Leads changed during export. Try again.',
    });
    expect(stores.contactCapture.findMany).toHaveBeenCalledTimes(1);
  });

  it.each(['csv', 'xml'] as const)('signals overflow and accepts exactly 10,000 leads (%s)', async (format) => {
    const exact = fixture(10000);
    const result = await exact.request({ export: format, fields: 'id' });
    const content = result.send.mock.calls[0][0];
    expect(content).toContain('lead-09999');
    expect(format === 'csv' ? content.split('\n').length - 1 : (content.match(/<lead>/g) || []).length).toBe(10000);

    const oversized = fixture(10001);
    await expect(oversized.request({ export: format, fields: 'id' })).rejects.toThrow('Lead export is limited to 10,000 rows.');
    expect(oversized.stores.instagramUserProfile.findMany).toHaveBeenCalledTimes(1);
    expect(oversized.stores.instagramUserProfile.findMany.mock.lastCall?.[0]).toMatchObject({
      take: 10001, select: { id: true },
    });
    expect(oversized.stores.contactCapture.findMany).not.toHaveBeenCalled();
  });
});
