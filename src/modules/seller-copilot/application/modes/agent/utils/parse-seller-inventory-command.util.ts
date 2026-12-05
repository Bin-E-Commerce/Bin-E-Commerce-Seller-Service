// Phân tích phép thay đổi và lượng tồn từ câu tự nhiên, tách khỏi I/O của inventory service để test độc lập.
import type { SellerInventoryCommand } from '@/modules/seller-copilot/application/modes/agent/types/seller-inventory-command.types';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

const INVENTORY_UNIT_SUFFIX =
    /(?:\s+(?:san\s+pham|sp|don\s+vi|dv|cai|chiec|mon(?:\s+hang)?|nhe|nha|di))+[.!?]*$/iu;

// Chuẩn hóa phần cuối câu rồi xác định phép đặt hoặc cộng/trừ số nguyên trước khi tách tên/SKU.
// Mức đích tuyệt đối được ưu tiên để “tăng ... lên N” không bị hiểu thành cộng thêm N.
// Giữ vị trí trong câu gốc để bỏ đúng lượng cần đổi và giữ số thuộc SKU hoặc tên biến thể.
export function parseSellerInventoryCommand(
    message: string,
): SellerInventoryCommand | null {
    // Bỏ đơn vị và dấu kết câu ở cuối trước khi bắt số. Dấu chấm/phẩy bên trong số vẫn phải qua kiểm tra số nguyên.
    const normalized = message.normalize('NFC').trim().replace(/\s+/gu, ' ');
    const normalizedCommand = normalizeSellerCommandText(normalized);
    const commandText = normalizedCommand
        .replace(INVENTORY_UNIT_SUFFIX, '')
        .replace(/[.!?]+$/u, '')
        .trimEnd();
    // Bộ chuẩn hóa giữ độ dài ký tự sau NFC nên chỉ số regex vẫn trỏ đúng đoạn trong câu gốc có dấu.
    const commandSource = normalized.slice(0, commandText.length);
    const increaseMatch = commandText.match(
        /(?:^|\s)(?:tang|cong)\s+(?:them\s+)?(\d+)(?![\d.,])/iu,
    );
    const decreaseMatch = commandText.match(
        /(?:^|\s)(?:giam\s+(?:(?:bot|them)\s+)?|tru\s+(?:di\s+)?)(\d+)(?![\d.,])/iu,
    );
    const explicitSetMatch = commandText.match(
        /(?:^|\s)(?:dat|cap\s+nhat|chinh|dua)(?=\s).*?(?:len|ve|thanh|con|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    const targetMatch = commandText.match(
        /(?:^|\s)(?:len|ve|thanh|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    const increaseToMatch = commandText.match(
        /(?:^|\s)tang\s+.*?\s+len\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );

    // Ưu tiên đích tuyệt đối trước phép cộng/trừ để không diễn giải “tăng ... lên 7” thành cộng thêm 7.
    const operationMatch =
        explicitSetMatch ??
        targetMatch ??
        decreaseMatch ??
        increaseToMatch ??
        increaseMatch;
    const quantity = Number(operationMatch?.[1]);
    if (!Number.isSafeInteger(quantity) || quantity < 0) return null;

    // Chuyển động từ khớp thành phép toán; target tuyệt đối luôn thắng động từ “tăng” đứng trước nó.
    const operation =
        explicitSetMatch || targetMatch || increaseToMatch
            ? 'set'
            : decreaseMatch
              ? 'decrease'
              : increaseMatch
                ? 'increase'
                : null;
    if (!operation || !operationMatch) return null;

    // Chỉ xóa token số lượng đã bắt khỏi câu gốc; số trong SKU/tên sản phẩm vẫn còn để tìm đúng biến thể.
    const quantityIndex = operationMatch.index ?? -1;
    const quantityToken = operationMatch[1] ?? '';
    const quantityStart =
        quantityIndex + operationMatch[0].lastIndexOf(quantityToken);
    const withoutQuantity =
        quantityStart >= 0
            ? `${commandSource.slice(0, quantityStart)} ${commandSource.slice(quantityStart + quantityToken.length)}`
            : commandSource;
    const commandWords = new Set([
        'tồn',
        'kho',
        'khả',
        'dụng',
        'số',
        'lượng',
        'sản',
        'phẩm',
        'đơn',
        'vị',
        'variant',
        'sku',
        'cập',
        'nhật',
        'chỉnh',
        'đổi',
        'đưa',
        'đặt',
        'tăng',
        'giảm',
        'cộng',
        'thêm',
        'bớt',
        'trừ',
        'lên',
        'về',
        'thành',
        'còn',
        'xuống',
        'bằng',
        'hãy',
        'giúp',
        'mình',
        'tôi',
        'của',
        'nhé',
        'nha',
        'đi',
        'này',
    ]);
    const normalizedCommandWords = new Set(
        [...commandWords].map(normalizeSellerCommandText),
    );
    const productQuery = withoutQuantity
        .replace(/@bingpt/giu, ' ')
        .replace(/^@(?:tồn-kho|ton-kho)\s*/iu, ' ')
        // Dòng insight có thể lặp tồn cũ “còn N”; xóa con số trạng thái, không xóa số định danh SKU.
        .replace(/\b(?:còn|con)\s+\d+\b/giu, ' ')
        .replace(/[.,!?;:()[\]{}"“”'’]/gu, ' ')
        .split(/\s+/u)
        .filter(
            (word) =>
                !normalizedCommandWords.has(normalizeSellerCommandText(word)),
        )
        .join(' ')
        .trim();

    return { productQuery, operation, quantity };
}
