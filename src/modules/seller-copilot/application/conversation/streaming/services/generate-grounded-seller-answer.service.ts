// Tạo câu trả lời từ context/evidence backend, rồi xác nhận citations, nguồn live và visual trước khi phát metadata.
// Service không query shop; tất cả số liệu đầu vào đã được context loader giới hạn theo plan và tenant.
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
    SELLER_COPILOT_ANSWER,
    type SellerCopilotAnswerPort,
} from '@/modules/seller-copilot/application/answer/shared/ports/seller-copilot-answer.port';
import {
    SELLER_COPILOT_REPOSITORY,
    type SellerCopilotRepositoryPort,
} from '@/modules/seller-copilot/application/conversation/ports/seller-copilot-repository.port';
import type {
    SellerCopilotEvent,
    SellerCopilotHistoryMessage,
    SellerCopilotInteractionMode,
    SellerCopilotRequest,
} from '@/modules/seller-copilot/application/conversation/types/seller-copilot.types';
import { buildSellerQuestionContext } from '@/modules/seller-copilot/application/question-understanding/shared/context/seller-question-context.util';
import { SellerKnowledgeRetrievalService } from '@/modules/seller-knowledge/application/services/seller-knowledge-retrieval.service';
import type { SellerQuestionTask } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import type { PreparedSellerCopilotChat } from '@/modules/seller-copilot/application/conversation/streaming/types/prepared-seller-copilot-chat.types';
import type { LoadedSellerCopilotContext } from '@/modules/seller-copilot/application/conversation/streaming/types/loaded-seller-copilot-context.types';
import type { SellerCopilotShopDataPresentation } from '@/modules/seller-copilot/application/answer/modes/shop-data/types/seller-copilot-shop-data-presentation.types';
import type { GeneratedSellerCopilotAnswer } from '@/modules/seller-copilot/application/conversation/streaming/types/generated-seller-copilot-answer.types';
import type { SellerCopilotProductCatalogSnapshot } from '@/modules/seller-copilot/application/answer/shared/types/seller-copilot-insight.types';
import { buildSellerCopilotInsights } from '@/modules/seller-copilot/application/answer/modes/shop-data/insights/build-seller-copilot-insights.util';
import {
    buildShopDataMetricReply,
    REVENUE_RECOGNITION_REPLY,
} from '@/modules/seller-copilot/application/answer/modes/shop-data/presentation/build-shop-data-metric-reply.util';
import {
    mapSellerCopilotCitations,
    selectSellerCopilotEvidence,
} from '@/modules/seller-copilot/application/answer/shared/utils/seller-copilot-evidence.util';
import { logSellerCopilotAbstention } from '@/modules/seller-copilot/application/answer/shared/utils/seller-copilot-plan.util';
import type {
    SellerCopilotDataSourceType,
    SellerCopilotVisualizationType,
} from '@/modules/seller-copilot/application/answer/shared/types/seller-copilot-insight.types';

// Chỉ các visual thuộc domain do planner route mới được chọn để render insight.
const VISUALIZATION_DOMAIN: Record<SellerCopilotVisualizationType, string> = {
    revenue_trend: 'seller-revenue',
    top_products: 'seller-products-inventory',
    sold_products: 'seller-products-inventory',
    products_without_revenue: 'seller-products-inventory',
    product_catalog: 'seller-products-inventory',
    low_stock: 'seller-products-inventory',
    out_of_stock: 'seller-products-inventory',
    stock_summary: 'seller-products-inventory',
    seller_profile: 'seller-profile',
    order_details: 'seller-orders',
    completed_orders: 'seller-orders',
    completed_order_list: 'seller-orders',
    return_orders: 'seller-orders',
    actionable_orders: 'seller-orders',
    cancelled_orders: 'seller-orders',
    delivered_orders: 'seller-orders',
};

