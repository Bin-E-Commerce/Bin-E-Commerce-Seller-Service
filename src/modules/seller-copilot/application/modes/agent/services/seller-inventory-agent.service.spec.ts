// Kiểm tra parse, khớp đối tượng và proposal của agent tồn kho mà không gọi Product Service hoặc database thật.
import type { SellerInventoryAgentClient } from '@/modules/seller-copilot/application/modes/agent/clients/seller-inventory-agent.client';
import type { SellerCopilotRepositoryPort } from '@/modules/seller-copilot/application/conversation/ports/seller-copilot-repository.port';
import { SellerInventoryAgentService } from '@/modules/seller-copilot/application/modes/agent/services/seller-inventory-agent.service';
import { resolveTrailingInventoryPreview } from '@/modules/seller-copilot/application/modes/agent/utils/parse-seller-inventory-command.util';

describe('SellerInventoryAgentService', () => {
    const candidate = {
        productId: 'product-1',
        productName: 'Áo BinGPT 2026',
        variantId: 'variant-1',
        variantName: 'Đỏ / M',
        sku: 'BG-26-RED-M',
        sellerSku: 'SHOP-26-M',
        available: 8,
        reserved: 2,
    };
    let client: { search: jest.Mock };
    let repository: { createActionProposal: jest.Mock };
    let target: SellerInventoryAgentService;

    // Tạo dependency giả cho mỗi case để test đảm bảo agent chỉ tạo proposal, không tự ghi tồn.
    beforeEach(() => {
        client = { search: jest.fn().mockResolvedValue([candidate]) };
        repository = {
            createActionProposal: jest
                .fn()
                .mockImplementation(async (input) => ({
                    id: 'proposal-1',
                    ...input,
                    status: 'pending',
                })),
        };
        target = new SellerInventoryAgentService(
            client as unknown as SellerInventoryAgentClient,
            repository as unknown as SellerCopilotRepositoryPort,
        );
    });

    // Cụm chờ xác nhận và vị trí đặt SKU không làm mất số đích, số tăng hoặc ý muốn đặt tồn 0.
    it.each([
        ['Đặt tồn SKU BG-26-RED-M thành 15 sản phẩm, cho xem trước.', 15],
        ['Tăng SKU BG-26-RED-M thêm 1.', 9],
        ['Trừ đi 2 của SKU BG-26-RED-M.', 6],
        ['Đặt tồn của SKU BG-26-RED-M về 10, để tôi xác nhận sau.', 10],
        ['Cho xem trước mức 0 của SKU BG-26-RED-M, chưa cập nhật.', 0],
        ['Cập nhật SKU BG-26-RED-M về 3 theo xác nhận của tôi.', 3],
    ])(
        'previews the requested quantity for %s',
        async (message, nextAvailable) => {
            // Arrange
            const input = {
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message,
            };

            // Act
            const result = await target.prepare(input);

            // Assert
            expect(client.search).toHaveBeenCalledWith('shop-1', candidate.sku);
            expect(result).toMatchObject({
                kind: 'proposal',
                payload: {
                    variantId: candidate.variantId,
                    expectedAvailable: 8,
                    nextAvailable,
                },
            });
            expect(repository.createActionProposal).toHaveBeenCalledTimes(1);
        },
    );

    // Tên phân loại đứng trước hoặc sau tên mặt hàng vẫn khóa cùng một biến thể thật.
    it.each([
        'Đặt tồn khả dụng cho phân loại M của Áo BinGPT 2026 thành 12.',
        'Cho xem trước với sản phẩm Áo BinGPT 2026, biến thể M, đặt tồn thành 12 chiếc.',
    ])(
        'uses the product name and variant independently for %s',
        async (message) => {
            // Arrange
            client.search.mockResolvedValue([
                { ...candidate, variantName: 'M' },
            ]);

            // Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message,
            });

            // Assert
            expect(client.search).toHaveBeenCalledWith(
                'shop-1',
                candidate.productName,
            );
            expect(result).toMatchObject({
                kind: 'proposal',
                payload: { variantId: candidate.variantId, nextAvailable: 12 },
            });
        },
    );

    // Tồn gốc trong câu có thêm “số không đúng” vẫn là điều kiện phải kiểm tra trước khi ghi đề xuất.
    it('rejects a stale starting value even when the seller adds wording before the quantity', async () => {
        // Arrange
        const message = 'Giảm cho SKU BG-26-RED-M từ số không đúng 7 xuống 1.';

        // Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message,
        });

        // Assert
        expect(result).toMatchObject({
            kind: 'clarification',
            message: expect.stringContaining('khác mức 7'),
        });
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });

    // Câu đọc kèm preview phải giữ SKU và mức đích của chính vế ghi; không đọc số ngày thành số tồn.
    it.each([
        [
            'Cho xem doanh thu 7 ngày, đồng thời xem trước đặt tồn SKU BG-26-RED-M thành 12.',
            12,
        ],
        ['Đếm đơn hủy 30 ngày và tạo preview đặt tồn SKU BG-26-RED-M về 8.', 8],
        [
            'Cho tôi số sản phẩm còn hàng rồi đặt tồn SKU BG-26-RED-M thành 14 bằng preview.',
            14,
        ],
    ])(
        'keeps the inventory clause separate for %s',
        async (question, nextAvailable) => {
            // Arrange
            const message = resolveTrailingInventoryPreview(question) ?? '';

            // Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message,
            });

            // Assert
            expect(client.search).toHaveBeenCalledWith('shop-1', candidate.sku);
            expect(result).toMatchObject({
                kind: 'proposal',
                payload: { nextAvailable },
            });
        },
    );

    // Câu đặt số tồn giữ SKU có số trong truy vấn, nhưng chỉ dùng số sau “thành” làm số lượng mới.
    it('creates a set proposal without stripping digits from the SKU', async () => {
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@BinGPT đặt tồn áo BinGPT 2026 SKU BG-26-RED-M thành 15',
        });

        expect(client.search).toHaveBeenCalledWith(
            'shop-1',
            expect.stringContaining('BG-26-RED-M'),
        );
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                expectedAvailable: 8,
                nextAvailable: 15,
            },
        });
        expect(repository.createActionProposal).toHaveBeenCalledTimes(1);
    });

    // Lượng đích ở đầu câu được tách khỏi tên có số; biến thể yêu cầu phải khớp ngay cả khi tìm kiếm trả đúng một kết quả.
    it.each(['S', 'L'])(
        'requires an exact named variant for a leading target quantity (%s)',
        async (size) => {
            // Arrange
            client.search.mockResolvedValue([
                { ...candidate, variantName: 'Size S' },
            ]);

            // Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message: `Tạo đề xuất đặt tồn khả dụng thành 20 cái cho sản phẩm Áo BinGPT 2026, phân loại size ${size}.`,
            });

            // Assert
            expect(client.search).toHaveBeenCalledWith(
                'shop-1',
                'Áo BinGPT 2026',
            );
            expect(result).toMatchObject(
                size === 'S'
                    ? {
                          kind: 'proposal',
                          payload: {
                              variantId: 'variant-1',
                              nextAvailable: 20,
                          },
                      }
                    : { kind: 'clarification' },
            );
            expect(repository.createActionProposal).toHaveBeenCalledTimes(
                size === 'S' ? 1 : 0,
            );
        },
    );

    // Số âm, số lẻ hoặc vượt miền số nguyên đều phải dừng trước lookup và trước khi lưu preview.
    it.each(['-1', '2,5', '2.5', '2147483648'])(
        'rejects an invalid leading stock target (%s)',
        async (quantity) => {
            // Arrange
            const message = `Đặt tồn khả dụng thành ${quantity} cái cho sản phẩm Áo BinGPT 2026, phân loại M.`;

            // Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message,
            });

            // Assert
            expect(result.kind).toBe('clarification');
            expect(client.search).not.toHaveBeenCalled();
            expect(repository.createActionProposal).not.toHaveBeenCalled();
        },
    );

    // Kết quả gần đúng cùng tên biến thể không được thay cho sản phẩm đã nêu.
    it('rejects a fuzzy product hit even if its variant name exactly matches', async () => {
        // Arrange
        client.search.mockResolvedValue([
            { ...candidate, productName: 'Áo BinGPT 2025', variantName: 'M' },
        ]);

        // Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message:
                'Đặt tồn khả dụng thành 0 cái cho sản phẩm Áo BinGPT 2026, phân loại M.',
        });

        // Assert
        expect(result.kind).toBe('clarification');
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });

    // Mức tồn 0 hợp lệ; preview phải giữ nguyên số 0 nếu đúng sản phẩm và biến thể.
    it('previews zero stock on the exact named target', async () => {
        // Arrange
        client.search.mockResolvedValue([{ ...candidate, variantName: 'M' }]);

        // Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message:
                'Đặt tồn khả dụng thành 0 cái cho sản phẩm Áo BinGPT 2026, phân loại M.',
        });

        // Assert
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                variantId: 'variant-1',
                expectedAvailable: 8,
                nextAvailable: 0,
            },
        });
        expect(repository.createActionProposal).toHaveBeenCalledTimes(1);
    });

    // Product Service cần nhận đúng mã SKU để không tìm thêm động từ “đổi” trong catalog.
    it('should search by SKU alone when setting stock with “đổi SKU”', async () => {
        // Arrange
        const sku = 'BIN-9FA7AC87-5CB9039E34DC';
        client.search.mockResolvedValue([
            { ...candidate, sku, sellerSku: null, available: 28 },
        ]);

        // Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: `@tồn-kho đổi SKU ${sku} lên 50`,
        });

        // Assert
        expect(client.search).toHaveBeenCalledWith('shop-1', sku);
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                variantId: 'variant-1',
                expectedAvailable: 28,
                nextAvailable: 50,
            },
        });
    });

    // Hai lệnh trong chat có cùng mức gốc và đích; truy vấn chỉ chứa SKU để Product Service tìm đúng biến thể.
    it.each(['tăng', 'đổi'])(
        'should preview the stock change from 5 to 10 with “%s”',
        async (verb) => {
            // Arrange
            const sku = 'BIN-9FA7AC87-BD91185A6B6D';
            client.search.mockResolvedValue([
                { ...candidate, sku, available: 5 },
            ]);

            // Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message: `@tồn-kho ${verb} tồn kho sản phẩm SKU ${sku} từ 5 thành 10`,
            });

            // Assert
            expect(client.search).toHaveBeenCalledWith('shop-1', sku);
            expect(result).toMatchObject({
                kind: 'proposal',
                payload: {
                    variantId: 'variant-1',
                    expectedAvailable: 5,
                    nextAvailable: 10,
                },
            });
            expect(repository.createActionProposal).toHaveBeenCalledTimes(1);
        },
    );

    // Tồn gốc seller vừa nêu có thể đã thay đổi; trả số hiện tại mà không lưu preview dựa trên trạng thái cũ.
    it('should report a stale starting quantity instead of saving a proposal', async () => {
        // Arrange / Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@tồn-kho đổi tồn kho SKU BG-26-RED-M từ 5 thành 10',
        });

        // Assert
        expect(client.search).toHaveBeenCalledWith('shop-1', 'BG-26-RED-M');
        expect(result).toMatchObject({
            kind: 'clarification',
            message: expect.stringContaining('là 8, khác mức 5'),
        });
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });

    // Đề xuất ghi không được dùng SKU gần giống khi Product Service chỉ trả một kết quả tìm gần đúng.
    it('should reject a sole search result with a different SKU', async () => {
        // Arrange / Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@tồn-kho đổi tồn kho SKU BG-26-RED từ 8 thành 10',
        });

        // Assert
        expect(client.search).toHaveBeenCalledWith('shop-1', 'BG-26-RED');
        expect(result.kind).toBe('clarification');
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });

    // Tồn gốc âm/lẻ và mức đích không hợp lệ phải bị từ chối trước lookup, kể cả khi câu có từ “tăng thêm”.
    it.each(['từ -5 thành 10', 'từ 5,5 thành 10', 'từ 5 thành -10'])(
        'should reject an invalid stock transition %s',
        async (transition) => {
            // Arrange / Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message: `@tồn-kho tăng thêm 2 SKU BG-26-RED-M ${transition}`,
            });

            // Assert
            expect(result.kind).toBe('clarification');
            expect(client.search).not.toHaveBeenCalled();
            expect(repository.createActionProposal).not.toHaveBeenCalled();
        },
    );

    // Chọn một biến thể rồi nói “lên N” phải giữ SKU, bỏ tồn cũ khỏi query và chỉ đặt đúng target đó.
    it('sets the requested target stock for a selected SKU without searching its old stock value', async () => {
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message:
                '@tồn-kho Áo BinGPT 2026 — Đỏ / M (SKU SHOP-26-M, còn 8) lên 20',
        });

        expect(client.search).toHaveBeenCalledWith(
            'shop-1',
            expect.stringContaining('SHOP-26-M'),
        );
        expect(client.search).not.toHaveBeenCalledWith(
            'shop-1',
            expect.stringContaining('8'),
        );
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                productId: 'product-1',
                variantId: 'variant-1',
                expectedAvailable: 8,
                nextAvailable: 20,
            },
        });
        expect(repository.createActionProposal).toHaveBeenCalledTimes(1);
    });

    // “Tăng ... lên N sản phẩm” biểu thị mức tồn cuối cùng, không phải cộng thêm N; hậu tố đơn vị không làm mất lệnh.
    it('parses a target quantity followed by the product unit', async () => {
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message:
                '@tồn-kho Áo BinGPT 2026 SKU BG-26-RED-M tăng tồn kho lên 7 sản phẩm',
        });

        expect(result).toMatchObject({
            kind: 'proposal',
            payload: { expectedAvailable: 8, nextAvailable: 7 },
        });
        expect(client.search).toHaveBeenCalledWith(
            'shop-1',
            expect.stringContaining('BG-26-RED-M'),
        );
    });

    // Dấu chấm kết câu không phải phần thập phân; định danh SKU và giá trị đích vẫn phải giữ nguyên.
    it('should prepare an exact stock target ending in a period', async () => {
        // Arrange / Act
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: 'Đặt tồn khả dụng của SKU BG-26-RED-M thành 25.',
        });

        // Assert
        expect(client.search).toHaveBeenCalledWith('shop-1', 'BG-26-RED-M');
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                variantId: 'variant-1',
                expectedAvailable: 8,
                nextAvailable: 25,
            },
        });
    });

    // Dấu chấm/phẩy nằm giữa chữ số không được biến số lượng lẻ thành số nguyên để tạo preview.
    it.each(['25.5.', '25,5.'])(
        'should reject a fractional target %s',
        async (quantity) => {
            // Arrange / Act
            const result = await target.prepare({
                ownerUserId: 'owner-1',
                shopId: 'shop-1',
                conversationId: 'conversation-1',
                message: `Đặt tồn khả dụng của SKU BG-26-RED-M thành ${quantity}`,
            });

            // Assert
            expect(result.kind).toBe('clarification');
            expect(client.search).not.toHaveBeenCalled();
            expect(repository.createActionProposal).not.toHaveBeenCalled();
        },
    );

    // Lệnh dùng đại từ phải tìm bằng SKU của insight và so khớp cả productId/variantId trước khi dựng proposal.
    it('resolves a pronoun to the exact variant supplied by the trusted session insight', async () => {
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message:
                '@tồn-kho hãy tăng tồn kho của sản phẩm này lên 7 sản phẩm',
            target: {
                productId: 'product-1',
                productName: 'Áo BinGPT 2026',
                variantId: 'variant-1',
                variantName: 'Đỏ / M',
                sku: 'BG-26-RED-M',
                sellerSku: 'SHOP-26-M',
            },
        });

        expect(client.search).toHaveBeenCalledWith('shop-1', 'SHOP-26-M');
        expect(result).toMatchObject({
            kind: 'proposal',
            payload: {
                productId: 'product-1',
                variantId: 'variant-1',
                expectedAvailable: 8,
                nextAvailable: 7,
            },
        });
    });

    // Nếu kết quả tìm bằng SKU không còn đúng ID insight thì không được chuyển sang một biến thể gần giống.
    it('rejects a trusted target that no longer matches the current catalog result', async () => {
        client.search.mockResolvedValue([
            { ...candidate, variantId: 'different-variant' },
        ]);

        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@tồn-kho tăng tồn kho của sản phẩm này lên 7 sản phẩm',
            target: {
                productId: 'product-1',
                productName: 'Áo BinGPT 2026',
                variantId: 'variant-1',
                variantName: 'Đỏ / M',
                sku: 'BG-26-RED-M',
                sellerSku: 'SHOP-26-M',
            },
        });

        expect(result.kind).toBe('clarification');
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });

    // “Tăng thêm” là phép cộng; không cho phép viết nhầm thành con số tuyệt đối.
    it('treats “tăng thêm” as an increment', async () => {
        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@BinGPT tăng thêm 5 áo BinGPT 2026 SKU BG-26-RED-M',
        });

        expect(result).toMatchObject({
            kind: 'proposal',
            payload: { expectedAvailable: 8, nextAvailable: 13 },
        });
    });

    // Tên không đủ phân biệt nhiều kết quả phải hỏi seller chọn variant; không lưu proposal mơ hồ.
    it('asks the seller to choose when product variants are ambiguous', async () => {
        client.search.mockResolvedValue([
            candidate,
            { ...candidate, variantId: 'variant-2' },
        ]);

        const result = await target.prepare({
            ownerUserId: 'owner-1',
            shopId: 'shop-1',
            conversationId: 'conversation-1',
            message: '@BinGPT đặt tồn áo BinGPT 2026 thành 15',
        });

        expect(result.kind).toBe('clarification');
        expect(repository.createActionProposal).not.toHaveBeenCalled();
    });
});
