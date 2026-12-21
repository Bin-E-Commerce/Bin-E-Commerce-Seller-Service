// Điều phối chat Seller Copilot từ xác thực tenant tới phân loại, truy xuất, tạo câu trả lời và lưu citation.
// Use case không truy vấn database trực tiếp; scope tenant và persistence luôn đi qua các service/port tương ứng.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
    SELLER_COPILOT_REPOSITORY,
    type SellerCopilotRepositoryPort,
} from '@/modules/seller-copilot/application/conversation/ports/seller-copilot-repository.port';
import { buildSellerCopilotQuestionHistory } from '@/modules/seller-copilot/application/conversation/history/build-seller-copilot-question-history.util';
import { orderCodes } from '@/modules/seller-copilot/application/answer/modes/shop-data/follow-ups/resolve-order-reference.util';
import { SellerQuestionUnderstandingService } from '@/modules/seller-copilot/application/question-understanding/shared/planner/seller-question-understanding.service';
import type {
    SellerCopilotEvent,
    SellerCopilotRequest,
} from '@/modules/seller-copilot/application/conversation/types/seller-copilot.types';
import { SellerInventoryAgentService } from '@/modules/seller-copilot/application/modes/agent/services/seller-inventory-agent.service';
import { SellerProductAgentService } from '@/modules/seller-copilot/application/modes/agent/services/seller-product-agent.service';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';
import {
    isStandaloneInventoryChange,
    resolveTrailingInventoryPreview,
} from '@/modules/seller-copilot/application/modes/agent/utils/parse-seller-inventory-command.util';
import { resolveShopDataPresentation } from '@/modules/seller-copilot/application/answer/modes/shop-data/presentation/resolve-shop-data-presentation.util';
import { resolveShopDataCapabilityLimit } from '@/modules/seller-copilot/application/answer/modes/shop-data/context/resolve-shop-data-capability-limit.util';
import type { SellerQuestionPlan } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import { resolveProductDetailFollowUp } from '@/modules/seller-copilot/application/answer/modes/shop-data/follow-ups/resolve-product-detail-follow-up.util';
import { resolveAgentSkuPriceFollowUp } from '@/modules/seller-copilot/application/answer/modes/agent/follow-ups/resolve-agent-sku-price-follow-up.util';
import { resolveAgentInventoryFollowUp } from '@/modules/seller-copilot/application/answer/modes/agent/follow-ups/resolve-agent-inventory-follow-up.util';
import { resolveAgentClearanceFollowUp } from '@/modules/seller-copilot/application/answer/modes/agent/follow-ups/resolve-agent-clearance-follow-up.util';
import {
    resolveChatModeHandoff,
    resolveKnowledgeModeHandoff,
} from '@/modules/seller-copilot/application/answer/modes/chat/resolve-chat-mode-handoff.util';
import {
    buildSellerCopilotInitialReply,
    logSellerCopilotPlanSummary,
} from '@/modules/seller-copilot/application/answer/shared/utils/seller-copilot-plan.util';
import { routeSellerCopilotTasks } from '@/modules/seller-copilot/application/answer/shared/utils/route-seller-copilot-tasks.util';
import {
    SELLER_QUESTION_CAPABILITY_REGISTRY,
    type SellerQuestionCapabilityRegistryProvider,
} from '@/modules/seller-copilot/application/question-understanding/shared/registry/seller-question-capability-registry.types';
import type { PreparedSellerCopilotChat } from '@/modules/seller-copilot/application/conversation/streaming/types/prepared-seller-copilot-chat.types';
import { LoadSellerCopilotContextService } from '@/modules/seller-copilot/application/conversation/streaming/services/load-seller-copilot-context.service';
import { GenerateGroundedSellerAnswerService } from '@/modules/seller-copilot/application/conversation/streaming/services/generate-grounded-seller-answer.service';
import { PrepareSellerCopilotChatUseCase } from '@/modules/seller-copilot/application/conversation/streaming/prepare-seller-copilot-chat.use-case';
import type { GeneratedSellerCopilotAnswer } from '@/modules/seller-copilot/application/conversation/streaming/types/generated-seller-copilot-answer.types';

const COPILOT_TEMPORARILY_UNAVAILABLE_MESSAGE =
    'BinGPT đang được nâng cấp để hỗ trợ bạn tốt hơn. Bạn quay lại sau giúp mình nhé 🙂';
const COPILOT_ACTION_NOT_SUPPORTED_MESSAGE =
    'Mình có thể tra cứu chính sách và hướng dẫn đã xuất bản, nhưng hiện chưa thể thay đổi dữ liệu hoặc thực hiện thao tác thay bạn.';
const QUESTION_HISTORY_FETCH_LIMIT = 16;

// Điều phối một lượt chat: xác thực tenant, nạp lịch sử an toàn, phân loại, truy xuất evidence và phát SSE có citation.
// Use case không truy vấn persistence trực tiếp; mọi message, knowledge và answer đều đi qua service/port ứng dụng.
@Injectable()
// Orchestrator giữ thứ tự tenant → planner → retrieval → answer → persistence cho một lượt chat.
export class StreamSellerCopilotUseCase {
    private readonly logger = new Logger(StreamSellerCopilotUseCase.name);

