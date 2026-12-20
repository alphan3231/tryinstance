import {
  Controller,
  Get,
  Post,
  Query,
  Param,
  Body,
  Headers,
  Sse,
  MessageEvent,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Observable } from 'rxjs';
import { SalesChatService } from './sales-chat.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import {
  SalesChatConversationsQueryDto,
  SalesChatMessagesQueryDto,
  SendSalesChatMessageDto,
  StoreHumanFollowUpDto,
  UpdateSalesChatTagDto,
  UpdateSalesChatStatusDto,
  ToggleAiDto,
  SuggestReplyDto,
  CloseDealDto,
  UpdateTeammateNotesDto,
  WhisperNoteDto,
  AssignConversationDto,
  ArchiveConversationDto,
  BulkConversationsDto,
} from './dto/sales-chat.dto';

/**
 * Maximum lifetime of an SSE stream. After this, the stream is closed gently
 * and the browser's EventSource silently reconnects, re-running
 * authentication, so a session revoked outside `removeTeamMember` (password
 * reset, session cleanup) cannot keep a stream alive indefinitely.
 */
export const SSE_STREAM_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Controller('sales-chat')
export class SalesChatController {
  constructor(private readonly salesChatService: SalesChatService) { }

  private getCompanyId(user: any): string {
    const companyId = user?.companyId || user?.company?.id || user?.ownedCompanies?.[0]?.id;
    if (!companyId) {
      throw new UnauthorizedException('Company required');
    }
    return companyId;
  }

  @SkipThrottle()
  @Sse('stream')
  streamEvents(@CurrentUser() user: any): Observable<MessageEvent> {
    const companyId = this.getCompanyId(user);

    return new Observable((subscriber) => {
      // 1. Initial connection handshake
      subscriber.next({
        data: {
          type: 'CONNECTED',
          companyId,
          timestamp: Date.now(),
        },
      });

      // 2. Keep-alive heartbeat every 25 seconds
      const heartbeatTimer = setInterval(() => {
        subscriber.next({
          data: {
            type: 'PING',
            timestamp: Date.now(),
          },
        });
      }, 25000);

      // 3. Subscribe to real-time events for this company
      const unsubscribe = this.salesChatService.subscribeToChatEvents(
        companyId,
        async (event) => {
          if (typeof this.salesChatService.shouldDeliverChatEventToUser === 'function') {
            const allowed = await this.salesChatService
              .shouldDeliverChatEventToUser(companyId, user, event)
              .catch(() => true);
            if (!allowed) return;
          }
          subscriber.next({
            data: event,
          });
        },
      );

      // 4. Maximum lifetime: close gently after 24 hours so the browser's
      // EventSource reconnects and re-runs authentication (silent re-auth).
      const maxLifetimeTimer = setTimeout(() => {
        subscriber.complete();
      }, SSE_STREAM_MAX_LIFETIME_MS);

      return () => {
        clearInterval(heartbeatTimer);
        clearTimeout(maxLifetimeTimer);
        unsubscribe();
      };
    });
  }

  @Get('conversations')
  async getConversations(
    @CurrentUser() user: any,
    @Query() query: SalesChatConversationsQueryDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.getConversations(companyId, {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 15,
      search: query.search,
      filter: query.filter,
      custody: query.custody,
      stage: query.stage,
      tag: query.tag,
      sortBy: query.sortBy,
      assignee: query.assignee,
      archived: query.archived,
      currentUser: { id: user.id, role: user.role },
    });
  }

  @Get('messages/:conversationId')
  async getMessages(
    @CurrentUser() user: any,
    @Param('conversationId') conversationId: string,
    @Query() query: SalesChatMessagesQueryDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.getMessages(companyId, conversationId, {
      limit: Number(query.limit) || 50,
      before: query.before,
    }, user);
  }

  @Post('conversations/:id/read')
  async markAsRead(
    @Param('id') conversationId: string,
    @Headers('x-company-id') companyId?: string,
    @CurrentUser() user?: any,
  ) {
    const finalCompanyId = companyId || (user ? this.getCompanyId(user) : undefined);
    if (!finalCompanyId) {
      throw new UnauthorizedException('Company required');
    }
    return this.salesChatService.markAsRead(finalCompanyId, conversationId, user);
  }