// Mô tả tồn của đúng sản phẩm đã được scope; tồn giữ chỗ là trường riêng và không nằm trong tồn khả dụng.
function buildProductAvailabilityReply(
    product: SellerCopilotProductCatalogSnapshot['items'][number],
): string {
    const available = product.availableTotal;
    const heading =
        available > 0
            ? product.name + ' còn ' + available + ' đơn vị khả dụng.'
            : product.name + ' hết tồn khả dụng.';
    const variants = product.variants.map(
        (variant) =>
            '- ' +
            variant.name +
            ': ' +
            variant.available +
            ' khả dụng, ' +
            variant.reserved +
            ' đang giữ chỗ.',
    );
    return [
        heading,
        ...variants,
        ...(product.hasMoreVariants
            ? ['Danh sách trên chỉ hiển thị một phần biến thể.']
            : []),
    ].join('\n');
}

// Chỉ nêu tồn một SKU khi catalog đã lọc xuống đúng biến thể và người bán hỏi số giữ chỗ hoặc hỏi đọc SKU trước preview.
function buildExactVariantInventoryReply(
    product: SellerCopilotProductCatalogSnapshot['items'][number],
): string | undefined {
    const [variant] = product.variants;
    if (product.variants.length !== 1 || !variant) return undefined;
    return `SKU ${variant.sellerSku ?? variant.sku} (${product.name}, ${variant.name}) hiện có ${variant.available} đơn vị khả dụng và ${variant.reserved} đơn vị đang giữ chỗ. Tồn giữ chỗ được ghi riêng.`;
}

// Gói toàn bộ input cần cho answer để service không phải đọc state nội bộ của use case.
interface GenerateGroundedSellerAnswerInput {
    preparedChat: PreparedSellerCopilotChat;
    request: SellerCopilotRequest;
    interactionMode: SellerCopilotInteractionMode;
    answerTasks: SellerQuestionTask[];
    initialReply: string;
    history: SellerCopilotHistoryMessage[];
    context: LoadedSellerCopilotContext;
    shopDataPresentation?: SellerCopilotShopDataPresentation | null;
    requestId: string;
    signal?: AbortSignal;
}

// Cô lập call AI, grounding retry và provenance để luồng conversation không phải ôm chi tiết provider.
@Injectable()
export class GenerateGroundedSellerAnswerService {
    private readonly logger = new Logger(
        GenerateGroundedSellerAnswerService.name,
    );

    constructor(
        @Inject(SELLER_COPILOT_ANSWER)
        private readonly answerClient: SellerCopilotAnswerPort,
        private readonly knowledgeRetrieval: SellerKnowledgeRetrievalService,
        @Inject(SELLER_COPILOT_REPOSITORY)
        private readonly repository: SellerCopilotRepositoryPort,
    ) {}