    // Các dependency là application services/ports để use case không phụ thuộc HTTP client hoặc ORM.
    constructor(
        private readonly prepareChat: PrepareSellerCopilotChatUseCase,
        private readonly understanding: SellerQuestionUnderstandingService,
        private readonly inventoryAgent: SellerInventoryAgentService,
        private readonly productAgent: SellerProductAgentService,
        private readonly contextLoader: LoadSellerCopilotContextService,
        private readonly answerGenerator: GenerateGroundedSellerAnswerService,
        @Inject(SELLER_QUESTION_CAPABILITY_REGISTRY)
        private readonly registryProvider: SellerQuestionCapabilityRegistryProvider,
        @Inject(SELLER_COPILOT_REPOSITORY)
        private readonly repository: SellerCopilotRepositoryPort,
    ) {}

    // Xác thực tenant và kiểm tra conversation trước khi mở SSE để lỗi quyền/ID sai vẫn giữ HTTP status chuẩn.
    // Trả về đúng scope đã xác minh để execute không truy vấn shop lần hai và không tin shopId từ request.
    async prepare(
        ownerUserId: string | undefined,
        request: SellerCopilotRequest,
        userContext: { email?: string; permissions?: string[] } = {},
    ): Promise<PreparedSellerCopilotChat> {
        // Giữ nguyên API prepare mà controller/tests đang gọi; xử lý xác thực và tạo scope đã tách sang use case riêng.
        return this.prepareChat.execute(ownerUserId, request, userContext);
    }

