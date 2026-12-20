import * as crypto from 'crypto';
import { prisma } from '@instance/db';

export class ContainerNotReadyError extends Error {
  readonly isRateLimit = true;
  readonly retryAfterSeconds: number;
  readonly containerId: string;
  updatedPayload?: Record<string, any>;

  constructor(containerId: string, retryAfterSeconds = 10) {
    super(`Container ${containerId} transcoding in progress. Rescheduled check in ${retryAfterSeconds}s`);
    this.name = 'ContainerNotReadyError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.containerId = containerId;
  }
}

function getGraphApiBase(accessToken: string): string {
  if (accessToken && accessToken.startsWith('IGA')) {
    return process.env.INSTAGRAM_BASE_URL || 'https://graph.instagram.com/v21.0';
  }
  return process.env.INSTAGRAM_GRAPH_API_BASE || 'https://graph.facebook.com/v21.0';
}

export interface InstagramProfileResult {
  id: string;
  username?: string;
  name?: string;
  profile_pic?: string;
  biography?: string;
  website?: string;
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
  is_verified?: boolean;
  is_business_account?: boolean;
}

export class InstagramApiService {
  /**
   * Fetch Instagram user profile details from Meta Graph API
   */
  async fetchUserProfile(
    accessToken: string,
    instagramUserId: string,
  ): Promise<InstagramProfileResult> {
    const baseUrl = getGraphApiBase(accessToken);
    const fullFields = ['id', 'username', 'name', 'profile_pic', 'biography', 'website', 'followers_count', 'follows_count', 'media_count', 'is_business_account'].join(',');
    let url = `${baseUrl}/${instagramUserId}?fields=${fullFields}`;
    let response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    let data = await response.json().catch(() => ({}));

    if (!response.ok || data.error) {
      const basicFields = ['id', 'username', 'name', 'profile_pic'].join(',');
      url = `${baseUrl}/${instagramUserId}?fields=${basicFields}`;
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      data = await response.json().catch(() => ({}));
    }

    if (!response.ok || data.error) {
      const errorMsg = data.error?.message || `HTTP ${response.status}: Failed to fetch profile for ${instagramUserId}`;
      console.warn(`[InstagramApi] Profile fetch error for ${instagramUserId}:`, errorMsg);
      throw new Error(errorMsg);
    }

    return data as InstagramProfileResult;
  }

