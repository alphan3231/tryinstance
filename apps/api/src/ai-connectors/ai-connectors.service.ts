import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  AiProviderKey,
  AiConnectorDto,
  AiTelemetrySummaryDto,
  AiCompletionRequest,
  AiCompletionResponse,
} from '@instance/types';
import {
  encryptApiKey,
  decryptApiKey,
  maskApiKey,
  getProviderAdapter,
  getProviderCatalog,
  AiGatewayService,
} from '@instance/ai-connectors';
import {
  SaveAiConnectorDto,
  TestAiConnectionDto,
  AiPlaygroundRequestDto,
} from './dto/ai-connectors.dto';

@Injectable()
export class AiConnectorsService {
  private readonly logger = new Logger(AiConnectorsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async listConnectors(companyId: string): Promise<AiConnectorDto[]> {
    const connectors = await this.prisma.companyAiConnector.findMany({
      where: { companyId },
      orderBy: { fallbackTier: 'asc' },
    });

    return connectors.map((c: any) => {
      const decrypted = decryptApiKey(c.encryptedApiKey);
      const isCustom = Boolean(c.baseUrl || c.providerKey.startsWith('custom'));
      return {
        id: c.id,
        companyId: c.companyId,
        providerKey: c.providerKey as AiProviderKey,
        name: c.name || null,
        baseUrl: c.baseUrl || null,
        isCustom,
        maskedApiKey: maskApiKey(decrypted),
        organizationId: c.organizationId,
        modelId: c.modelId,
        fallbackTier: c.fallbackTier,
        isActive: c.isActive,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      };
    });
  }

  async saveConnector(companyId: string, dto: SaveAiConnectorDto): Promise<AiConnectorDto> {
    const isCustom = Boolean(dto.baseUrl || dto.providerKey === 'custom' || dto.providerKey?.startsWith('custom'));

    // For custom connectors, generate a unique key if creating new, or use existing id/providerKey
    let targetProviderKey = dto.providerKey;
    if (isCustom) {
      if (dto.id) {
        const existingById = await this.prisma.companyAiConnector.findFirst({
          where: { id: dto.id, companyId },
        });
        if (existingById) {
          targetProviderKey = existingById.providerKey as AiProviderKey;
        }
      } else if (!targetProviderKey || targetProviderKey === 'custom') {
        const randomSuffix = Math.random().toString(36).substring(2, 9);
        targetProviderKey = `custom_${Date.now()}_${randomSuffix}` as AiProviderKey;
      }
    }

    let encryptedKey = '';

    if (dto.apiKey) {
      encryptedKey = encryptApiKey(dto.apiKey);
    } else {
      const existing = dto.id
        ? await this.prisma.companyAiConnector.findFirst({ where: { id: dto.id, companyId } })
        : await this.prisma.companyAiConnector.findUnique({
            where: {
              companyId_providerKey: {
                companyId,
                providerKey: targetProviderKey,
              },
            },
          });

      if (!existing) {
        throw new BadRequestException('API key is required for new connector');
      }
      encryptedKey = existing.encryptedApiKey;
    }

    const saved = await this.prisma.companyAiConnector.upsert({
      where: {
        companyId_providerKey: {
          companyId,
          providerKey: targetProviderKey,
        },
      },
      create: {
        companyId,
        providerKey: targetProviderKey,
        name: dto.name || null,
        baseUrl: dto.baseUrl || null,
        encryptedApiKey: encryptedKey,
        organizationId: dto.organizationId,
        modelId: dto.modelId,
        fallbackTier: dto.fallbackTier ?? 1,
        isActive: dto.isActive ?? true,
      },
      update: {
        name: dto.name !== undefined ? dto.name : undefined,
        baseUrl: dto.baseUrl !== undefined ? dto.baseUrl : undefined,
        encryptedApiKey: encryptedKey,
        organizationId: dto.organizationId,
        modelId: dto.modelId,
        fallbackTier: dto.fallbackTier ?? 1,
        isActive: dto.isActive ?? true,
      },
    });

    const decrypted = decryptApiKey(saved.encryptedApiKey);
    return {
      id: saved.id,
      companyId: saved.companyId,
      providerKey: saved.providerKey as AiProviderKey,
      name: saved.name || null,
      baseUrl: saved.baseUrl || null,
      isCustom: Boolean(saved.baseUrl || saved.providerKey.startsWith('custom')),
      maskedApiKey: maskApiKey(decrypted),
      organizationId: saved.organizationId,
      modelId: saved.modelId,
      fallbackTier: saved.fallbackTier,
      isActive: saved.isActive,
      createdAt: saved.createdAt.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  async deleteConnector(companyId: string, id: string): Promise<{ success: boolean }> {
    const existing = await this.prisma.companyAiConnector.findFirst({
      where: { id, companyId },
    });

    if (!existing) {
      throw new NotFoundException('Connector not found');
    }

    await this.prisma.companyAiConnector.delete({
      where: { id },
    });

    return { success: true };
  }

  async testConnection(companyId: string, dto: TestAiConnectionDto): Promise<{ success: boolean; latencyMs?: number; error?: string }> {
    let apiKey = dto.apiKey;
    let baseUrl = dto.baseUrl;

    if (!apiKey) {
      const existing = await this.prisma.companyAiConnector.findFirst({
        where: {
          companyId,
          providerKey: dto.providerKey,
        },
      });

      if (!existing) {
        throw new BadRequestException('No API key provided or found on saved connector');
      }

      apiKey = decryptApiKey(existing.encryptedApiKey);
      if (!apiKey) {
        throw new BadRequestException('Failed to decrypt saved API key');
      }
      if (!baseUrl && existing.baseUrl) {
        baseUrl = existing.baseUrl;
      }
    }

    const adapter = getProviderAdapter(dto.providerKey, baseUrl);
    return adapter.testConnection({
      apiKey,
      modelId: dto.modelId,
      organizationId: dto.organizationId,
    });
  }

  async fetchModels(companyId: string, providerKey: AiProviderKey) {
    const defaultModels = getProviderCatalog(providerKey);

    // Check if company has saved connector with API key to query native /models API
    const connector = await this.prisma.companyAiConnector.findFirst({
      where: {
        companyId,
        providerKey,
      },
    });

    if (!connector) {
      return { models: defaultModels, source: 'pre-cached' };
    }

    const apiKey = decryptApiKey(connector.encryptedApiKey);
    if (!apiKey) {
      return { models: defaultModels, source: 'pre-cached' };
    }

    // Try fetching from provider's native endpoint
    try {
      const endpointMap: Partial<Record<string, string>> = {
        groq: 'https://api.groq.com/openai/v1/models',
        openai: 'https://api.openai.com/v1/models',
        xai: 'https://api.x.ai/v1/models',
        deepseek: 'https://api.deepseek.com/models',
        openrouter: 'https://openrouter.ai/api/v1/models',
        mistral: 'https://api.mistral.ai/v1/models',
        perplexity: 'https://api.perplexity.ai/models',
      };

      let url = endpointMap[providerKey];
      if (!url && connector.baseUrl) {
        const cleanBase = connector.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
        url = `${cleanBase}/models`;
      }

      if (url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);

        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (res.ok) {
          const json = await res.json();
          const liveList = (json.data || json.models || [])
            .map((item: any) => ({
              id: item.id || item.name,
              name: item.id || item.name,
              description: item.description,
            }))
            .filter((m: any) => m.id && !m.id.includes('whisper') && !m.id.includes('embedding') && !m.id.includes('dall-e'));

          if (liveList.length > 0) {
            return { models: liveList, source: 'live' };
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Could not fetch live models for ${providerKey}, falling back to pre-cached list: ${err.message}`);
    }

    return { models: defaultModels, source: 'pre-cached' };
  }

  async runPlayground(companyId: string, dto: AiPlaygroundRequestDto) {
    let apiKey = dto.apiKey;
    let baseUrl = dto.baseUrl;

    if (!apiKey) {
      const existing = await this.prisma.companyAiConnector.findFirst({
        where: {
          companyId,
          providerKey: dto.providerKey,
        },
      });

      if (!existing) {
        throw new BadRequestException('No API key provided or saved');
      }

      apiKey = decryptApiKey(existing.encryptedApiKey);
      if (!apiKey) {
        throw new BadRequestException('Failed to decrypt saved API key');
      }
      if (!baseUrl && existing.baseUrl) {
        baseUrl = existing.baseUrl;
      }
    }

    const adapter = getProviderAdapter(dto.providerKey, baseUrl);
    const messages = [];

    if (dto.systemPrompt) {
      messages.push({ role: 'system' as const, content: dto.systemPrompt });
    }
    messages.push({ role: 'user' as const, content: dto.prompt });

    try {
      const result = await adapter.executeCompletion({
        apiKey,
        modelId: dto.modelId,
        messages,
        temperature: dto.temperature ?? 0.7,
        maxTokens: dto.maxTokens ?? 150,
      });

      return {
        success: true,
        output: result.text,
        latencyMs: result.latencyMs,
        tokensUsed: result.tokensUsed || 35,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Playground execution failed',
      };
    }
  }

  async getTelemetry(companyId: string): Promise<AiTelemetrySummaryDto> {
    const [totals, groups, failoverLogs] = await Promise.all([
      this.prisma.aiExecutionLog.aggregate({
        where: { companyId },
        _sum: { inputTokens: true, outputTokens: true, estimatedCost: true, latencyMs: true },
        _count: { _all: true },
      }),
      this.prisma.aiExecutionLog.groupBy({
        by: ['providerKey', 'status'],
        where: { companyId },
        _sum: { estimatedCost: true, latencyMs: true },
        _count: { _all: true },
        orderBy: { providerKey: 'asc' },
      }),
      this.prisma.aiExecutionLog.findMany({
        where: { companyId, OR: [{ wasFallback: true }, { status: 'FAILED' }] },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    const providerMap = new Map<
      string,
      { count: number; errors: number; totalLatency: number; totalCost: number }
    >();

    for (const group of groups) {
      const current = providerMap.get(group.providerKey) || { count: 0, errors: 0, totalLatency: 0, totalCost: 0 };
      current.count += group._count._all;
      current.totalLatency += group._sum.latencyMs || 0;
      current.totalCost += group._sum.estimatedCost || 0;
      if (group.status !== 'SUCCESS') {
        current.errors += group._count._all;
      }
      providerMap.set(group.providerKey, current);
    }

    const providerStats = Array.from(providerMap.entries()).map(([pKey, stats]) => ({
      providerKey: pKey as AiProviderKey,
      totalRequests: stats.count,
      errorRate: stats.count > 0 ? Number(((stats.errors / stats.count) * 100).toFixed(1)) : 0,
      averageLatencyMs: stats.count > 0 ? Math.round(stats.totalLatency / stats.count) : 0,
      estimatedCost: Number(stats.totalCost.toFixed(4)),
    }));

    const totalRequests = totals._count._all;

    return {
      totalInboundTokens: totals._sum.inputTokens || 0,
      totalOutboundTokens: totals._sum.outputTokens || 0,
      totalEstimatedCost: Number((totals._sum.estimatedCost || 0).toFixed(4)),
      totalRequests,
      averageLatencyMs: totalRequests > 0 ? Math.round((totals._sum.latencyMs || 0) / totalRequests) : 0,
      providerStats,
      recentFailovers: failoverLogs.map((log: any) => ({
        id: log.id,
        conversationId: log.conversationId || undefined,
        fromProvider: log.fallbackFromProvider || log.providerKey || 'unknown',
        toProvider: log.status === 'FAILED' ? 'OUTAGE_FALLBACK' : log.providerKey,
        toModel: log.modelId,
        timestamp: log.createdAt.toISOString(),
      })),
    };
  }


  async getFallbackStrategy(companyId: string) {
    const defaultStrategy = {
      circuitBreakerTimeout: 8,
      bridgeMessage: "Thanks for your patience! One of our senior specialists is reviewing your message right now and will jump in shortly.",
      targetStage: undefined,
      targetTag: undefined,
    };

    const prompt = await this.prisma.salesPrompt.findUnique({
      where: { companyId },
      select: { salesPrompt: true },
    });

    if (!prompt?.salesPrompt) return defaultStrategy;

    try {
      const parsed = JSON.parse(prompt.salesPrompt);
      if (parsed?.fallbackStrategy) {
        return {
          circuitBreakerTimeout: parsed.fallbackStrategy.circuitBreakerTimeout || 8,
          bridgeMessage: parsed.fallbackStrategy.bridgeMessage || defaultStrategy.bridgeMessage,
          targetStage: parsed.fallbackStrategy.targetStage,
          targetTag: parsed.fallbackStrategy.targetTag,
        };
      }
    } catch {
      // plain text
    }

    return defaultStrategy;
  }

  async saveFallbackStrategy(companyId: string, dto: any) {
    let currentPayload: Record<string, any> = {};
    const existing = await this.prisma.salesPrompt.findUnique({
      where: { companyId },
      select: { salesPrompt: true },
    });

    if (existing?.salesPrompt) {
      try {
        currentPayload = JSON.parse(existing.salesPrompt);
        if (typeof currentPayload !== 'object' || !currentPayload) {
          currentPayload = { salesPrompt: existing.salesPrompt };
        }
      } catch {
        currentPayload = { salesPrompt: existing.salesPrompt };
      }
    }

    currentPayload.fallbackStrategy = {
      circuitBreakerTimeout: dto.circuitBreakerTimeout || 8,
      bridgeMessage: dto.bridgeMessage || "Thanks for your patience! One of our specialists will jump in shortly.",
      targetStage: dto.targetStage || undefined,
      targetTag: dto.targetTag || undefined,
    };

    await this.prisma.salesPrompt.upsert({
      where: { companyId },
      create: {
        companyId,
        salesPrompt: JSON.stringify(currentPayload),
      },
      update: {
        salesPrompt: JSON.stringify(currentPayload),
      },
    });

    return { success: true, fallbackStrategy: currentPayload.fallbackStrategy };
  }

  async dispatchCompletion(
    companyId: string,
    request: AiCompletionRequest,
    conversationId?: string,
    optionsOrHandoff?:
      | {
          overrideRouting?: boolean;
          overrideProviderKey?: AiProviderKey;
          overrideModelId?: string;
          fallbackProviderKey?: AiProviderKey;
          fallbackModelId?: string;
        }
      | ((lastError: any) => Promise<void> | void),
    onFullChainFailureCallback?: (lastError: any) => Promise<void> | void
  ): Promise<AiCompletionResponse> {
    const isOptionsObj = optionsOrHandoff && typeof optionsOrHandoff === 'object';
    const options = isOptionsObj ? optionsOrHandoff : undefined;
    const onFullChainFailure = typeof optionsOrHandoff === 'function' ? optionsOrHandoff : onFullChainFailureCallback;

    const mergedRequest: AiCompletionRequest = {
      ...request,
      ...(options?.overrideProviderKey ? { overrideProviderKey: options.overrideProviderKey } : {}),
      ...(options?.overrideModelId ? { overrideModelId: options.overrideModelId } : {}),
    };

    const connectors = await this.prisma.companyAiConnector.findMany({
      where: { companyId, isActive: true },
      orderBy: { fallbackTier: 'asc' },
    });

    const typedConnectors = connectors.map((c: any) => ({
      providerKey: c.providerKey as AiProviderKey,
      name: c.name,
      baseUrl: c.baseUrl,
      encryptedApiKey: c.encryptedApiKey,
      modelId: c.modelId,
      organizationId: c.organizationId,
      fallbackTier: c.fallbackTier,
      isActive: c.isActive,
    }));

    const strategy = await this.getFallbackStrategy(companyId).catch(() => null);
    const timeoutMs = (strategy?.circuitBreakerTimeout || 8) * 1000;

    let response: AiCompletionResponse;
    try {
      response = await AiGatewayService.dispatchWithFallback({
        connectors: typedConnectors,
        request: mergedRequest,
        systemFallbackKey: process.env.GROQ_API_KEY,
        timeoutMs,
        onFullChainFailure,
      });
    } catch (chainErr: any) {
      this.logger.error(`[AiConnectors] AI dispatch failure for conv ${conversationId || 'none'}: ${chainErr?.message || chainErr}`, chainErr?.stack);
      try {
        await this.prisma.aiExecutionLog.create({
          data: {
            companyId,
            conversationId,
            providerKey: options?.overrideProviderKey || 'all-tiers',
            modelId: options?.overrideModelId || 'cascade-outage',
            latencyMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            estimatedCost: 0,
            wasFallback: true,
            fallbackFromProvider: options?.overrideProviderKey || 'primary-tier',
            status: 'FAILED',
          },
        });
      } catch (logErr) {
        this.logger.error('Failed to log AI execution failure:', logErr);
      }

      if (conversationId) {
        try {
          const conv = await this.prisma.conversation.findUnique({
            where: { id: conversationId },
            include: { instagramAccount: true },
          });

          if (conv) {
            const cooldownSeconds = 15 * 60;
            let canDispatchBridge = true;
            if (this.redisService) {
              canDispatchBridge = await this.redisService.acquireCooldown(
                `ai:outage_bridge:${conversationId}`,
                cooldownSeconds,
              );
            } else {
              const recentAlert = await this.prisma.message.findFirst({
                where: {
                  conversationId,
                  messageType: 'INTERNAL_NOTE',
                  content: { contains: 'AI Outage Alert' },
                  sentAt: { gte: new Date(Date.now() - cooldownSeconds * 1000) },
                },
                select: { id: true },
              });
              canDispatchBridge = !recentAlert;
            }

            if (canDispatchBridge) {
              await this.prisma.conversation.update({
                where: { id: conversationId },
                data: { lastMessageAt: new Date() },
              });

              const bridgeMsg = strategy?.bridgeMessage || 'Thanks for your patience! One of our senior specialists is jumping in shortly.';
              await this.prisma.backgroundJob.create({
                data: {
                  jobType: 'SEND_DM',
                  instagramAccountId: conv.instagramAccountId,
                  payload: {
                    instagramAccountId: conv.instagramAccountId,
                    recipientId: conv.participantId,
                    message: bridgeMsg,
                    messageType: 'TEXT',
                    delaySeconds: 1,
                  },
                  status: 'PENDING',
                  priority: 1,
                  runAfter: new Date(),
                },
              });

              if (strategy?.targetStage || strategy?.targetTag) {
                const profile = await this.prisma.instagramUserProfile.findUnique({
                  where: {
                    instagramAccountId_instagramUserId: {
                      instagramAccountId: conv.instagramAccountId,
                      instagramUserId: conv.participantId,
                    },
                  },
                });
                if (profile) {
                  const existingTags = Array.isArray(profile.tags) ? (profile.tags as string[]) : [];
                  const updatedTags = strategy.targetTag ? Array.from(new Set([...existingTags, strategy.targetTag])) : existingTags;
                  await this.prisma.instagramUserProfile.update({
                    where: { id: profile.id },
                    data: {
                      ...(strategy.targetStage ? { status: strategy.targetStage } : {}),
                      tags: updatedTags,
                    },
                  });
                }
              }

              await this.prisma.message.create({
                data: {
                  conversationId,
                  direction: 'OUTBOUND',
                  content: '[AI Outage Alert]: All AI providers timed out or encountered rate limits. Dispatched customer bridge message and transferred custody to human.',
                  messageType: 'INTERNAL_NOTE',
                  sentAt: new Date(),
                  engagementData: {
                    authorName: 'AI Outage Guardrail',
                    authorType: 'AI_AGENT',
                    isWhisper: true,
                  },
                },
              });
            }
          }
        } catch (handoffErr: any) {
          this.logger.error('Failed to execute automatic emergency human handoff:', handoffErr);
        }
      }

      throw chainErr;
    }

    try {
      // If primary tier failed and cascaded to a fallback, record the failed tier
      if (response.wasFallback && response.fallbackFrom) {
        try {
          await this.prisma.aiExecutionLog.create({
            data: {
              companyId,
              conversationId,
              providerKey: response.fallbackFrom,
              modelId: 'primary-tier-model',
              latencyMs: timeoutMs,
              inputTokens: 0,
              outputTokens: 0,
              estimatedCost: 0,
              wasFallback: false,
              status: 'FAILED',
            },
          });
        } catch (fErr) {
          this.logger.warn('Failed to record fallback primary failure log:', fErr);
        }
      }

      const inTokens = response.inputTokens ?? Math.round(request.messages.reduce((sum, m) => sum + (m.content?.length || 0), 0) / 4);
      const outTokens = response.outputTokens ?? Math.round((response.text?.length || 0) / 4);

      const providerRates: Record<string, { inRate: number; outRate: number }> = {
        groq: { inRate: 0.00000059, outRate: 0.00000079 },
        openai: { inRate: 0.0000025, outRate: 0.00001 },
        anthropic: { inRate: 0.000003, outRate: 0.000015 },
        openrouter: { inRate: 0.000001, outRate: 0.000003 },
      };
      const rates = providerRates[response.providerKey] || { inRate: 0.000001, outRate: 0.000003 };
      const cost = Number(((inTokens * rates.inRate) + (outTokens * rates.outRate)).toFixed(6));

      await this.prisma.aiExecutionLog.create({
        data: {
          companyId,
          conversationId,
          providerKey: response.providerKey,
          modelId: response.modelId,
          latencyMs: response.latencyMs,
          inputTokens: inTokens,
          outputTokens: outTokens,
          estimatedCost: cost,
          wasFallback: response.wasFallback,
          fallbackFromProvider: response.fallbackFrom,
          status: 'SUCCESS',
        },
      });
    } catch (logErr) {
      this.logger.error('Failed to write AiExecutionLog:', logErr);
    }

    return response;
  }
}
