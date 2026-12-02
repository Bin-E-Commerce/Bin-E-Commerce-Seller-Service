// Dùng cùng cú pháp tiền VND cho lệnh xả hàng và câu trả lời riêng về giá sàn.
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

// Thu cả cụm chữ số qua dấu cách ngang; chuỗi nhóm sai vẫn được đưa tới bước kiểm tra thay vì lấy riêng tiền tố.
const FLOOR_AMOUNT = String.raw`(\d+(?:[.,]\d+)*(?:[\p{Zs}\t]+\d+(?:[.,]\d+)*)*)[\p{Zs}\t]*(dong|vnd|nghin|ngan|trieu|tr|d|k)?(?:[\p{Zs}\t]*(?:dong|d))?`;
const FLOOR_LABEL = String.raw`gia[\p{Zs}\t]*san(?:[\p{Zs}\t]+la)?[\p{Zs}\t]*[:=]?[\p{Zs}\t]*`;

export const SELLER_CLEARANCE_FLOOR_PATTERN = new RegExp(
    String.raw`(?:${FLOOR_LABEL}|khong\s*(?:duoc\s*)?(?:thap\s*hon|duoi)\s*)${FLOOR_AMOUNT}(?![\p{Zs}\t]*(?:[.,][\p{Zs}\t]*)?\d)(?=$|[\s.!?;,:])`,
    'giu',
);

const FLOOR_ONLY_REPLY = new RegExp(
    String.raw`^${FLOOR_LABEL}${FLOOR_AMOUNT}(?:[\p{Zs}\t]+(?:nha|nhe|a))?[.!?]*$`,
    'iu',
);

// Chỉ nhận câu trả lời trọn vẹn về giá sàn để luồng tiếp nối không nuốt yêu cầu đọc hoặc thao tác khác.
export function isSellerClearanceFloorReply(message: string): boolean {
    return FLOOR_ONLY_REPLY.test(normalizeSellerCommandText(message.trim()));
}
