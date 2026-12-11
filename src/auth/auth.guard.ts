import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AuthService } from './auth.service';

export const WithoutHubSession = () => SetMetadata('withoutHubSession', true);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.auth.config.mode === 'local' || this.reflector.getAllAndOverride<boolean>(
      'withoutHubSession', [context.getHandler(), context.getClass()],
    )) return true;

    const http = context.switchToHttp();
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');
    const request = http.getRequest<IncomingMessage>();
    if (request.method !== 'GET' && request.method !== 'HEAD') this.auth.assertOrigin(request);
    if (!await this.auth.hasSession(request)) throw new UnauthorizedException('Entre no Cypress Hub.');
    return true;
  }
}
