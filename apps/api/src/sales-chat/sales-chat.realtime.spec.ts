import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RedisService } from '../redis/redis.service';
import { SalesChatController, SSE_STREAM_MAX_LIFETIME_MS } from './sales-chat.controller';
import { SalesChatService } from './sales-chat.service';
import { firstValueFrom, take, toArray } from 'rxjs';

describe('SalesChat Real-Time Sync & SSE Stream', () => {
  let redisService: RedisService;
  let salesChatService: Partial<SalesChatService>;
  let salesChatController: SalesChatController;

  beforeEach(() => {
    redisService = new RedisService();
    redisService.onModuleInit();

    salesChatService = {
      subscribeToChatEvents: (companyId: string, handler: (event: any) => void) => {
        return redisService.subscribeToChatEvents(companyId, handler);
      },
      publishChatEvent: (companyId: string, event: any) => {
        return redisService.publishChatEvent(companyId, event);
      },
      shouldDeliverChatEventToUser: vi.fn().mockResolvedValue(true),
    };

    salesChatController = new SalesChatController(salesChatService as any);
  });

  it('publishes and receives chat events via RedisService Pub/Sub', async () => {
    const receivedEvents: any[] = [];
    const unsubscribe = redisService.subscribeToChatEvents('company_123', (evt) => {
      receivedEvents.push(evt);
    });

    await redisService.publishChatEvent('company_123', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_456',
      message: { id: 'msg_1', content: 'Hello there' },
    });

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].type).toBe('NEW_MESSAGE');
    expect(receivedEvents[0].conversationId).toBe('conv_456');
    expect(receivedEvents[0].message.content).toBe('Hello there');
    expect(receivedEvents[0].companyId).toBe('company_123');

    // Unsubscribe and verify no more events are received
    unsubscribe();
    await redisService.publishChatEvent('company_123', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_456',
      message: { id: 'msg_2', content: 'Another one' },
    });

    expect(receivedEvents).toHaveLength(1);
  });

  it('isolates events between different companies', async () => {
    const company1Events: any[] = [];
    const company2Events: any[] = [];

    const unsub1 = redisService.subscribeToChatEvents('company_A', (e) => company1Events.push(e));
    const unsub2 = redisService.subscribeToChatEvents('company_B', (e) => company2Events.push(e));

    await redisService.publishChatEvent('company_A', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_A',
      message: { id: 'm1', content: 'For Company A' },
    });

    expect(company1Events).toHaveLength(1);
    expect(company2Events).toHaveLength(0);

    unsub1();
    unsub2();
  });

  it('streams events to connected clients via controller streamEvents SSE', async () => {
    const mockUser = { companyId: 'company_stream_test' };
    const stream$ = salesChatController.streamEvents(mockUser);

    // Collect first 2 events: CONNECTED and NEW_MESSAGE
    const eventsPromise = firstValueFrom(stream$.pipe(take(2), toArray()));

    // Give microtask tick for connection handshake
    await new Promise((resolve) => setTimeout(resolve, 10));

    await redisService.publishChatEvent('company_stream_test', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_stream_1',
      message: { id: 'msg_stream', content: 'Live sub-second message' },
    });

    const events = await eventsPromise;
    expect(events).toHaveLength(2);
    expect((events[0].data as any).type).toBe('CONNECTED');
    expect((events[0].data as any).companyId).toBe('company_stream_test');
    expect((events[1].data as any).type).toBe('NEW_MESSAGE');
    expect((events[1].data as any).conversationId).toBe('conv_stream_1');
    expect((events[1].data as any).message.content).toBe('Live sub-second message');
  });

  it('filters out SSE events when shouldDeliverChatEventToUser returns false', async () => {
    (salesChatService.shouldDeliverChatEventToUser as any).mockResolvedValueOnce(false);
    const mockUser = { id: 'rep_1', role: 'MEMBER', companyId: 'company_strict_test' };
    const stream$ = salesChatController.streamEvents(mockUser);

    const eventsPromise = firstValueFrom(stream$.pipe(take(2), toArray()));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Blocked event (should be filtered out)
    await redisService.publishChatEvent('company_strict_test', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_other',
      message: { id: 'msg_blocked', content: 'Hidden' },
    });
    // Allowed event
    await redisService.publishChatEvent('company_strict_test', {
      type: 'NEW_MESSAGE',
      conversationId: 'conv_mine',
      message: { id: 'msg_allowed', content: 'Visible' },
    });

    const events = await eventsPromise;
    expect(events).toHaveLength(2);
    expect((events[0].data as any).type).toBe('CONNECTED');
    expect((events[1].data as any).conversationId).toBe('conv_mine');
  });

  describe('SSE stream maximum lifetime', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('completes the stream after 24 hours so the client silently re-authenticates', () => {
      vi.useFakeTimers();
      const unsubscribe = vi.fn();
      const controller = new SalesChatController({
        subscribeToChatEvents: vi.fn(() => unsubscribe),
        shouldDeliverChatEventToUser: vi.fn().mockResolvedValue(true),
      } as any);

      let completed = false;
      const subscription = controller
        .streamEvents({ companyId: 'company_lifetime_test' })
        .subscribe({ complete: () => { completed = true; } });

      vi.advanceTimersByTime(SSE_STREAM_MAX_LIFETIME_MS - 1);
      expect(completed).toBe(false);

      vi.advanceTimersByTime(1);
      expect(completed).toBe(true);
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      subscription.unsubscribe();
    });

    it('clears the max lifetime timer when the client disconnects early', () => {
      vi.useFakeTimers();
      const unsubscribe = vi.fn();
      const controller = new SalesChatController({
        subscribeToChatEvents: vi.fn(() => unsubscribe),
        shouldDeliverChatEventToUser: vi.fn().mockResolvedValue(true),
      } as any);

      let completed = false;
      const subscription = controller
        .streamEvents({ companyId: 'company_lifetime_test' })
        .subscribe({ complete: () => { completed = true; } });

      subscription.unsubscribe();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);

      vi.advanceTimersByTime(SSE_STREAM_MAX_LIFETIME_MS);
      expect(completed).toBe(false);
    });
  });
});