    // Xác minh tenant trước, sau đó xử lý mode Chat/Shop trực tiếp hoặc chỉ gọi planner cho Knowledge/Agent.
    // History chỉ giúp hiểu câu tiếp nối; nguồn bằng chứng luôn lấy từ mode hiện tại, không lấy từ message cũ.
    // Mọi thay đổi dữ liệu chỉ có thể tạo proposal trong Agent và phải qua xác nhận riêng trước khi ghi.
    async *execute(
        preparedChat: PreparedSellerCopilotChat,
        request: SellerCopilotRequest,
        requestId: string = randomUUID(),
        signal?: AbortSignal,
    ): AsyncGenerator<SellerCopilotEvent> {
        // Lấy thời gian bắt đầu để tính độ trễ
        const startedAt = Date.now();

        // === BƯỚC 1: Nạp ngữ cảnh đã thuộc tenant được xác minh ===

        // Lấy tối đa 16 tin nhắn mới nhất; repository trả lại theo thứ tự hội thoại để planner đọc đúng mạch.
        // Việc loại thông báo tạm thời và giữ câu assistant hữu ích được thực hiện ở bước dựng history bên dưới.
        const recentMessages = await this.repository.findMessagesByConversation(
            preparedChat.conversationId,
            QUESTION_HISTORY_FETCH_LIMIT,
        );

        const interactionMode = request.interactionMode ?? 'chat';
        const clearanceFollowUp =
            interactionMode === 'agent'
                ? resolveAgentClearanceFollowUp({
                      recentMessages,
                      modeSessionId: preparedChat.modeSessionId,
                      question: request.message,
                  })
                : { message: request.message, contextMessages: [] };
        const history = buildSellerCopilotQuestionHistory(
            recentMessages,
            preparedChat.modeSessionId,
            interactionMode,
        );

        // Ghi mode trên user message để lịch sử vẫn giải thích được câu trả lời đến từ nguồn nào sau khi reload.
        await this.repository.saveMessage({
            conversationId: preparedChat.conversationId,
            role: 'user',
            content: request.message.trim(),
            metadata: {
                interactionMode,
                modeSessionId: preparedChat.modeSessionId,
            },
        });

        // Gửi conversationId ngay sau khi lưu câu hỏi để client nhận event trước khi chờ planner.
        // Nếu request bị hủy, câu user vẫn đã được lưu trong đúng hội thoại.
        yield {
            type: 'started',
            conversationId: preparedChat.conversationId,
            requestId,
            modeSessionId: preparedChat.modeSessionId,
        };

        yield {
            type: 'status',
            // Phase và copy phải cùng đi theo mode đã chuẩn hóa; UI dùng phase để phản ánh đúng bước backend đang chờ.
            phase:
                interactionMode === 'chat'
                    ? 'answer'
                    : interactionMode === 'shop_data'
                      ? 'live_data'
                      : 'understanding',
            message:
                interactionMode === 'chat'
                    ? 'Đang trò chuyện với BinGPT…'
                    : interactionMode === 'shop_data'
                      ? 'Đang chuẩn bị dữ liệu shop…'
                      : 'Đang hiểu câu hỏi và ngữ cảnh hội thoại…',
        };

        // Câu tiếp nối xả hàng đã xác minh theo phiên nên ghép lại lệnh gốc để planner thấy đầy đủ ý định.
        // Input ghép chỉ phục vụ định tuyến; lịch sử vẫn lưu nguyên câu người bán và quyền ghi vẫn qua xác nhận.
        // Với dữ kiện nằm ngoài nguồn hiện có, trả giới hạn cụ thể thay vì dựa vào mode handoff hoặc truy vấn một KPI gần nghĩa.
        const unavailableDataReply =
            interactionMode === 'shop_data'
                ? resolveShopDataCapabilityLimit(request.message)
                : undefined;
        const generatedPlan: SellerQuestionPlan = unavailableDataReply
            ? {
                  status: 'OUT_OF_SCOPE',
                  contextRelation: 'NEW_TOPIC',
                  tasks: [],
                  clarificationQuestion: null,
                  failureReason: null,
              }
            : await this.understanding.understand({
                  question: clearanceFollowUp.contextMessages.length
                      ? [
                            ...clearanceFollowUp.contextMessages,
                            clearanceFollowUp.message,
                        ].join('\n')
                      : request.message.trim(),
                  history,
                  interactionMode,
                  signal,
              });
        // Đại từ chỉ sản phẩm được nối với insight backend gần nhất trong cùng phiên; route vẫn qua registry trước khi gọi Product Service.
        const followUpPlan =
            interactionMode === 'shop_data' || interactionMode === 'agent'
                ? resolveProductDetailFollowUp({
                      plan: generatedPlan,
                      recentMessages,
                      modeSessionId: preparedChat.modeSessionId,
                      question: request.message,
                      interactionMode,
                  })
                : generatedPlan;
        const plan =
            interactionMode === 'agent'
                ? resolveAgentSkuPriceFollowUp({
                      plan: followUpPlan,
                      recentMessages,
                      modeSessionId: preparedChat.modeSessionId,
                      question: request.message,
                  })
                : followUpPlan;
        // Câu tự nhiên chỉ được phân loại theo task ghi đã tách; task đọc cùng lượt không được đổi loại thao tác.
        const plannedChangeTask = plan.tasks.find(
            (task) => task.requestType === 'CHANGE_REQUEST',
        );
        const explicitAgentCommand = isExplicitAgentActionCommand(
            request.message,
        );
        const explicitAgentAction =
            interactionMode === 'agent'
                ? clearanceFollowUp.contextMessages.length > 0
                    ? 'slow_moving_price'
                    : detectAgentAction(
                          explicitAgentCommand
                              ? request.message
                              : (plannedChangeTask?.resolvedQuestion ?? ''),
                      )
                : null;
        // Từ ngữ “bán chậm/tồn lâu” có thể là câu hỏi đọc; chỉ command hoặc follow-up đã ràng buộc mới ép luồng xả hàng.
        const explicitClearanceAction =
            interactionMode === 'agent' &&
            (isExplicitClearanceCommand(request.message) ||
                clearanceFollowUp.contextMessages.length > 0);
        // Chỉ nối “sản phẩm này/đó” khi planner xác nhận đúng một lệnh tồn kho và insight gần nhất có ID/SKU duy nhất.
        const inventoryFollowUp =
            interactionMode === 'agent'
                ? resolveAgentInventoryFollowUp({
                      plan,
                      recentMessages,
                      modeSessionId: preparedChat.modeSessionId,
                      question: request.message,
                  })
                : { kind: 'not_applicable' as const };

        // Provider có thể trả kết quả đúng lúc browser vừa bấm Dừng; không ghi thêm câu trả lời cho lượt đã hủy.
        signal?.throwIfAborted();

        if (interactionMode === 'knowledge' || interactionMode === 'agent') {
            logSellerCopilotPlanSummary(this.logger, plan, requestId);
        }

        // Các tác vụ thay đổi phải qua agent mode riêng; mode đọc và trò chuyện không được biến lời nói thành lệnh.
        let chatModeHandoff: string | null = null;
        if (interactionMode === 'chat' && plan.status === 'READY') {
            // Chỉ nạp registry khi có yêu cầu đọc để xác định mode nguồn; hỏi capability dùng câu trả lời tĩnh, không cần nguồn.
            const hasReadQuery = plan.tasks.some(
                (task) => task.requestType === 'READ_QUERY',
            );
            const registry = hasReadQuery
                ? await this.registryProvider.getActiveRegistry()
                : { domains: [] };
            const domainKinds = new Map(
                registry.domains.map((domain) => [domain.code, domain.kind]),
            );
            chatModeHandoff = resolveChatModeHandoff(
                plan.tasks,
                domainKinds,
                request.message,
                history,
            );
        }

        // Handoff được quyết định trước pipeline đọc/ghi; nếu không cần đổi mode, Chat tiếp tục xử lý hội thoại phổ thông.
        let assistantReply =
            unavailableDataReply ??
            chatModeHandoff ??
            buildSellerCopilotInitialReply(plan, interactionMode);
        let citations: GeneratedSellerCopilotAnswer['citations'] = [];
        let dataSources: GeneratedSellerCopilotAnswer['dataSources'] = [];
        let insights: GeneratedSellerCopilotAnswer['insights'] = [];
        let answerStatus: GeneratedSellerCopilotAnswer['answerStatus'];
        let answerStatusReason: GeneratedSellerCopilotAnswer['answerStatusReason'];
        if (unavailableDataReply) {
            answerStatus = 'unsupported';
            answerStatusReason = 'insufficient_evidence';
        } else if (
            plan.status === 'PLANNER_UNAVAILABLE' ||
            plan.status === 'PLANNER_INVALID_RESPONSE'
        ) {
            // Lỗi planner là lỗi dịch vụ, không được hiển thị như kết quả shop rỗng hay câu trả lời thiếu dữ liệu.
            answerStatus = 'provider_error';
            answerStatusReason = 'provider_error';
        }
        let assistantResponseStreamed = false;
        let hasClearanceSkippedInsight = false;
        let actionProposalMetadata:
            | NonNullable<
                  Parameters<
                      SellerCopilotRepositoryPort['saveMessage']
                  >[0]['metadata']
              >['actionProposal']
            | undefined;
        let actionProposalsMetadata: NonNullable<
            Parameters<
                SellerCopilotRepositoryPort['saveMessage']
            >[0]['metadata']
        >['actionProposals'];
        const actionProposalEvents: SellerCopilotEvent[] = [];
        const createdActionProposalIds: string[] = [];
        // Mode chỉ đọc hướng dẫn chuyển Agent trước khi gọi pipeline có thể tạo đề xuất.
        if (
            interactionMode === 'shop_data' &&
            plan.tasks.some((task) => task.requestType === 'CHANGE_REQUEST')
        ) {
            assistantReply =
                'Bạn chuyển sang AI Agent để xem trước thay đổi và xác nhận nếu muốn áp dụng.';
        } else if (plan.status === 'READY' && !chatModeHandoff) {
            // Chỉ plan READY đã xác thực CHANGE_REQUEST mới mở nhánh preview; @command chỉ chọn loại preview, không cấp quyền ghi.
            // @xả-hàng là lựa chọn tác vụ tường minh; vẫn chỉ tạo preview và service sẽ từ chối nếu thiếu tiêu chí.
            const hasMutationRequest =
                explicitClearanceAction ||
                plan.tasks.some(
                    (task) => task.requestType === 'CHANGE_REQUEST',
                );
            const rawAnswerTasks = plan.tasks.filter(
                (task) =>
                    task.requestType === 'READ_QUERY' ||
                    task.requestType === 'CAPABILITY_QUERY' ||
                    task.requestType === 'SMALL_TALK',
            );
            const shopDataPresentation =
                interactionMode === 'shop_data' || interactionMode === 'agent'
                    ? resolveShopDataPresentation({
                          tasks: rawAnswerTasks,
                      })
                    : null;
            const answerTasks = shopDataPresentation?.tasks ?? rawAnswerTasks;

            // Mọi write phải đến từ agent mode và domain allowlist; chat thường không được biến lời nói thành lệnh.
            if (hasMutationRequest) {
                let readAnswerReply: string | null = null;
                let readAnswerStreamed = false;
                let readBlocked = false;

                // Nếu người bán hỏi dữ liệu trước khi yêu cầu đổi, hoàn tất câu trả lời live trước khi chuẩn bị preview.
                // Truy vấn inventory/sales của xả hàng được service chuyên biệt thực hiện cùng một bộ lọc nhất quán;
                // bỏ câu trả lời đọc chung để planner không trả danh sách gần đúng thay cho preview đã kiểm tra.
                const agentReadTasks = explicitClearanceAction
                    ? answerTasks.filter(
                          (task) =>
                              task.requestType === 'READ_QUERY' &&
                              task.domain !== 'seller-products-inventory' &&
                              task.domain !== 'seller-orders',
                      )
                    : answerTasks.filter(
                          (task) => task.requestType === 'READ_QUERY',
                      );
                if (interactionMode === 'agent' && agentReadTasks.length) {
                    const readResult = yield* this.answerReadTasks({
                        preparedChat,
                        request,
                        interactionMode,
                        plan,
                        answerTasks: agentReadTasks,
                        history,
                        shopDataPresentation,
                        initialReply: assistantReply,
                        requestId,
                        signal,
                    });
                    assistantReply = readResult.assistantReply;
                    readAnswerReply = readResult.assistantReply;
                    readAnswerStreamed = readResult.assistantResponseStreamed;
                    // Không dựng preview dựa trên SKU đã hỏi đọc nếu phần đọc đó thiếu dữ liệu hoặc chưa xác định đúng SKU.
                    readBlocked =
                        readResult.blocked ||
                        (agentReadTasks.some(
                            (task) => task.shopDataIntent === 'product_detail',
                        ) &&
                            (readResult.answerStatus === 'source_unavailable' ||
                                readResult.answerStatus === 'unsupported' ||
                                readResult.dataSources.length === 0));
                    citations = readResult.citations;
                    dataSources = readResult.dataSources;
                    insights = readResult.insights;
                    answerStatus = readResult.answerStatus;
                    answerStatusReason = readResult.answerStatusReason;
                    assistantResponseStreamed =
                        readResult.assistantResponseStreamed;
                }

                if (readBlocked) {
                    // Câu hỏi sai nguồn hoặc chưa route an toàn thì không được phép tạo proposal đi kèm.
                } else {
                    const registry =
                        await this.registryProvider.getActiveRegistry();
                    const inventoryDomain = registry.domains.find(
                        (domain) => domain.code === 'seller-products-inventory',
                    );
                    const inventoryChanges = plan.tasks.filter(
                        (task) =>
                            task.requestType === 'CHANGE_REQUEST' &&
                            task.domain === 'seller-products-inventory',
                    );
                    // Nếu plan chứa thêm một lệnh ghi domain khác, từ chối toàn bộ thay vì thực thi một phần rồi bỏ phần còn lại.
                    const hasUnsupportedChange = plan.tasks.some(
                        (task) =>
                            task.requestType === 'CHANGE_REQUEST' &&
                            task.domain !== 'seller-products-inventory',
                    );

                    if (
                        interactionMode !== 'agent' ||
                        inventoryDomain?.kind !== 'live-data' ||
                        hasUnsupportedChange ||
                        (explicitClearanceAction
                            ? inventoryChanges.length > 1
                            : inventoryChanges.length !== 1)
                    ) {
                        // Chỉ một mutation tồn kho duy nhất, agent mode và domain đang bật live-data mới qua được chốt này.
                        assistantReply =
                            interactionMode === 'agent'
                                ? 'AI Agent chưa hỗ trợ thao tác này. Mình có thể tạo bản xem trước để cập nhật tồn kho, giá hoặc nội dung sản phẩm.'
                                : COPILOT_ACTION_NOT_SUPPORTED_MESSAGE;
                    } else {
                        yield {
                            type: 'status',
                            phase: 'action_preview',
                            message: 'Đang chuẩn bị bản xem trước…',
                        };
                        const actionInput = {
                            ownerUserId: preparedChat.ownerUserId,
                            shopId: preparedChat.shopId,
                            conversationId: preparedChat.conversationId,
                            // Lệnh tồn đơn nghĩa giữ nguyên số, phép cộng/trừ và SKU từ input; không dùng bản diễn giải của planner.
                            // Câu ghép vẫn dùng phần đã tách riêng để nội dung đọc không bị diễn giải thành lệnh ghi.
                            message:
                                (inventoryFollowUp.kind === 'resolved' ||
                                    (explicitAgentAction === 'inventory' &&
                                        (explicitAgentCommand ||
                                            isStandaloneInventoryChange(
                                                request.message,
                                            )))) &&
                                !plan.tasks.some(
                                    (task) => task.requestType === 'READ_QUERY',
                                )
                                    ? request.message
                                    : (resolveTrailingInventoryPreview(
                                          request.message,
                                      ) ??
                                      inventoryChanges[0]?.resolvedQuestion ??
                                      request.message),
                        };
                        if (inventoryFollowUp.kind === 'clarification') {
                            // Không gọi service tạo proposal khi tham chiếu cũ mơ hồ; yêu cầu seller nêu đúng biến thể/SKU.
                            assistantReply = inventoryFollowUp.message;
                        } else {
                            const preparedAction =
                                explicitAgentAction === 'slow_moving_price'
                                    ? await this.productAgent.prepareSlowMovingPriceChange(
                                          {
                                              ...actionInput,
                                              message:
                                                  clearanceFollowUp.message,
                                              ...(clearanceFollowUp
                                                  .contextMessages.length > 0
                                                  ? {
                                                        contextMessages:
                                                            clearanceFollowUp.contextMessages,
                                                    }
                                                  : {}),
                                          },
                                      )
                                    : explicitAgentAction === 'price'
                                      ? await this.productAgent.preparePriceChange(
                                            actionInput,
                                        )
                                      : explicitAgentAction === 'content'
                                        ? await this.productAgent.prepareContentChange(
                                              actionInput,
                                          )
                                        : explicitAgentAction === 'low_stock'
                                          ? await this.productAgent.prepareLowStock(
                                                actionInput,
                                            )
                                          : await this.inventoryAgent.prepare({
                                                ...actionInput,
                                                ...(inventoryFollowUp.kind ===
                                                'resolved'
                                                    ? {
                                                          target: inventoryFollowUp.target,
                                                      }
                                                    : {}),
                                            });
                            const createdProposalIds =
                                'proposals' in preparedAction
                                    ? preparedAction.proposals.map(
                                          (proposal) => proposal.id,
                                      )
                                    : 'proposal' in preparedAction
                                      ? [preparedAction.proposal.id]
                                      : 'proposalId' in preparedAction
                                        ? [preparedAction.proposalId]
                                        : [];
                            createdActionProposalIds.push(
                                ...createdProposalIds,
                            );
                            if (signal?.aborted && createdProposalIds.length) {
                                // Chưa gửi preview nên chỉ proposal pending vừa tạo được dọn trong đúng tenant.
                                await this.repository.discardPendingActionProposals(
                                    {
                                        ownerUserId: preparedChat.ownerUserId,
                                        shopId: preparedChat.shopId,
                                    },
                                    createdProposalIds,
                                );
                                signal.throwIfAborted();
                            }
                            // Card bị bỏ qua là dữ liệu chỉ đọc, không tham gia danh sách proposal có thể xác nhận.
                            if (
                                'clearanceSkipped' in preparedAction &&
                                preparedAction.clearanceSkipped
                            ) {
                                insights = [
                                    ...insights,
                                    preparedAction.clearanceSkipped,
                                ];
                                hasClearanceSkippedInsight = true;
                            }
                            if (
                                preparedAction.kind === 'clarification' ||
                                preparedAction.kind === 'clearance_skipped'
                            ) {
                                assistantReply = preparedAction.message;
                            } else if (
                                'proposal' in preparedAction ||
                                'proposalId' in preparedAction
                            ) {
                                const proposal =
                                    'proposal' in preparedAction
                                        ? preparedAction.proposal
                                        : 'proposalId' in preparedAction
                                          ? {
                                                id: preparedAction.proposalId,
                                                payload: preparedAction.payload,
                                                expiresAt:
                                                    preparedAction.expiresAt,
                                            }
                                          : null;
                                if (!proposal)
                                    throw new Error(
                                        'Proposal action không hợp lệ.',
                                    );
                                actionProposalMetadata = {
                                    proposalId: proposal.id,
                                    batchId:
                                        'batchId' in preparedAction
                                            ? preparedAction.batchId
                                            : proposal.id,
                                    payload: proposal.payload,
                                    expiresAt: proposal.expiresAt.toISOString(),
                                };
                                actionProposalsMetadata = [
                                    {
                                        ...actionProposalMetadata,
                                        batchId:
                                            actionProposalMetadata.batchId ??
                                            proposal.id,
                                    },
                                ];
                                assistantReply =
                                    'Mình đã chuẩn bị bản xem trước. Kiểm tra thông tin rồi xác nhận để áp dụng.';
                                actionProposalEvents.push({
                                    type: 'action_batch_proposed',
                                    batchId:
                                        actionProposalMetadata.batchId ??
                                        proposal.id,
                                    proposals: actionProposalsMetadata,
                                });
                                if (proposal.payload.kind === 'SET_INVENTORY') {
                                    // Giữ event cũ cho client đã triển khai trước batch contract; UI mới ưu tiên actionProposals.
                                    actionProposalEvents.push({
                                        type: 'action_proposed',
                                        proposalId: proposal.id,
                                        action: {
                                            kind: 'SET_INVENTORY',
                                            productId:
                                                proposal.payload.productId,
                                            productName:
                                                proposal.payload.productName,
                                            variantId:
                                                proposal.payload.variantId,
                                            variantName:
                                                proposal.payload.variantName,
                                            currentAvailable:
                                                proposal.payload
                                                    .expectedAvailable,
                                            nextAvailable:
                                                proposal.payload.nextAvailable,
                                        },
                                        expiresAt:
                                            proposal.expiresAt.toISOString(),
                                    });
                                }
                            } else {
                                actionProposalsMetadata =
                                    preparedAction.proposals.map(
                                        (proposal) => ({
                                            proposalId: proposal.id,
                                            batchId: preparedAction.batchId,
                                            payload: proposal.payload,
                                            expiresAt:
                                                proposal.expiresAt.toISOString(),
                                        }),
                                    );
                                const skippedCount =
                                    'skippedCount' in preparedAction
                                        ? preparedAction.skippedCount
                                        : 0;
                                assistantReply = `Mình đã chuẩn bị ${actionProposalsMetadata.length} đề xuất${skippedCount ? ` và bỏ qua ${skippedCount} dòng vượt giới hạn lưu kho` : ''}. Chọn từng dòng hoặc xác nhận các dòng bạn đã chọn.`;
                                actionProposalEvents.push({
                                    type: 'action_batch_proposed',
                                    batchId: preparedAction.batchId,
                                    proposals: actionProposalsMetadata,
                                });
                            }
                        }
                    }
                    if (readAnswerReply) {
                        const actionReply = assistantReply;
                        const separator = '\n\n';
                        assistantReply = `${readAnswerReply}${separator}${actionReply}`;
                        if (readAnswerStreamed) {
                            // Phần câu trả lời live đã stream xong; nối hướng dẫn preview thành delta cuối để khớp nội dung lưu history.
                            yield {
                                type: 'token',
                                text: `${separator}${actionReply}`,
                            };
                        }
                    }
                }
            } else if (answerTasks.length) {
                // Đọc và mutation dùng cùng pipeline đã xác thực domain; policy của mode quyết định nguồn có được phép gọi hay không.
                const readResult = yield* this.answerReadTasks({
                    preparedChat,
                    request,
                    interactionMode,
                    plan,
                    answerTasks,
                    history,
                    shopDataPresentation,
                    initialReply: assistantReply,
                    requestId,
                    signal,
                });
                assistantReply = readResult.assistantReply;
                citations = readResult.citations;
                dataSources = readResult.dataSources;
                insights = readResult.insights;
                answerStatus = readResult.answerStatus;
                answerStatusReason = readResult.answerStatusReason;
                assistantResponseStreamed =
                    readResult.assistantResponseStreamed;
            }
        }
        // Proposal chưa được lưu cùng message phải được dọn nếu client hủy đúng ở ranh giới cuối.
        if (signal?.aborted) {
            await this.repository.discardPendingActionProposals(
                {
                    ownerUserId: preparedChat.ownerUserId,
                    shopId: preparedChat.shopId,
                },
                createdActionProposalIds,
            );
            signal.throwIfAborted();
        }

        // Lưu đúng nội dung sẽ phát để refresh/reconnect hiển thị nhất quán; không lưu plan hay output phân loại vào hội thoại.
        try {
            await this.repository.saveMessage({
                conversationId: preparedChat.conversationId,
                role: 'assistant',
                content: assistantReply,
                metadata: {
                    ...(citations.length ? { citations } : {}),
                    ...(dataSources.length ? { dataSources } : {}),
                    ...(insights.length ? { insights } : {}),
                    ...(answerStatus ? { answerStatus } : {}),
                    ...(answerStatusReason ? { answerStatusReason } : {}),
                    interactionMode,
                    modeSessionId: preparedChat.modeSessionId,
                    ...(actionProposalMetadata
                        ? { actionProposal: actionProposalMetadata }
                        : {}),
                    ...(actionProposalsMetadata?.length
                        ? { actionProposals: actionProposalsMetadata }
                        : {}),
                },
            });
        } catch (error) {
            if (createdActionProposalIds.length) {
                try {
                    await this.repository.discardPendingActionProposals(
                        {
                            ownerUserId: preparedChat.ownerUserId,
                            shopId: preparedChat.shopId,
                        },
                        createdActionProposalIds,
                    );
                } catch {
                    // Giữ lỗi lưu message làm lỗi gốc; proposal vẫn tự hết hạn nếu cleanup cũng lỗi.
                }
            }
            throw error;
        }

        // Lưu history trước khi gửi ID proposal để seller còn khôi phục được preview nếu socket ngắt ngay sau event.
        for (const event of actionProposalEvents) {
            yield event;
        }

        // === BƯỚC 3: Phát event SSE theo contract hiện tại ===
        // Phát nội dung đã chọn từ plan để client hiển thị; token ở đây là một chunk hoàn chỉnh, không phải token model.
        // Các nhánh không gọi answer model vẫn phản hồi qua cùng contract token, còn answer stream đã phát delta ở phía trên.
        if (answerStatus) {
            // Chỉ trạng thái abstain/lỗi được phát; câu trả lời bình thường không cần thêm event trạng thái cuối.
            yield { type: 'answer_status', status: answerStatus };
        }
        if (!assistantResponseStreamed && assistantReply) {
            // Các nhánh direct/fallback không có delta dùng một token hoàn chỉnh; tránh lặp câu khi adapter đã stream nội dung.
            yield { type: 'token', text: assistantReply };
        }
        if (hasClearanceSkippedInsight) {
            // Client thay cả mảng insight theo event, nên giữ cả card tra cứu đã phát trong câu hỏi ghép.
            yield { type: 'insight', items: insights };
        }

        // Phát event done để client biết đã hoàn tất; client có thể dọn dẹp trạng thái loading.
        yield {
            type: 'done',
            dataAsOf: new Date().toISOString(),
            citations,
            latencyMs: Date.now() - startedAt,
        };
    }