  @Post('send-message')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async sendMessage(
    @CurrentUser() user: any,
    @Body() dto: SendSalesChatMessageDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.sendMessage(
      companyId,
      dto.conversationId,
      dto.message,
      dto.mediaUrl,
      dto.messageType,
      user,
    );
  }

  @Post('suggest-reply')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async suggestReply(
    @CurrentUser() user: any,
    @Body() dto: SuggestReplyDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.suggestReply(
      companyId,
      dto.conversationId,
      user,
    );
  }

  @Post('close-deal')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async closeDeal(
    @CurrentUser() user: any,
    @Body() dto: CloseDealDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.closeDeal(
      companyId,
      dto.conversationId,
      dto.dealValue,
      dto.notes,
      user,
    );
  }

  @Post('notes')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async updateNotes(
    @CurrentUser() user: any,
    @Body() dto: UpdateTeammateNotesDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.updateNotes(
      companyId,
      dto.conversationId,
      dto.notes,
      user,
    );
  }

  @Post('store-human-follow-up')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async storeHumanFollowUp(
    @CurrentUser() user: any,
    @Body() dto: StoreHumanFollowUpDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.storeHumanFollowUp(
      companyId,
      dto.conversationId,
      dto.message,
    );
  }

  @Get('tags')
  async getTags(
    @CurrentUser() user: any,
    @Query('conversationId') conversationId: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.getTags(companyId, conversationId);
  }

  @Post('tags')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async updateTag(
    @CurrentUser() user: any,
    @Body() dto: UpdateSalesChatTagDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.updateTag(
      companyId,
      dto.conversationId,
      dto.action,
      dto.tag,
      user,
    );
  }

  @Post('status')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async updateStatus(
    @CurrentUser() user: any,
    @Body() dto: UpdateSalesChatStatusDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.updateStatus(
      companyId,
      dto.conversationId,
      dto.status,
      user,
    );
  }

  @Post('toggle-ai')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async toggleAi(
    @CurrentUser() user: any,
    @Body() dto: ToggleAiDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.toggleAi(
      companyId,
      dto.conversationId,
      dto.enabled,
      user,
    );
  }

  @Post('assign')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async assignConversation(
    @CurrentUser() user: any,
    @Body() dto: AssignConversationDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.assignConversation(
      companyId,
      dto.conversationId,
      dto.assignedToUserId ?? null,
      user,
    );
  }

  @Post('archive')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async archiveConversation(
    @CurrentUser() user: any,
    @Body() dto: ArchiveConversationDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.archiveConversation(
      companyId,
      dto.conversationId,
      dto.archived,
      user,
    );
  }

  @Post('conversations/bulk')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async bulkManageConversations(
    @CurrentUser() user: any,
    @Body() dto: BulkConversationsDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.bulkManageConversations(companyId, dto, user);
  }

  @Get('conversations/:conversationId/followups')
  async getFollowUps(
    @CurrentUser() user: any,
    @Param('conversationId') conversationId: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.getFollowUps(companyId, conversationId, user);
  }

  @Post('followups/:id/cancel')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async cancelFollowUp(
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.cancelFollowUp(companyId, id, user);
  }

  @Post('followups/:id/send-now')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async sendFollowUpNow(
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.sendFollowUpNow(companyId, id, user);
  }

  @Post('conversations/:conversationId/sync-meta')
  async syncMetaConversation(
    @CurrentUser() user: any,
    @Param('conversationId') conversationId: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.syncMetaConversation(companyId, conversationId, user);
  }

  @Post('sync-all-meta')
  async syncAllMeta(@CurrentUser() user: any) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.syncAllMetaConversations(companyId);
  }

  @Post('conversations/:conversationId/self-reflection')
  async runSelfReflection(
    @CurrentUser() user: any,
    @Param('conversationId') conversationId: string,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.runSelfReflection(companyId, conversationId, user);
  }

  @Post('whisper-note')
  @Roles('OWNER', 'ADMIN', 'MAINTAINER')
  async postWhisperNote(
    @CurrentUser() user: any,
    @Body() dto: WhisperNoteDto,
  ) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.postWhisperNote(
      companyId,
      dto.conversationId,
      dto.content,
      dto.authorName || user.name || 'Sales Rep',
      user,
    );
  }

  @Get('test')
  async runTest(@CurrentUser() user: any) {
    const companyId = this.getCompanyId(user);
    return this.salesChatService.runSystemCheck(companyId);
  }
}