    // Stream delta theo thứ tự cũ, retry knowledge tối đa một lần và chỉ công nhận nguồn/visual sau grounding.
    // Nếu client hủy, phần answer đã phát được lưu incomplete rồi AbortSignal tiếp tục thoát lên controller.
    // Lỗi provider thay nội dung dở bằng fallback, đồng thời xóa citation/insight chưa đủ điều kiện xác nhận.
    async *generate(
        input: GenerateGroundedSellerAnswerInput,
    ): AsyncGenerator<SellerCopilotEvent, GeneratedSellerCopilotAnswer> {
        const {
            preparedChat,
            request,
            interactionMode,
            answerTasks,
            initialReply,
            history,
            context,
            shopDataPresentation,
            requestId,
            signal,
        } = input;
        const {
            accountProfile,
            contextData,
            evidence,
            hasContextPayload,
            hasUnansweredKnowledge,
            originalQuestionWasRetried,
            orderStatusInPeriod,
            productCatalog,
            productDetailStatus,
            routing,
            shopSnapshot,
        } = context;
        let assistantReply = initialReply;
        let citations: GeneratedSellerCopilotAnswer['citations'] = [];
        let dataSources: GeneratedSellerCopilotAnswer['dataSources'] = [];
        let insights: GeneratedSellerCopilotAnswer['insights'] = [];
        let answerStatus: GeneratedSellerCopilotAnswer['answerStatus'];
        let answerStatusReason: GeneratedSellerCopilotAnswer['answerStatusReason'];
        let assistantResponseStreamed = false;
        const readsShopData =
            interactionMode === 'shop_data' || interactionMode === 'agent';
        // Một phép đọc có aggregate xác định trả trực tiếp từ snapshot; câu ghép vẫn qua bước tổng hợp.
        const metricReply =
            readsShopData && shopSnapshot && answerTasks.length === 1
                ? buildShopDataMetricReply(
                      answerTasks[0]?.shopDataIntent,
                      shopSnapshot,
                      answerTasks[0]?.resolvedQuestion,
                      orderStatusInPeriod,
                  )
                : undefined;
        const asksForPeriodTotal = answerTasks.some(
            (task) => task.shopDataIntent === 'order_total',
        );
        const orderDetailsInPeriod = answerTasks.some(
            (task) => task.shopDataIntent === 'recent_orders',
        );
        // Các câu hỏi theo kỳ chỉ được trả từ nguồn tương ứng; bản Order Service cũ có thể chưa gửi trang trạng thái.
        const needsPeriodStatus =
            orderStatusInPeriod &&
            answerTasks.some(
                (task) =>
                    task.domain === 'seller-orders' &&
                    [
                        'completed_orders',
                        'completed_order_list',
                        'delivered_orders',
                        'cancelled_orders',
                        'order_status_count',
                    ].includes(task.shopDataIntent ?? ''),
            );

        // Quy tắc tài chính khai báo rõ nguồn. Chỉ gắn citation khi đã truy xuất được đúng miền tài liệu.
        const feeEvidence = evidence.filter(
            (hit) => hit.domainCode === 'fees-settlement',
        );
        const revenuePolicyEvidence = feeEvidence.filter(
            (hit) =>
                /CONFIRMED/u.test(hit.content) &&
                /COMPLETED/u.test(hit.content) &&
                /doanh thu|tiền hàng/iu.test(hit.content),
        );
        const financeQuestion = request.message;
        const asksRevenuePolicy =
            answerTasks.length === 1 &&
            (answerTasks[0]?.resolvedQuestion.startsWith(
                'Điều kiện Dashboard ghi nhận doanh thu.',
            ) ||
                /trạng thái.*(?:tính|ghi nhận) doanh thu/iu.test(
                    financeQuestion,
                ));
        const outdatedRevenueEvidence = feeEvidence.filter(
            (hit) =>
                hit.sectionPath.some((section) =>
                    /doanh thu hiển thị trên trang tổng quan shop/iu.test(
                        section,
                    ),
                ) && /dù giao hàng chưa hoàn tất/iu.test(hit.content),
        );
        // Chỉ dùng quy tắc hủy nếu chunk thực tế chứa cả hai mốc vận đơn và giải thích việc hủy.
        const cancellationEvidence = evidence.filter(
            (hit) =>
                hit.domainCode === 'order-processing' &&
                /hủy/iu.test(hit.content) &&
                hit.content.includes('READY_TO_SHIP') &&
                hit.content.includes('PICKUP_ASSIGNED'),
        );
        const cancellationReply =
            interactionMode === 'knowledge' &&
            cancellationEvidence.length > 0 &&
            answerTasks.some((task) =>
                task.resolvedQuestion.startsWith(
                    'Điều kiện hủy đơn của seller',
                ),
            )
                ? 'Shop có thể hủy khi đơn còn CONFIRMED và giao nhận ở TO_SHIP. Nếu đã tạo vận đơn, chỉ hủy khi vận đơn còn READY_TO_SHIP hoặc PICKUP_ASSIGNED và hãng chưa lấy kiện. Shop cần nhập lý do hủy. Sau khi hãng lấy kiện hoặc đơn đã ở SHIPPING, DELIVERED hay COMPLETED, luồng này không cho hủy.'
                : undefined;
        const fixedKnowledgeReply =
            interactionMode === 'knowledge' &&
            answerTasks.length === 1 &&
            feeEvidence.length
                ? /doanh thu.*(?:đoán|tính).*(?:hoàn|trả).*khách/iu.test(
                      financeQuestion,
                  )
                    ? 'Số tiền hoàn cần đối chiếu theo từng yêu cầu trả hàng. Doanh thu Dashboard là tổng tiền hàng theo kỳ. Bạn có thể xem trạng thái yêu cầu tại mục Xử lý hoàn hàng.'
                    : /(?:khi nào|ngày nào|thời điểm).*tiền về ngân hàng/iu.test(
                            financeQuestion,
                        )
                      ? 'Tài liệu không nêu ngày tiền về cho từng yêu cầu. Bạn có thể xem trạng thái rút tiền trong mục Ví. Muốn xác nhận ngân hàng đã ghi có, hãy đối chiếu giao dịch tại ngân hàng.'
                      : undefined
                : undefined;
        const walletComparison =
            readsShopData &&
            /doanh thu.*số dư ví|số dư ví.*doanh thu/iu.test(financeQuestion)
                ? 'Doanh thu Dashboard cộng tiền hàng đủ điều kiện trong kỳ bạn chọn. Số dư khả dụng là số tiền có thể sử dụng tại thời điểm xem Ví. Hai số có thể khác nhau. Bạn mở mục Ví để xem số dư hiện tại.'
                : undefined;

        // Đọc biến thể từ catalog đã lọc theo tenant và khớp SKU của lượt này, không dùng tổng tồn của cả sản phẩm.
        const exactVariantReply =
            readsShopData &&
            answerTasks.length === 1 &&
            answerTasks[0]?.shopDataIntent === 'product_detail' &&
            productDetailStatus === 'explicit_match' &&
            productCatalog?.items.length === 1 &&
            productCatalog.items[0] &&
            (/giữ chỗ/iu.test(request.message) ||
                (/^(?:đọc|xem|kiểm tra)(?: thông tin)? sku\b/iu.test(
                    request.message,
                ) &&
                    /xem trước/iu.test(request.message)))
                ? buildExactVariantInventoryReply(productCatalog.items[0])
                : undefined;
        // Câu hỏi theo sản phẩm vẫn hiển thị tồn từng biến thể. Điều kiện scope ngăn một tên gần giống thành đáp án.
        const stockProduct =
            readsShopData &&
            answerTasks.length === 1 &&
            answerTasks[0]?.shopDataIntent === 'product_detail' &&
            (answerTasks[0].productId ||
                productDetailStatus === 'explicit_match') &&
            /(?:còn hàng|tồn khả dụng|tồn kho)/iu.test(request.message) &&
            !/\bsku\b|giá|mô tả|size|cỡ/iu.test(request.message) &&
            productCatalog?.items.length === 1
                ? productCatalog.items[0]
                : undefined;

        // Không gọi model khi không có nguồn shop cần thiết hoặc knowledge-only không có tài liệu làm căn cứ.
        if (contextData.rangeClarification) {
            // Use case đã chuẩn bị câu hỏi làm rõ; không được gọi model bằng một range mặc định.
        } else if (productDetailStatus === 'sku_not_found') {
            // Catalog đã lọc theo SKU; không cho model chọn sản phẩm khác hoặc lặp lại dữ liệu từ history.
            assistantReply = productCatalog?.hasMore
                ? 'Mình chưa tìm thấy SKU này trong phần danh mục đã tải. Bạn kiểm tra lại mã rồi gửi lại giúp mình nhé.'
                : 'Mình không tìm thấy SKU này trong danh mục của shop. Bạn kiểm tra lại mã rồi gửi lại giúp mình nhé.';
            answerStatus = 'unsupported';
            answerStatusReason = 'insufficient_evidence';
        } else if (productDetailStatus === 'product_unresolved') {
            // Không dùng lịch sử hoặc toàn bộ danh mục để đoán khi chưa xác định được đúng một sản phẩm.
            assistantReply =
                'Mình chưa xác định được sản phẩm bạn muốn xem. Bạn gửi tên đầy đủ hoặc mã SKU giúp mình nhé.';
            answerStatus = 'unsupported';
            answerStatusReason = 'insufficient_evidence';
        } else if (exactVariantReply || stockProduct) {
            assistantReply =
                exactVariantReply ??
                (stockProduct
                    ? buildProductAvailabilityReply(stockProduct)
                    : '');
            dataSources = [
                { kind: 'live_data', label: 'Dữ liệu live của shop' },
            ];
            insights = buildSellerCopilotInsights({
                visualizationTypes: ['product_catalog'],
                dashboard: shopSnapshot,
                productCatalog,
                shop: preparedChat.shopProfile,
            });
            yield { type: 'data_sources', items: dataSources };
            if (insights.length) yield { type: 'insight', items: insights };
        } else if (cancellationReply) {
            assistantReply = cancellationReply;
            citations = mapSellerCopilotCitations(cancellationEvidence);
            yield { type: 'sources', items: citations };
        } else if (interactionMode === 'knowledge' && asksRevenuePolicy) {
            // Dùng điều kiện Dashboard thực thi. Đoạn tài liệu cũ chỉ được dẫn để chỉ rõ xung đột, không làm căn cứ cho quy tắc hiện tại.
            assistantReply = REVENUE_RECOGNITION_REPLY;
            if (revenuePolicyEvidence.length) {
                citations = mapSellerCopilotCitations(revenuePolicyEvidence);
            } else if (outdatedRevenueEvidence.length) {
                assistantReply +=
                    ' Đoạn tài liệu bên dưới còn mô tả quy tắc cũ. Các điều kiện ở trên là quy tắc Dashboard đang áp dụng.';
                citations = mapSellerCopilotCitations(
                    outdatedRevenueEvidence,
                ).map((item) => ({
                    ...item,
                    label: item.label + ' (quy tắc cũ)',
                }));
            } else {
                assistantReply +=
                    ' Đây là quy tắc Dashboard đang áp dụng. Mình chưa tìm được đoạn tài liệu khớp hoàn toàn với quy tắc này.';
            }
            if (citations.length) yield { type: 'sources', items: citations };
        } else if (fixedKnowledgeReply) {
            assistantReply = fixedKnowledgeReply;
            citations = mapSellerCopilotCitations(feeEvidence);
            yield { type: 'sources', items: citations };
        } else if (walletComparison) {
            assistantReply = walletComparison;
        } else if (metricReply) {
            // Nội dung, nguồn và card cùng lấy từ snapshot; đơn gần đây chỉ lấy trang đã lọc theo kỳ.
            assistantReply = metricReply;
            dataSources = [
                { kind: 'live_data', label: 'Dữ liệu live của shop' },
            ];
            insights = buildSellerCopilotInsights({
                visualizationTypes:
                    shopDataPresentation?.visualizationTypes ?? [],
                dashboard: shopSnapshot,
                orderDetailsInPeriod,
                orderStatusInPeriod,
                productCatalog,
                shop: preparedChat.shopProfile,
            });
            yield { type: 'data_sources', items: dataSources };
            if (insights.length) yield { type: 'insight', items: insights };
        } else if (
            readsShopData &&
            shopSnapshot &&
            (((asksForPeriodTotal || orderDetailsInPeriod) &&
                !shopSnapshot.orderPeriod) ||
                (needsPeriodStatus && !shopSnapshot.orderPeriod?.byStatus)) &&
            answerTasks.length === 1
        ) {
            // Có snapshot tổng chưa đảm bảo Order Service đã trả dữ liệu của kỳ cần xem.
            assistantReply =
                'Mình chưa tải được dữ liệu đơn hàng trong kỳ này. Bạn thử lại sau nhé.';
            answerStatus = 'source_unavailable';
            answerStatusReason = 'source_unavailable';
        } else if (readsShopData && !context.hasContextData) {
            // Lỗi nguồn khác với catalog/range rỗng; không gọi model để model suy diễn thành số 0 hay “không có dữ liệu”.
            const unavailableSources = contextData.unavailableSources as
                string[] | undefined;
            assistantReply = unavailableSources?.length
                ? `Mình chưa tải được ${unavailableSources.join(', ')} lúc này nên chưa thể xác minh dữ liệu shop. Bạn thử lại sau nhé.`
                : 'Mình chưa tải được hồ sơ hoặc dữ liệu live của shop lúc này. Bạn thử lại sau nhé.';
            answerStatus = 'source_unavailable';
            answerStatusReason = 'source_unavailable';
        } else if (hasUnansweredKnowledge && !context.hasContextData) {
            assistantReply =
                'Hiện tại mình chưa tìm thấy tài liệu phù hợp để trả lời câu hỏi này. Bạn có thể liên hệ quản trị viên của shop để được hỗ trợ thêm nhé 🙂.';
            answerStatus = 'unsupported';
            answerStatusReason = 'no_retrieval_results';
            // Log mã nguyên nhân và số hit, không ghi câu hỏi hay nội dung nội bộ của tài liệu shop.
            logSellerCopilotAbstention(
                this.logger,
                requestId,
                answerStatusReason,
                evidence.length,
            );
        } else {
            yield {
                type: 'status',
                phase: 'answer',
                message: 'Đang tổng hợp câu trả lời…',
            };

            // Giữ câu gốc khi nó đã khớp tên/SKU để phần diễn giải không lấy lại sản phẩm của lượt trước.
            const questions = [
                ...(interactionMode === 'chat' ||
                productDetailStatus === 'explicit_match'
                    ? [request.message.trim()]
                    : answerTasks.map((task) => task.resolvedQuestion)),
                ...(hasUnansweredKnowledge
                    ? [
                          'Lưu ý: chưa tìm được tài liệu phù hợp cho phần câu hỏi chính sách.',
                      ]
                    : []),
            ];
            // Gộp token khi seller yêu cầu đúng một câu để khỏi hiển thị phần dư trước khi cắt.
            const singleSentence =
                interactionMode === 'chat' &&
                /(?:một|1)\s+câu(?:\s+(?:để|thôi|duy nhất)|[.!?]?$)/iu.test(
                    financeQuestion,
                );
            let streamedAnswer = '';
            let answerEvidence = evidence;
            let answerSupported = false;
            let requestedDataSources: SellerCopilotDataSourceType[] = [];

            try {
                const answerContext = buildSellerQuestionContext({
                    question: request.message,
                    history,
                });
                // Giữ nguyên history đã được lọc theo mode từ context loader; không dùng nội dung answer cũ làm evidence.
                const safeAnswerHistory = answerContext.history;
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    // Retry chỉ được xem xét sau grounding; nếu đã phát delta thì không thể khởi động câu trả lời thứ hai.
                    for await (const part of this.answerClient.stream({
                        question: questions.join('\n'),
                        evidence: answerEvidence,
                        history: safeAnswerHistory,
                        interactionMode,
                        contextData: hasContextPayload
                            ? JSON.stringify(contextData)
                            : undefined,
                        signal,
                    })) {
                        if (part.type === 'delta') {
                            streamedAnswer += part.text;
                            if (!singleSentence) {
                                assistantResponseStreamed = true;
                                yield { type: 'token', text: part.text };
                            }
                            continue;
                        }
                        assistantReply = part.answer;
                        answerSupported = part.supported;
                        requestedDataSources = part.sourcesUsed ?? [];
                    }

                    // Một lần retry tối đa, chỉ cho câu topic mới và trước token đầu để tránh ghép hai answer stream.
                    if (
                        answerSupported ||
                        attempt > 0 ||
                        !routing.canRetryWithOriginalQuestion ||
                        originalQuestionWasRetried ||
                        streamedAnswer.trim()
                    ) {
                        break;
                    }

                    yield {
                        type: 'status',
                        phase: 'retrieval',
                        message:
                            'Mình đang đối chiếu lại câu hỏi với tài liệu…',
                    };
                    const fallbackEvidence =
                        await this.knowledgeRetrieval.retrieve({
                            query: routing.originalQuestion,
                            domainCodes: routing.knowledgeTasks[0]?.domain
                                ? [routing.knowledgeTasks[0].domain]
                                : [],
                            signal,
                        });
                    const previousPointIds = new Set(
                        answerEvidence.map((hit) => hit.pointId),
                    );
                    const combinedEvidence = selectSellerCopilotEvidence([
                        answerEvidence,
                        fallbackEvidence,
                    ]);
                    const addedEvidenceCount = combinedEvidence.filter(
                        (hit) => !previousPointIds.has(hit.pointId),
                    ).length;
                    this.logger.log(
                        JSON.stringify({
                            event: 'seller_knowledge_grounding_retry',
                            requestId,
                            domain: routing.knowledgeTasks[0]?.domain,
                            resultCount: fallbackEvidence.length,
                            addedEvidenceCount,
                        }),
                    );

                    // Không gọi answer lần hai nếu retrieval chỉ trả lại evidence đã có.
                    if (!addedEvidenceCount) break;
                    answerEvidence = combinedEvidence;
                }

                // Segmenter giữ dấu câu và chữ viết tắt; lịch sử lưu cùng câu đã hiện.
                if (singleSentence) {
                    const sentences = new Intl.Segmenter('vi', {
                        granularity: 'sentence',
                    }).segment(assistantReply.trim());
                    assistantReply =
                        sentences[Symbol.iterator]()
                            .next()
                            .value?.segment.trim() ?? assistantReply;
                }

                answerStatus =
                    answerSupported || interactionMode === 'chat'
                        ? undefined
                        : 'unsupported';
                // Visual chỉ được chọn nếu domain của nó đã được planner route và nguồn backend tương ứng đã tải.
                const allowedVisualizations =
                    readsShopData && shopDataPresentation
                        ? shopDataPresentation.visualizationTypes.filter(
                              (type) =>
                                  answerTasks.some(
                                      (task) =>
                                          task.domain ===
                                          VISUALIZATION_DOMAIN[type],
                                  ),
                          )
                        : [];
                insights = answerSupported
                    ? buildSellerCopilotInsights({
                          visualizationTypes: allowedVisualizations,
                          dashboard: shopSnapshot,
                          productCatalog,
                          orderDetailsInPeriod,
                          orderStatusInPeriod,
                          account: accountProfile,
                          shop: preparedChat.shopProfile,
                      })
                    : [];
                answerStatusReason =
                    answerSupported || interactionMode === 'chat'
                        ? undefined
                        : 'insufficient_evidence';

                // Retrieval hit không đồng nghĩa đã trả lời được; unsupported không nhận citation để tránh nguồn gây hiểu nhầm.
                if (!answerSupported && interactionMode !== 'chat') {
                    logSellerCopilotAbstention(
                        this.logger,
                        requestId,
                        'insufficient_evidence',
                        answerEvidence.length,
                    );
                }
                if (answerSupported && answerEvidence.length) {
                    citations = mapSellerCopilotCitations(answerEvidence);
                    yield { type: 'sources', items: citations };
                }

                // Chỉ lưu provenance model đã chọn nếu payload tương ứng thật sự có trong request hiện tại.
                if (answerSupported) {
                    for (const sourceType of requestedDataSources) {
                        if (
                            sourceType === 'live_data' &&
                            contextData.liveData
                        ) {
                            dataSources.push({
                                kind: 'live_data',
                                label: 'Dữ liệu live của shop',
                            });
                            continue;
                        }
                        if (
                            sourceType === 'seller_profile' &&
                            contextData.profile
                        ) {
                            dataSources.push({
                                kind: 'seller_profile',
                                label: 'Hồ sơ tài khoản và shop',
                            });
                        }
                    }
                }
                if (dataSources.length) {
                    yield { type: 'data_sources', items: dataSources };
                }
                if (insights.length) {
                    yield { type: 'insight', items: insights };
                }
            } catch (error) {
                // Abort là control flow: lưu phần đã phát để history không mất nội dung, sau đó ném AbortSignal nguyên trạng.
                if (signal?.aborted) {
                    if (streamedAnswer.trim()) {
                        await this.repository.saveMessage({
                            conversationId: preparedChat.conversationId,
                            role: 'assistant',
                            content: streamedAnswer,
                            metadata: {
                                ...(citations.length ? { citations } : {}),
                                incomplete: true,
                                interactionMode,
                                modeSessionId: preparedChat.modeSessionId,
                            },
                        });
                    }
                    signal.throwIfAborted();
                }

                // Provider hỏng giữa stream thì thay câu đang hiện và xóa metadata chưa được xác nhận.
                this.logger.warn(
                    JSON.stringify({
                        event: 'seller_copilot_answer_stream_failed',
                        requestId,
                        errorType:
                            error instanceof Error
                                ? error.name
                                : 'unknown_error',
                    }),
                );
                assistantReply =
                    'Mình chưa thể xác minh câu trả lời từ tài liệu lúc này. Bạn thử gửi lại câu hỏi sau nhé.';
                answerStatus = 'provider_error';
                answerStatusReason = 'provider_error';
                citations = [];
                insights = [];
                assistantResponseStreamed = true;
                yield { type: 'replace', text: assistantReply };
                yield {
                    type: 'warning',
                    code: 'ANSWER_PROVIDER_UNAVAILABLE',
                    message:
                        'Không thể hoàn tất câu trả lời lúc này. Bạn có thể thử lại.',
                };
            }
        }

        return {
            assistantReply,
            citations,
            dataSources,
            insights,
            answerStatus,
            answerStatusReason,
            assistantResponseStreamed,
        };
    }
}