    // Định tuyến, nạp context và tạo câu trả lời cho các task đọc; mutation không bao giờ đi qua helper này.
    // Hai mode dữ liệu trả handoff rõ ràng cho câu hỏi tài liệu; domain lạ dừng trước mọi I/O để fail closed.
    private async *answerReadTasks(input: {
        preparedChat: PreparedSellerCopilotChat;
        request: SellerCopilotRequest;
        interactionMode: NonNullable<SellerCopilotRequest['interactionMode']>;
        plan: Parameters<typeof routeSellerCopilotTasks>[0]['plan'];
        answerTasks: Parameters<
            typeof routeSellerCopilotTasks
        >[0]['answerTasks'];
        history: ReturnType<typeof buildSellerCopilotQuestionHistory>;
        shopDataPresentation: ReturnType<
            typeof resolveShopDataPresentation
        > | null;
        initialReply: string;
        requestId: string;
        signal?: AbortSignal;
    }): AsyncGenerator<
        SellerCopilotEvent,
        GeneratedSellerCopilotAnswer & { blocked: boolean }
    > {
        const registry =
            input.interactionMode === 'chat'
                ? { domains: [] }
                : await this.registryProvider.getActiveRegistry();
        const domainKinds = new Map(
            registry.domains.map((domain) => [domain.code, domain.kind]),
        );
        const routing = routeSellerCopilotTasks({
            plan: input.plan,
            answerTasks: input.answerTasks,
            domainKinds,
            interactionMode: input.interactionMode,
            originalQuestion: input.request.message,
        });
        const defaultResult = (
            assistantReply: string,
            blocked: boolean,
        ): GeneratedSellerCopilotAnswer & { blocked: boolean } => ({
            assistantReply,
            citations: [],
            dataSources: [],
            insights: [],
            assistantResponseStreamed: false,
            blocked,
        });

        // Chuyển đúng nguồn trước mọi I/O, kể cả khi yêu cầu có cả task dữ liệu hoặc preview đi kèm.
        if (
            (input.interactionMode === 'agent' ||
                input.interactionMode === 'shop_data') &&
            routing.wrongSourceTasks.some(
                (task) => domainKinds.get(task.domain ?? '') === 'knowledge',
            )
        ) {
            return defaultResult(
                'Câu hỏi này cần chính sách hoặc hướng dẫn từ tài liệu. Bạn chuyển sang mode Tài liệu rồi gửi lại nhé.',
                true,
            );
        }

        const knowledgeModeHandoff =
            input.interactionMode === 'knowledge'
                ? resolveKnowledgeModeHandoff(routing.routedTasks, domainKinds)
                : null;
        if (knowledgeModeHandoff) {
            return defaultResult(knowledgeModeHandoff, true);
        }
        if (routing.unresolvedTasks.length || routing.wrongSourceTasks.length) {
            return defaultResult(COPILOT_TEMPORARILY_UNAVAILABLE_MESSAGE, true);
        }

        // Tra đúng mã qua Order Service trước khi nạp tổng quan; chỉ kích hoạt cho một yêu cầu đọc chi tiết.
        const orderTask =
            routing.liveTasks.length === 1 && input.answerTasks.length === 1
                ? routing.liveTasks[0]
                : undefined;
        const codes =
            orderTask?.shopDataIntent === 'order_detail'
                ? orderCodes(orderTask.resolvedQuestion)
                : [];
        const [code] = codes;
        if (code && codes.length === 1) {
            try {
                const order = await this.contextLoader.readOrder(
                    input.preparedChat,
                    code,
                );
                input.signal?.throwIfAborted();
                if (!order)
                    return defaultResult(
                        'Mình không tìm thấy đơn ' +
                            code +
                            ' trong shop hiện tại.',
                        false,
                    );
                const sources: GeneratedSellerCopilotAnswer['dataSources'] = [
                    { kind: 'live_data', label: 'Đơn hàng của shop' },
                ];
                const money = new Intl.NumberFormat('vi-VN', {
                    style: 'currency',
                    currency: 'VND',
                });
                const subtotal = Number(order.shopItemTotal);
                const shipping = Number(order.shippingFee);
                const amounts =
                    Number.isFinite(subtotal) && Number.isFinite(shipping)
                        ? '\n- Tiền hàng của shop: ' +
                          money.format(subtotal) +
                          '\n- Phí giao hàng: ' +
                          money.format(shipping) +
                          '\n- Tổng tiền hàng và phí giao: ' +
                          money.format(subtotal + shipping)
                        : '';
                yield { type: 'data_sources', items: sources };
                return {
                    ...defaultResult(
                        'Đơn **' +
                            order.orderNumber +
                            '**\n- Giao nhận: ' +
                            (order.fulfillmentStatus ?? 'chưa có dữ liệu') +
                            '\n- Thanh toán: ' +
                            (order.paymentStatus ?? 'chưa có dữ liệu') +
                            amounts,
                        false,
                    ),
                    dataSources: sources,
                };
            } catch {
                input.signal?.throwIfAborted();
                return {
                    ...defaultResult(
                        'Mình chưa tải được đơn ' +
                            code +
                            '. Bạn kiểm tra quyền xem đơn hoặc thử lại sau nhé.',
                        false,
                    ),
                    answerStatus: 'source_unavailable',
                    answerStatusReason: 'source_unavailable',
                };
            }
        }

        // Context loader chỉ nhận task đã route, và tự giới hạn mọi truy vấn theo tenant đã xác thực ở preparedChat.
        const loadedContext = yield* this.contextLoader.load({
            preparedChat: input.preparedChat,
            request: input.request,
            interactionMode: input.interactionMode,
            answerTasks: input.answerTasks,
            routing,
            shopDataPresentation: input.shopDataPresentation,
            requestId: input.requestId,
            signal: input.signal,
        });
        let initialReply = input.initialReply;
        if (loadedContext.contextData.rangeClarification) {
            // Hướng dẫn tách kỳ khi nhiều tác vụ cần snapshot khác nhau. Kỳ chưa hỗ trợ cần người bán chọn lại.
            initialReply =
                loadedContext.contextData.rangeClarification ===
                'multiple_periods'
                    ? 'Bạn đặt mỗi kỳ trong một câu hỏi riêng nhé. Hai chỉ số đang dùng các khoảng thời gian khác nhau.'
                    : 'Bạn cho mình biết tháng/năm cần xem hoặc chọn 7, 30, 90 ngày gần nhất nhé. Mình sẽ đối chiếu đúng kỳ bạn muốn.';
        }

        return {
            ...(yield* this.answerGenerator.generate({
                preparedChat: input.preparedChat,
                request: input.request,
                interactionMode: input.interactionMode,
                answerTasks: input.answerTasks,
                initialReply,
                history: input.history,
                context: loadedContext,
                shopDataPresentation: input.shopDataPresentation,
                requestId: input.requestId,
                signal: input.signal,
            })),
            // Nếu chưa xác định đúng kỳ đọc, Agent cũng phải chờ làm rõ trước khi chuẩn bị thay đổi kèm theo.
            blocked: Boolean(loadedContext.contextData.rangeClarification),
        };
    }
}

