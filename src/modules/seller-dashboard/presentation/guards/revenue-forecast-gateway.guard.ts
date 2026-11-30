// Chỉ tin header danh tính của Gateway sau khi xác thực yêu cầu tại Seller Service.

import { timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

// Kiểm tra service token trước khi controller đọc ownerUserId được Gateway gắn.
@Injectable()
export class RevenueForecastGatewayGuard implements CanActivate {
    private readonly expected: Buffer;

    // Convert secret một lần để việc so sánh luôn dùng cùng encoding.
    constructor(config: ConfigService) {
        this.expected = Buffer.from(
            config.get<string>('INTERNAL_SERVICE_TOKEN', ''),
        );
    }

    // Header tự khai từ browser hoặc request gọi thẳng Seller không đủ để truy cập shop khác.
    canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest<Request>();
        const supplied = request.headers['x-internal-service-token'];
        const token = Buffer.from(typeof supplied === 'string' ? supplied : '');
        if (
            this.expected.length === 0 ||
            token.length !== this.expected.length ||
            !timingSafeEqual(token, this.expected)
        ) {
            throw new UnauthorizedException('Invalid internal service token.');
        }
        return true;
    }
}
