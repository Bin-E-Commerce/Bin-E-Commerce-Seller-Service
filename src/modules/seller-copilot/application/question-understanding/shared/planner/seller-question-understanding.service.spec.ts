// Kiểm tra phân loại theo mode và bảo đảm câu gợi ý Agent chỉ tạo plan hợp lệ trong phạm vi registry.
import { Test, TestingModule } from '@nestjs/testing';
import {
    SELLER_QUESTION_CAPABILITY_REGISTRY,
    type SellerQuestionCapabilityRegistry,
} from '@/modules/seller-copilot/application/question-understanding/shared/registry/seller-question-capability-registry.types';
import { validateSellerQuestionCapabilityRegistry } from '@/modules/seller-copilot/application/question-understanding/shared/registry/seller-question-capability-registry.util';
import {
    SELLER_QUESTION_PLANNER,
    type SellerQuestionPlannerPort,
} from '@/modules/seller-copilot/application/question-understanding/shared/planner/contracts/seller-question-planner.port';
import { SellerQuestionUnderstandingService } from '@/modules/seller-copilot/application/question-understanding/shared/planner/seller-question-understanding.service';
import type { SellerQuestionPlan } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('SellerQuestionUnderstandingService', () => {
    let target: SellerQuestionUnderstandingService;
    let module: TestingModule;
    let registry: SellerQuestionCapabilityRegistry;
    let mockPlanner: jest.Mocked<SellerQuestionPlannerPort>;

    beforeEach(async () => {
        // Arrange: dependency AI được thay bằng mock để unit test không gọi mạng hoặc tiêu tốn token.
        registry = validateSellerQuestionCapabilityRegistry(
            JSON.parse(
                readFileSync(
                    resolve(
                        process.cwd(),
                        'data/seller-knowledge/capability-registry.json',
                    ),
                    'utf8',
                ),
            ) as unknown,
        );
        mockPlanner = {
            classify: jest.fn(),
        };
        module = await Test.createTestingModule({
            providers: [
                SellerQuestionUnderstandingService,
                { provide: SELLER_QUESTION_PLANNER, useValue: mockPlanner },
                {
                    provide: SELLER_QUESTION_CAPABILITY_REGISTRY,
                    useValue: {
                        getActiveRegistry: jest
                            .fn()
                            .mockResolvedValue(registry),
                    },
                },
            ],
        }).compile();
        target = module.get(SellerQuestionUnderstandingService);
    });

    afterEach(async () => {
        // Dọn provider test module và mock giữa các ca để kết quả độc lập.
        await module.close();
        jest.clearAllMocks();
    });

    // Câu ghép hai KPI không được rơi vào nhánh đếm đơn đơn lẻ hoặc lấy doanh thu theo nhầm kỳ.
    it('keeps sales and completed-order counts in their distinct periods', async () => {
        // Arrange
        const question =
            'Doanh thu 30 ngày và số đơn hoàn tất 7 ngày là bao nhiêu?';

        // Act
        const result = await target.understand({
            question,
            interactionMode: 'shop_data',
        });

        // Assert
        expect(result.tasks).toEqual([
            expect.objectContaining({
                domain: 'seller-revenue',
                resolvedQuestion: 'Doanh thu 30 ngày qua',
                shopDataIntent: 'revenue_total',
            }),
            expect.objectContaining({
                domain: 'seller-orders',
                resolvedQuestion: 'Số đơn hoàn tất 7 ngày qua',
                shopDataIntent: 'completed_orders',
            }),
        ]);
        expect(mockPlanner.classify).not.toHaveBeenCalled();
    });

    // Chủ đề giao thất bại và câu nối về tồn giữ chỗ phải dùng đúng miền tài liệu dù cùng có từ “hủy”.
    it.each([
        {
            question: 'Giao hàng thất bại đã được xem là hủy đơn chưa?',
            previous: undefined,
            domain: 'order-status',
            relation: 'NEW_TOPIC',
        },
        {
            question: 'Nếu hủy đơn thì phần đó đi đâu?',
            previous:
                'Biến thể đang giữ chỗ cho checkout. Tồn khả dụng thay đổi thế nào?',
            domain: 'product-content',
            relation: 'FOLLOW_UP',
        },
        {
            question:
                'Đơn đã giao nhưng người mua chưa xác nhận có được tính doanh thu không?',
            previous: undefined,
            domain: 'fees-settlement',
            relation: 'NEW_TOPIC',
        },
        {
            question: 'Lúc đó đã có tiền hoàn chưa?',
            previous: 'Khi shop chấp thuận trả hàng thì tới trạng thái nào?',
            domain: 'returns-refunds',
            relation: 'FOLLOW_UP',
        },
        {
            question:
                'Shop có được hủy đơn khi vận đơn ở PICKUP_ASSIGNED không?',
            previous: undefined,
            domain: 'order-processing',
            relation: 'NEW_TOPIC',
        },
        {
            question:
                'Người mua báo có vấn đề sau giao, hai trường trạng thái đổi ra sao?',
            previous: undefined,
            domain: 'order-status',
            relation: 'NEW_TOPIC',
        },
        {
            question: 'Tôi xem lịch sử rút tiền ở đâu?',
            previous: undefined,
            domain: 'fees-settlement',
            relation: 'NEW_TOPIC',
        },
        {
            question: 'Thay đổi tài khoản nhận tiền cần admin duyệt không?',
            previous: undefined,
            domain: 'seller-center-troubleshooting',
            relation: 'NEW_TOPIC',
        },
        {
            question: 'Tồn kho hiển thị null nghĩa là 0 hay chưa có số liệu?',
            previous: undefined,
            domain: 'product-content',
            relation: 'NEW_TOPIC',
        },
    ])(
        'grounds the policy question in $domain',
        async ({ question, previous, domain, relation }) => {
            // Arrange
            const history = previous
                ? [{ role: 'user' as const, content: previous }]
                : [];

            // Act
            const plan = await target.understand({
                question,
                history,
                interactionMode: 'knowledge',
            });

            // Assert
            expect(plan).toMatchObject({
                status: 'READY',
                contextRelation: relation,
                tasks: [
                    {
                        domain,
                        requestType: 'READ_QUERY',
                        resolvedQuestion: expect.stringContaining(question),
                    },
                ],
            });
            expect(mockPlanner.classify).not.toHaveBeenCalled();
        },
    );

    // Đếm trạng thái đơn giản giữ nguyên câu hỏi để bộ đọc downstream lấy đúng kỳ và không tự đổi sang danh sách.
    it.each([
        [
            'Shop có bao nhiêu đơn đã hoàn tất trong 7 ngày gần nhất?',
            'completed_orders',
        ],
        ['Có bao nhiêu đơn đã hủy tháng 11?', 'order_status_count'],
        ['Có bao nhiêu đơn đã giao trong 30 ngày qua?', 'order_status_count'],
    ])('recognizes a count for %s', async (question, intent) => {
        // Arrange / Act
        const plan = await target.understand({
            question,
            interactionMode: 'shop_data',
        });

        // Assert
        expect(plan).toMatchObject({
            status: 'READY',
            tasks: [
                {
                    domain: 'seller-orders',
                    requestType: 'READ_QUERY',
                    shopDataIntent: intent,
                    resolvedQuestion: question,
                },
            ],
        });
        expect(mockPlanner.classify).not.toHaveBeenCalled();
    });

    // Câu ngoài các nhánh chắc chắn vẫn được planner phân loại và validator kiểm tra.
    it('should return a validated plan after exactly one planner request', async () => {
        // Arrange
        mockPlanner.classify.mockResolvedValue({
            kind: 'success',
            response: {
                status: 'READY',
                contextRelation: 'NEW_TOPIC',
                tasks: [
                    {
                        requestType: 'READ_QUERY',
                        domain: 'restricted-products',
                        resolvedQuestion: 'Những sản phẩm nào bị hạn chế bán?',
                    },
                ],
                clarificationQuestion: null,
            },
        });

        // Act
        const result = await target.understand({
            question: 'Có mặt hàng nào không được bán không?',
        });

        // Assert
        expect(result.status).toBe('READY');
        expect(mockPlanner.classify).toHaveBeenCalledTimes(1);
        expect(mockPlanner.classify).toHaveBeenCalledWith(
            expect.objectContaining({
                question: 'Có mặt hàng nào không được bán không?',
            }),
        );
    });

    it('should distinguish missing AI configuration from an unclear user question', async () => {
        // Arrange
        mockPlanner.classify.mockResolvedValue({
            kind: 'failure',
            reason: 'AI_NOT_CONFIGURED',
        });

        // Act
        const result = await target.understand({ question: 'Bạn ơi' });

        // Assert
        expect(result).toEqual<SellerQuestionPlan>({
            status: 'PLANNER_UNAVAILABLE',
            contextRelation: 'NEW_TOPIC',
            tasks: [],
            clarificationQuestion: null,
            failureReason: 'AI_NOT_CONFIGURED',
        });
    });

    it('should not call the model for an empty question', async () => {
        // Arrange, Act
        const result = await target.understand({ question: '   ' });

        // Assert
        expect(result.status).toBe('NEEDS_CLARIFICATION');
        expect(mockPlanner.classify).not.toHaveBeenCalled();
    });

    // Câu gợi ý của Agent đã có quy tắc lấy ngưỡng từ catalog, nên không cần planner đoán thêm thông số.
    it.each(['', '@tồn-kho '])(
        'should route the complete replenishment preset with prefix %j',
        async (prefix) => {
            // Arrange
            const question = `${prefix}Tạo đề xuất bổ sung hàng cho các biến thể sắp hết.`;

            // Act
            const result = await target.understand({
                question,
                interactionMode: 'agent',
            });

            // Assert
            expect(result).toEqual({
                status: 'READY',
                contextRelation: 'NEW_TOPIC',
                tasks: [
                    {
                        requestType: 'CHANGE_REQUEST',
                        domain: 'seller-products-inventory',
                        resolvedQuestion: question,
                    },
                ],
                clarificationQuestion: null,
                failureReason: null,
            });
            expect(mockPlanner.classify).not.toHaveBeenCalled();
        },
    );

    // Lệnh có đúng một SKU và mức đích giữ nguyên câu gốc, kể cả khi có tồn gốc để đối chiếu trong preview.
    it.each([
        '@tồn-kho đổi SKU BIN-9FA7AC87-5CB9039E34DC lên 50',
        '@tồn-kho tăng tồn kho sản phẩm SKU BIN-9FA7AC87-BD91185A6B6D từ 5 thành 10',
        '@tồn-kho đổi tồn kho sản phẩm SKU BIN-9FA7AC87-BD91185A6B6D từ 5 thành 10',
    ])(
        'should route stock command %j without asking the model',
        async (question) => {
            // Arrange
            // Act
            const result = await target.understand({
                question,
                interactionMode: 'agent',
            });

            // Assert
            expect(result).toMatchObject({
                status: 'READY',
                tasks: [
                    {
                        requestType: 'CHANGE_REQUEST',
                        domain: 'seller-products-inventory',
                        resolvedQuestion: question,
                    },
                ],
            });
            expect(mockPlanner.classify).not.toHaveBeenCalled();
        },
    );

    // Cùng câu ở mode chỉ đọc hoặc khi ghép với lệnh khác phải đi qua phân loại thông thường để giữ đầy đủ ý định.
    it.each([
        ['shop_data', 'Tạo đề xuất bổ sung hàng cho các biến thể sắp hết.'],
        [
            'agent',
            'Tạo đề xuất bổ sung hàng cho các biến thể sắp hết và đổi giá hai SKU.',
        ],
    ] as const)(
        'should let the planner classify %s input %s',
        async (interactionMode, question) => {
            // Arrange
            mockPlanner.classify.mockResolvedValue({
                kind: 'success',
                response: {
                    status: 'NEEDS_CLARIFICATION',
                    contextRelation: 'NEW_TOPIC',
                    tasks: [],
                    clarificationQuestion: 'Bạn muốn xử lý yêu cầu nào trước?',
                },
            });

            // Act
            const result = await target.understand({
                question,
                interactionMode,
            });

            // Assert
            expect(result.status).toBe('NEEDS_CLARIFICATION');
            expect(mockPlanner.classify).toHaveBeenCalledWith(
                expect.objectContaining({ interactionMode, question }),
            );
        },
    );

    it('should turn an invalid model plan into a typed planner failure', async () => {
        // Arrange
        mockPlanner.classify.mockResolvedValue({
            kind: 'success',
            response: {
                status: 'READY',
                tasks: [{ requestType: 'UNKNOWN' }],
            },
        });

        // Act
        const result = await target.understand({ question: 'Hỏi gì đó' });

        // Assert
        expect(result.status).toBe('PLANNER_INVALID_RESPONSE');
        expect(result.failureReason).toBe('AI_INVALID_RESPONSE');
    });
});