// Nhận loại hành động từ command tường minh hoặc task CHANGE_REQUEST đã được planner tách khỏi câu hỏi đọc.
function detectAgentAction(
    message: string,
):
    | 'low_stock'
    | 'inventory'
    | 'price'
    | 'content'
    | 'slow_moving_price'
    | null {
    const normalized = normalizeSellerCommandText(message).trim();
    const command = normalized.match(
        /^@(ton-kho|gia|xa-hang)(?![\p{L}\p{N}_-])/u,
    )?.[1];
    if (command === 'xa-hang') {
        return 'slow_moving_price';
    }
    if (command === 'gia') return 'price';
    // Tên sản phẩm nằm sau số đích có thể chứa từ “giá” hay “tên”; cú pháp đặt tồn phải thắng từ trong tên.
    if (isStandaloneInventoryChange(message)) return 'inventory';
    if (command === 'ton-kho') {
        // Có @tồn-kho thì động từ thay đổi luôn đi vào luồng chỉnh một target;
        // sau khi chọn biến thể, “lên N” cũng là target rõ dù không lặp động từ.
        // Chỉ câu không có động từ hoặc mức đích mới được hiểu là rà toàn bộ hàng sắp hết.
        return /(?:^|\s)(?:tang|giam|dat|cap\s+nhat|chinh|doi)(?=\s)/u.test(
            normalized,
        ) ||
            /(?:^|\s)(?:len|ve|thanh|xuong|bang)\s*\d+\s*[.!?]*$/u.test(
                normalized,
            )
            ? 'inventory'
            : 'low_stock';
    }
    // Planner đã xác nhận đây là CHANGE_REQUEST, nên chỉ cần cụm động từ + giá để nhận cả “giảm/tăng giá” tự nhiên.
    if (/(?:doi|sua|chinh|cap\s+nhat|dat|tang|giam) gia/u.test(normalized))
        return 'price';
    if (/(?:doi|sua|chinh|cap\s+nhat) (?:ten|mo ta)/u.test(normalized))
        return 'content';
    if (/(?:sap het hang|ton kho thap|bo sung hang)/u.test(normalized))
        return 'low_stock';
    if (
        /(?:xa hang|hang ton lau|ban cham|ton kho.*(?:ban cham|it ban))/u.test(
            normalized,
        )
    ) {
        return 'slow_moving_price';
    }
    return null;
}

// Chỉ command có tiền tố @ được coi là lựa chọn thao tác tường minh; câu tự nhiên phải qua phân loại task trước.
function isExplicitAgentActionCommand(message: string): boolean {
    return /^@(ton-kho|gia|xa-hang)(?![\p{L}\p{N}_-])/u.test(
        normalizeSellerCommandText(message).trim(),
    );
}

// Chặn hiểu câu hỏi “hàng bán chậm nào?” thành lệnh xả hàng; chỉ tiền tố @ hoặc follow-up đã xác nhận mới ép action.
function isExplicitClearanceCommand(message: string): boolean {
    return /^@xa-hang(?![\p{L}\p{N}_-])/u.test(
        normalizeSellerCommandText(message).trim(),
    );
}