  /**
   * Send Instagram Direct Message via Graph API
   */
  async sendMessage(
    accessToken: string,
    recipientId: string,
    message: string,
    mediaUrl?: string,
    messageType: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE' = 'TEXT',
    buttons?: Array<{ type: 'reply' | 'link'; title: string; url?: string }>,
    buttonStyle: 'buttons' | 'quick_replies' = 'buttons',
    carouselCards?: Array<{
      imageUrl?: string;
      image_url?: string;
      title: string;
      subtitle?: string;
      buttons?: Array<{ type: 'reply' | 'link'; title: string; url?: string }>;
    }>,
    options?: {
      messagingType?: string;
      tag?: string;
      commentId?: string;
    },
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    try {
      const url = `${getGraphApiBase(accessToken)}/me/messages`;
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };

      const validButtons = Array.isArray(buttons)
        ? buttons.filter((b) => b && typeof b.title === 'string' && b.title.trim().length > 0)
        : [];

      const validCarouselCards = Array.isArray(carouselCards)
        ? carouselCards
          .filter((c) => c && typeof c.title === 'string' && c.title.trim().length > 0)
          .slice(0, 10)
        : [];

      // Videos are ALWAYS sent as clickable web links in the text message body.
      // Never send video links as raw Meta video binary attachments to avoid Meta rejection and risk of account restrictions.
      const isVideo =
        (messageType && messageType.toUpperCase() === 'VIDEO') ||
        (Boolean(mediaUrl) && (
          /youtube\.com|youtu\.be|loom\.com|vimeo\.com|drive\.google\.com|wistia\.com|vidyard\.com/i.test(mediaUrl!) ||
          /\.(mp4|mov|webm|avi|m4v|mkv)($|\?)/i.test(mediaUrl!)
        ));

      if (isVideo && mediaUrl) {
        message = message && message.trim() ? `${message.trim()}\n\n${mediaUrl}` : mediaUrl;
        mediaUrl = undefined;
        messageType = 'TEXT';
      }

      const effectiveMessagingType = options?.messagingType || 'RESPONSE';
      const tagPayload = options?.tag ? { tag: options.tag } : {};
      const recipientPayload = options?.commentId
        ? { comment_id: options.commentId }
        : { id: recipientId };

      const payload: any = {
        recipient: recipientPayload,
        messaging_type: effectiveMessagingType,
        ...tagPayload,
      };

      const isQuickReplyMode = buttonStyle === 'quick_replies';

      if (validCarouselCards.length > 0) {
        // Meta Generic Template Carousel: swipeable multi-card template (up to 10 cards)
        if (message && message.trim()) {
          try {
            await fetch(url, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                recipient: recipientPayload,
                messaging_type: effectiveMessagingType,
                ...tagPayload,
                message: { text: message.trim() },
              }),
            });
          } catch (textErr: any) {
            console.warn(`[InstagramApi] Failed to send accompanying text for carousel:`, textErr);
          }
        }

        const elements = validCarouselCards.map((card) => {
          const cardImg = card.imageUrl || (card as any).image_url;
          const cardButtons = Array.isArray(card.buttons)
            ? card.buttons.filter((b) => b && typeof b.title === 'string' && b.title.trim().length > 0).slice(0, 3)
            : [];

          const element: any = {
            title: card.title.trim().substring(0, 80),
          };

          if (card.subtitle && card.subtitle.trim()) {
            element.subtitle = card.subtitle.trim().substring(0, 80);
          }

          if (cardImg) {
            element.image_url = cardImg;
          }

          if (cardButtons.length > 0) {
            element.buttons = cardButtons.map((b) => {
              if (b.type === 'link' && b.url) {
                return {
                  type: 'web_url',
                  url: b.url.trim(),
                  title: b.title.trim().substring(0, 20),
                };
              }
              return {
                type: 'postback',
                title: b.title.trim().substring(0, 20),
                payload: b.title.trim().substring(0, 80),
              };
            });
          }

          return element;
        });

        payload.message = {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'generic',
              elements,
            },
          },
        };
      } else if (validButtons.length > 0) {
        if (isQuickReplyMode) {
          // Native Instagram Quick Replies: horizontal pill buttons floating above the user keyboard (up to 13 items)
          // Disappears immediately once the user taps an option, keeping conversation clean and preventing duplicate actions
          if (mediaUrl && messageType !== 'TEXT') {
            try {
              await fetch(url, {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({
                  recipient: recipientPayload,
                  messaging_type: effectiveMessagingType,
                  ...tagPayload,
                  message: {
                    attachment: {
                      type: messageType.toLowerCase(),
                      payload: { url: mediaUrl },
                    },
                  },
                }),
              });
            } catch (mediaErr: any) {
              console.warn(`[InstagramApi] Failed to send accompanying media for quick replies:`, mediaErr);
            }
          }

          payload.message = {
            text: (message || 'Please select an option:').substring(0, 1000),
            quick_replies: validButtons.slice(0, 13).map((b) => ({
              content_type: 'text',
              title: b.title.trim().substring(0, 20),
              payload: b.title.trim().substring(0, 80),
            })),
          };
        } else if (mediaUrl) {
          // If media is present, Generic Template embeds the image + title + buttons inside a card in the message thread
          const cardTitle = (message || 'Please tap below:').substring(0, 80);
          const cardSubtitle = message && message.length > 80 ? message.substring(80, 160) : undefined;

          payload.message = {
            attachment: {
              type: 'template',
              payload: {
                template_type: 'generic',
                elements: [
                  {
                    title: cardTitle,
                    ...(cardSubtitle ? { subtitle: cardSubtitle } : {}),
                    image_url: mediaUrl,
                    buttons: validButtons.slice(0, 3).map((b) => {
                      if (b.type === 'link' && b.url) {
                        return {
                          type: 'web_url',
                          url: b.url.trim(),
                          title: b.title.trim().substring(0, 20),
                        };
                      }
                      return {
                        type: 'postback',
                        title: b.title.trim().substring(0, 20),
                        payload: b.title.trim().substring(0, 20),
                      };
                    }),
                  },
                ],
              },
            },
          };
        } else {
          // Meta Button Template: embeds up to 3 buttons directly inside the message bubble (ManyChat style)
          payload.message = {
            attachment: {
              type: 'template',
              payload: {
                template_type: 'button',
                text: (message || 'Choose an option below:').substring(0, 640),
                buttons: validButtons.slice(0, 3).map((b) => {
                  if (b.type === 'link' && b.url) {
                    return {
                      type: 'web_url',
                      url: b.url.trim(),
                      title: b.title.trim().substring(0, 20),
                    };
                  }
                  return {
                    type: 'postback',
                    title: b.title.trim().substring(0, 20),
                    payload: b.title.trim().substring(0, 20),
                  };
                }),
              },
            },
          };
        }
      } else if (mediaUrl && messageType !== 'TEXT') {
        // If conversational text exists alongside the native attachment, dispatch text first so AI explanation is not lost
        if (message && message.trim()) {
          try {
            await fetch(url, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                recipient: recipientPayload,
                messaging_type: effectiveMessagingType,
                ...tagPayload,
                message: { text: message.trim() },
              }),
            });
          } catch (textErr: any) {
            console.warn(`[InstagramApi] Failed to send accompanying conversational text:`, textErr);
          }
        }

        const attachmentType = messageType.toLowerCase();
        payload.message = {
          attachment: {
            type: attachmentType,
            payload: { url: mediaUrl },
          },
        };
      } else {
        payload.message = { text: message };
      }

      let response = await fetch(url, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });

      let data = await response.json();

      // If button template failed, attempt Generic Template before falling back to text
      if ((!response.ok || data.error) && validButtons.length > 0 && !isQuickReplyMode) {
        const firstError = data.error?.message || `HTTP ${response.status}`;
        console.warn(`[InstagramApi] Primary button template attempt failed: ${firstError}. Trying Generic Template format...`);

        const genericPayload: any = {
          recipient: recipientPayload,
          messaging_type: effectiveMessagingType,
          ...tagPayload,
          message: {
            attachment: {
              type: 'template',
              payload: {
                template_type: 'generic',
                elements: [
                  {
                    title: (message || 'Please tap below:').substring(0, 80),
                    buttons: validButtons.slice(0, 3).map((b) => {
                      if (b.type === 'link' && b.url) {
                        return {
                          type: 'web_url',
                          url: b.url.trim(),
                          title: b.title.trim().substring(0, 20),
                        };
                      }
                      return {
                        type: 'postback',
                        title: b.title.trim().substring(0, 20),
                        payload: b.title.trim().substring(0, 20),
                      };
                    }),
                  },
                ],
              },
            },
          },
        };

        response = await fetch(url, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(genericPayload),
        });
        data = await response.json();
      }

      // If templates or quick replies fail completely, fallback to text message with links or option list
      if (!response.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${response.status}: Failed to send DM`;
        console.warn(`[InstagramApi] Interactive send failed: ${errorMsg}. Attempting text delivery...`);

        if (validButtons.length > 0) {
          let fallbackText = message || '';
          if (isQuickReplyMode) {
            fallbackText += (fallbackText ? '\n\n' : '') + 'Options:\n' + validButtons.map((b) => `• ${b.title}`).join('\n');
          } else {
            const linkButtons = validButtons.filter((b) => b.type === 'link' && b.url);
            if (linkButtons.length > 0) {
              fallbackText += (fallbackText ? '\n\n' : '') + linkButtons.map((b) => `[Link] ${b.title}: ${b.url}`).join('\n');
            }
          }

          response = await fetch(url, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              recipient: recipientPayload,
              messaging_type: effectiveMessagingType,
              ...tagPayload,
              message: { text: fallbackText || 'Hello!' },
            }),
          });
          data = await response.json();
        } else if (mediaUrl) {
          // If native attachment failed (e.g. Meta could not download image/audio), fallback to sending URL as text
          const fallbackText = message && message.trim() ? `${message.trim()}\n\n${mediaUrl}` : mediaUrl;
          response = await fetch(url, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              recipient: recipientPayload,
              messaging_type: effectiveMessagingType,
              ...tagPayload,
              message: { text: fallbackText },
            }),
          });
          data = await response.json();
        } else if (validCarouselCards.length > 0) {
          let fallbackText = message && message.trim() ? `${message.trim()}\n\n` : '';
          fallbackText += validCarouselCards.map((c) => {
            let cardText = `• ${c.title}`;
            if (c.subtitle) cardText += ` - ${c.subtitle}`;
            const linkBtns = (c.buttons || []).filter((b) => b.type === 'link' && b.url);
            if (linkBtns.length > 0) {
              cardText += '\n' + linkBtns.map((b) => `  ${b.title}: ${b.url}`).join('\n');
            }
            return cardText;
          }).join('\n\n');

          response = await fetch(url, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              recipient: recipientPayload,
              messaging_type: effectiveMessagingType,
              ...tagPayload,
              message: { text: fallbackText || 'Here is your info:' },
            }),
          });
          data = await response.json();
        }

        if (!response.ok || data.error) {
          const finalErrorMsg = data.error?.message || `HTTP ${response.status}: Failed to send DM`;
          console.warn(`[InstagramApi] Send message failed permanently:`, finalErrorMsg);
          return { success: false, error: finalErrorMsg };
        }
      }

      return { success: true, messageId: data.message_id || data.id };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Reply to a comment on an Instagram media post
   */
  async replyToComment(
    accessToken: string,
    commentId: string,
    message: string,
  ): Promise<{ success: boolean; commentId?: string; error?: string }> {
    try {
      const url = `${getGraphApiBase(accessToken)}/${commentId}/replies`;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ message }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${response.status}: Failed to reply to comment`;
        console.warn(`[InstagramApi] Comment reply failed:`, errorMsg);
        return { success: false, error: errorMsg };
      }

      return { success: true, commentId: data.id };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Like a user comment (sends Heart reaction)
   * Meta Graph API: POST /{ig-user-id}/likes?comment_id={comment-id}
   */
  async likeComment(
    accessToken: string,
    commentId: string,
    igUserId?: string,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const baseUrl = getGraphApiBase(accessToken);
      const targetUser = igUserId || 'me';
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };
      const url = `${baseUrl}/${targetUser}/likes?comment_id=${encodeURIComponent(commentId)}`;

      let response = await fetch(url, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ comment_id: commentId }),
      });

      let data = await response.json().catch(() => ({}));

      // Fallback: If /{igUserId}/likes failed and igUserId was passed, try /me/likes
      if ((!response.ok || data.error) && igUserId) {
        const fallbackUrl = `${baseUrl}/me/likes?comment_id=${encodeURIComponent(commentId)}`;
        const fbRes = await fetch(fallbackUrl, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ comment_id: commentId }),
        });
        const fbData = await fbRes.json().catch(() => ({}));
        if (fbRes.ok && !fbData.error) {
          return { success: true };
        }
      }

      if (!response.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${response.status}: Failed to like comment`;
        console.warn(`[InstagramApi] Comment like failed:`, errorMsg);
        return { success: false, error: errorMsg };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Hide a user comment on post/reel (removes it from public view on Instagram)
   * Meta Graph API: POST /{comment-id} with { hide: true }
   */
  async hideComment(
    accessToken: string,
    commentId: string,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const url = `${getGraphApiBase(accessToken)}/${commentId}?hide=true`;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ hide: true }),
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${response.status}: Failed to hide comment`;
        console.warn(`[InstagramApi] Comment hide failed:`, errorMsg);
        return { success: false, error: errorMsg };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Log an API error to InstagramAccountHealth and ApiErrorLog
   */
  async logApiError(
    instagramAccountId: string,
    endpoint: string,
    error: any,
    context?: { automationId?: string; userId?: string },
  ): Promise<void> {
    try {
      const errorCode = error?.code?.toString() || 'UNKNOWN';
      const errorMessage = error?.message || String(error);

      // 1. Record error log
      await prisma.apiErrorLog.create({
        data: {
          instagramAccountId,
          endpoint,
          errorCode,
          errorType: errorCode === '4' || errorCode === '429' ? 'RATE_LIMIT' : 'UNKNOWN',
          errorMessage,
          automationId: context?.automationId || null,
          userId: context?.userId || null,
        },
      });

      // 2. Update account health
      await prisma.instagramAccountHealth.upsert({
        where: { instagramAccountId },
        update: {
          lastErrorCode: errorCode,
          lastErrorMessage: errorMessage,
          consecutiveErrors: { increment: 1 },
          status: errorCode === '4' || errorCode === '429' ? 'THROTTLED' : undefined,
        },
        create: {
          instagramAccountId,
          lastErrorCode: errorCode,
          lastErrorMessage: errorMessage,
          consecutiveErrors: 1,
          status: errorCode === '4' || errorCode === '429' ? 'THROTTLED' : 'HEALTHY',
        },
      });
    } catch (err: any) {
      console.error('[InstagramApi] Failed to log API error:', err.message);
    }
  }

  /**
   * Create an Instagram media container for publishing
   */
  async createMediaContainer(
    accessToken: string,
    instagramUserId: string,
    params: {
      imageUrl?: string;
      videoUrl?: string;
      coverUrl?: string;
      mediaType?: 'IMAGE' | 'REEL' | 'VIDEO' | 'STORIES' | 'CAROUSEL';
      caption?: string;
      shareToFeed?: boolean;
      isCarouselItem?: boolean;
      children?: string[];
    },
  ): Promise<{ success: boolean; containerId?: string; error?: string }> {
    try {
      const baseUrl = getGraphApiBase(accessToken);
      const url = `${baseUrl}/${instagramUserId}/media`;

      const bodyPayload: Record<string, any> = {
        access_token: accessToken,
      };

      if (params.caption) bodyPayload.caption = params.caption;

      if (params.mediaType === 'STORIES') {
        bodyPayload.media_type = 'STORIES';
        if (params.videoUrl) {
          bodyPayload.video_url = params.videoUrl;
        } else if (params.imageUrl) {
          bodyPayload.image_url = params.imageUrl;
        }
      } else if (params.mediaType === 'REEL' || params.mediaType === 'VIDEO') {
        bodyPayload.media_type = 'REELS';
        bodyPayload.video_url = params.videoUrl || params.imageUrl;
        if (params.coverUrl) {
          bodyPayload.cover_url = params.coverUrl;
        }
        if (params.shareToFeed !== undefined) {
          bodyPayload.share_to_feed = params.shareToFeed;
        }
      } else if (params.mediaType === 'CAROUSEL') {
        bodyPayload.media_type = 'CAROUSEL';
        if (Array.isArray(params.children) && params.children.length > 0) {
          bodyPayload.children = params.children.join(',');
        }
      } else if (params.isCarouselItem) {
        bodyPayload.is_carousel_item = true;
        if (params.videoUrl) {
          bodyPayload.media_type = 'VIDEO';
          bodyPayload.video_url = params.videoUrl;
        } else {
          bodyPayload.image_url = params.imageUrl;
        }
      } else {
        if (params.imageUrl) {
          bodyPayload.image_url = params.imageUrl;
        }
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(bodyPayload),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        let errorMsg = data.error?.message || `HTTP ${res.status}: Failed to create media container`;
        if (errorMsg.toLowerCase().includes('aspect ratio is not supported')) {
          errorMsg = 'The aspect ratio is not supported by Instagram. Feed posts must be between 4:5 and 1.91:1. For 9:16 vertical media, select Reel or Story.';
        }
        console.warn('[InstagramApi] createMediaContainer error:', errorMsg);
        return { success: false, error: errorMsg };
      }

      return { success: true, containerId: data.id };
    } catch (err: any) {
      console.error('[InstagramApi] createMediaContainer exception:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Check processing status of a media container
   */
  async checkContainerStatus(
    accessToken: string,
    containerId: string,
  ): Promise<{ statusCode: 'EXPIRED' | 'ERROR' | 'FINISHED' | 'IN_PROGRESS'; error?: string }> {
    try {
      const baseUrl = getGraphApiBase(accessToken);
      const url = `${baseUrl}/${containerId}?fields=status_code`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const data = await res.json();

      if (!res.ok || data.error) {
        return { statusCode: 'ERROR', error: data.error?.message || 'Failed to check container status' };
      }

      return { statusCode: data.status_code || 'IN_PROGRESS' };
    } catch (err: any) {
      return { statusCode: 'ERROR', error: err.message };
    }
  }

  /**
   * Publish a ready media container to Instagram
   */
  async publishMediaContainer(
    accessToken: string,
    instagramUserId: string,
    creationId: string,
  ): Promise<{ success: boolean; mediaId?: string; error?: string }> {
    try {
      const baseUrl = getGraphApiBase(accessToken);
      const url = `${baseUrl}/${instagramUserId}/media_publish`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          creation_id: creationId,
        }),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${res.status}: Failed to publish media container`;
        console.warn('[InstagramApi] publishMediaContainer error:', errorMsg);
        return { success: false, error: errorMsg };
      }

      return { success: true, mediaId: data.id };
    } catch (err: any) {
      console.error('[InstagramApi] publishMediaContainer exception:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Non-blocking poll for container processing and publish when ready
   */
  async waitForContainerAndPublish(
    accessToken: string,
    instagramUserId: string,
    containerId: string,
  ): Promise<{ success: boolean; mediaId?: string; error?: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      const status = await this.checkContainerStatus(accessToken, containerId);
      if (status.statusCode === 'ERROR' || status.statusCode === 'EXPIRED') {
        return { success: false, error: `Media processing failed on Instagram: ${status.error || status.statusCode}` };
      }

      if (status.statusCode === 'FINISHED') {
        const pub = await this.publishMediaContainer(accessToken, instagramUserId, containerId);
        if (pub.success) return pub;
        if (!pub.error?.includes('Media ID is not available')) {
          return pub;
        }
      }
    }

    // If still in-progress or Media ID not ready yet, reschedule gracefully via ContainerNotReadyError
    throw new ContainerNotReadyError(containerId, 5);
  }

  /**
   * Fetch permalink for published media
   */
  async getMediaPermalink(accessToken: string, mediaId: string): Promise<string | null> {
    try {
      const baseUrl = getGraphApiBase(accessToken);
      const url = `${baseUrl}/${mediaId}?fields=permalink`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const data = await res.json();
      return data?.permalink || null;
    } catch {
      return null;
    }
  }

  /**
   * Full pipeline to publish a scheduled Instagram post
   */
  async publishScheduledPost(
    scheduledPostId: string,
    existingContainerId?: string,
  ): Promise<{ success: boolean; instagramMediaId?: string; publishedUrl?: string; error?: string }> {
    const post = await prisma.instagramScheduledPost.findUnique({
      where: { id: scheduledPostId },
      include: { instagramAccount: true },
    });

    if (!post) {
      return { success: false, error: `Scheduled post ${scheduledPostId} not found` };
    }

    if (!post.instagramAccount || !post.instagramAccount.accessToken) {
      await prisma.instagramScheduledPost.update({
        where: { id: scheduledPostId },
        data: { status: 'FAILED', errorMessage: 'Connected Instagram account has no active access token' },
      });
      return { success: false, error: 'No active access token' };
    }

    const { accessToken, instagramUserId } = post.instagramAccount;

    // Mark as PROCESSING
    await prisma.instagramScheduledPost.update({
      where: { id: scheduledPostId },
      data: { status: 'PROCESSING' },
    });

    try {
      let publishedMediaId: string | undefined;

      if (post.mediaType === 'IMAGE') {
        let containerId = existingContainerId;
        if (!containerId) {
          const imageUrl = post.mediaUrls[0];
          if (!imageUrl) throw new Error('No media URL provided for image post');

          const container = await this.createMediaContainer(accessToken, instagramUserId, {
            imageUrl,
            caption: post.caption || undefined,
          });

          if (!container.success || !container.containerId) {
            throw new Error(container.error || 'Failed to create image container');
          }
          containerId = container.containerId;
        }

        const publishRes = await this.waitForContainerAndPublish(accessToken, instagramUserId, containerId);
        if (!publishRes.success || !publishRes.mediaId) {
          throw new Error(publishRes.error || 'Failed to publish image container');
        }
        publishedMediaId = publishRes.mediaId;

      } else if (post.mediaType === 'REEL') {
        let containerId = existingContainerId;
        if (!containerId) {
          const videoUrl = post.mediaUrls[0];
          if (!videoUrl) throw new Error('No video URL provided for Reel');

          const container = await this.createMediaContainer(accessToken, instagramUserId, {
            videoUrl,
            coverUrl: (post as any).coverUrl || undefined,
            mediaType: 'REEL',
            caption: post.caption || undefined,
            shareToFeed: true,
          });

          if (!container.success || !container.containerId) {
            throw new Error(container.error || 'Failed to create Reel container');
          }
          containerId = container.containerId;
        }

        const publishRes = await this.waitForContainerAndPublish(accessToken, instagramUserId, containerId);
        if (!publishRes.success || !publishRes.mediaId) {
          throw new Error(publishRes.error || 'Failed to publish Reel');
        }
        publishedMediaId = publishRes.mediaId;

      } else if (post.mediaType === 'CAROUSEL') {
        let containerId = existingContainerId;
        if (!containerId) {
          if (!post.mediaUrls || post.mediaUrls.length < 2) {
            throw new Error('Carousel posts require at least 2 media items');
          }

          const childContainerIds: string[] = [];
          for (const url of post.mediaUrls) {
            const isVideo = /\.(mp4|mov|webm)($|\?)/i.test(url);
            const child = await this.createMediaContainer(accessToken, instagramUserId, {
              imageUrl: isVideo ? undefined : url,
              videoUrl: isVideo ? url : undefined,
              isCarouselItem: true,
            });

            if (!child.success || !child.containerId) {
              throw new Error(`Failed to create carousel item container: ${child.error}`);
            }
            childContainerIds.push(child.containerId);
          }

          const carousel = await this.createMediaContainer(accessToken, instagramUserId, {
            mediaType: 'CAROUSEL',
            children: childContainerIds,
            caption: post.caption || undefined,
          });

          if (!carousel.success || !carousel.containerId) {
            throw new Error(carousel.error || 'Failed to create carousel container');
          }
          containerId = carousel.containerId;
        }

        const publishRes = await this.waitForContainerAndPublish(accessToken, instagramUserId, containerId);
        if (!publishRes.success || !publishRes.mediaId) {
          throw new Error(publishRes.error || 'Failed to publish Carousel');
        }
        publishedMediaId = publishRes.mediaId;

      } else if (post.mediaType === 'STORY') {
        let containerId = existingContainerId;
        if (!containerId) {
          const mediaUrl = post.mediaUrls[0];
          if (!mediaUrl) throw new Error('No media URL provided for Story');

          const isVideo = /\.(mp4|mov|webm)($|\?)/i.test(mediaUrl);
          const container = await this.createMediaContainer(accessToken, instagramUserId, {
            mediaType: 'STORIES',
            imageUrl: isVideo ? undefined : mediaUrl,
            videoUrl: isVideo ? mediaUrl : undefined,
          });

          if (!container.success || !container.containerId) {
            throw new Error(container.error || 'Failed to create Story container');
          }
          containerId = container.containerId;
        }

        const publishRes = await this.waitForContainerAndPublish(accessToken, instagramUserId, containerId);
        if (!publishRes.success || !publishRes.mediaId) {
          throw new Error(publishRes.error || 'Failed to publish Story');
        }
        publishedMediaId = publishRes.mediaId;
      }

      if (!publishedMediaId) {
        throw new Error('Publishing failed: No Instagram media ID returned');
      }

      const permalink = await this.getMediaPermalink(accessToken, publishedMediaId);
      const fallbackUrl = `https://www.instagram.com/p/${publishedMediaId}`;

      await prisma.instagramScheduledPost.update({
        where: { id: scheduledPostId },
        data: {
          status: 'PUBLISHED',
          instagramMediaId: publishedMediaId,
          publishedUrl: permalink || fallbackUrl,
          errorMessage: null,
        },
      });

      if (post.companyId) {
        this.dispatchPostPublishedWebhook(post.companyId, {
          postId: scheduledPostId,
          accountId: post.instagramAccountId,
          instagramMediaId: publishedMediaId,
          publishedUrl: permalink || fallbackUrl,
          mediaType: post.mediaType,
          caption: post.caption,
        }).catch(() => {});
      }

      // Link attached Comment-to-DM automation directly to the live published media ID
      const targetAutoIds = new Set<string>();
      if (post.automationRuleId) {
        targetAutoIds.add(post.automationRuleId);
      }

      // Also find any automations whose trigger nodes reference this scheduled post
      try {
        const candidateAutomations = await prisma.automation.findMany({
          where: {
            folder: { instagramAccountId: post.instagramAccountId },
            nodes: {
              some: {
                type: { in: ['TRIGGER_COMMENT', 'TRIGGER_STORY'] },
              },
            },
          },
          include: { nodes: true },
        });

        for (const auto of candidateAutomations) {
          let hasMatchingNode = false;
          for (const node of auto.nodes) {
            if (node.type === 'TRIGGER_COMMENT' || node.type === 'TRIGGER_STORY') {
              const cfg = (node.config as any) || {};
              if (
                cfg.scheduledPostId === scheduledPostId ||
                cfg.selectedMediaId === `scheduled_${scheduledPostId}`
              ) {
                hasMatchingNode = true;
                await prisma.automationNode.update({
                  where: { id: node.id },
                  data: {
                    config: {
                      ...cfg,
                      selectedMediaId: publishedMediaId,
                      scheduledPostId: null,
                      isScheduled: false,
                    },
                  },
                }).catch(() => null);
              }
            }
          }
          if (hasMatchingNode) {
            targetAutoIds.add(auto.id);
          }
        }
      } catch (nodeErr: any) {
        console.warn(`[InstagramApi] Error resolving trigger nodes for scheduled post ${scheduledPostId}:`, nodeErr.message);
      }

      for (const autoId of targetAutoIds) {
        await prisma.automation.updateMany({
          where: {
            id: autoId,
            folder: { instagramAccountId: post.instagramAccountId },
          },
          data: {
            mediaId: publishedMediaId,
            isActive: true,
          },
        }).catch((err: any) => {
          console.warn(`[InstagramApi] Failed to link automation ${autoId} to media ${publishedMediaId}:`, err.message);
        });
      }

      console.log(`[InstagramApi] Successfully published scheduled post ${scheduledPostId} (IG Media: ${publishedMediaId})`);

      return {
        success: true,
        instagramMediaId: publishedMediaId,
        publishedUrl: permalink || fallbackUrl,
      };
    } catch (err: any) {
      if (err instanceof ContainerNotReadyError || err?.name === 'ContainerNotReadyError') {
        throw err;
      }
      const errorMsg = err.message || 'Unknown publishing error';
      console.error(`[InstagramApi] Failed to publish post ${scheduledPostId}:`, errorMsg);

      await prisma.instagramScheduledPost.update({
        where: { id: scheduledPostId },
        data: {
          status: 'FAILED',
          errorMessage: errorMsg,
        },
      });

      return { success: false, error: errorMsg };
    }
  }

  private async dispatchPostPublishedWebhook(companyId: string, data: Record<string, any>) {
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: {
        companyId,
        isActive: true,
        events: { hasSome: ['post.published', '*'] },
      },
    });
    if (endpoints.length === 0) return;

    const payloadString = JSON.stringify({
      event: 'post.published',
      companyId,
      timestamp: new Date().toISOString(),
      data,
    });

    await Promise.allSettled(
      endpoints.map(async (ep) => {
        const signature = crypto.createHmac('sha256', ep.secret).update(payloadString).digest('hex');
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);
        try {
          const res = await fetch(ep.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Instance-Signature-256': signature,
              'User-Agent': 'Instance-Webhook-Dispatcher/1.0',
            },
            body: payloadString,
            signal: controller.signal,
          });
          if (res.ok) {
            await prisma.webhookEndpoint.update({
              where: { id: ep.id },
              data: { lastTriggeredAt: new Date() },
            });
          }
        } finally {
          clearTimeout(timeoutId);
        }
      })
    );
  }
}

export const instagramApiService = new InstagramApiService();
