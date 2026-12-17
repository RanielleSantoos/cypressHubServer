import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AuthConfig } from './auth-config';
import { EvologAuthenticator } from './evolog-authenticator';
import { LoginAttempts } from './login-attempts';
import { OracleSessionStore } from './oracle-session-store';
import { SessionStore } from './session-store';

const sessionSeconds = 8 * 60 * 60;

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    readonly config: AuthConfig,
    private readonly sessions: SessionStore,
    private readonly evolog: EvologAuthenticator,
    private readonly attempts: LoginAttempts,
  ) {}

  assertOrigin(request: IncomingMessage): void {
    if (request.headers.origin !== this.config.origin) throw new ForbiddenException('Origem inválida.');
  }

  async hasSession(request: IncomingMessage & { evologUserId?: string }): Promise<boolean> {
    const hash = this.cookieHash(request);
    if (!hash) return false;
    if (this.sessions instanceof OracleSessionStore) {
      request.evologUserId = await this.sessions.userId(hash, new Date());
      return Boolean(request.evologUserId);
    }
    return this.sessions.has(hash, new Date());
  }

  async login(request: IncomingMessage, email: string, password: string): Promise<string> {
    this.attempts.consume(email);
    const userId = await this.evolog.verify(email, password);
    if (!userId) throw new UnauthorizedException('Credenciais inválidas ou acesso ao Hub não autorizado.');

    const now = new Date();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + sessionSeconds * 1000);
    const priorHash = this.cookieHash(request);
    await this.sessions.replace({ tokenHash: tokenHash(token), evologUserId: userId, expiresAt }, now, priorHash);
    return this.serializeCookie(token, sessionSeconds);
  }

  async logout(request: IncomingMessage): Promise<string> {
    const hash = this.cookieHash(request);
    if (hash) await this.sessions.remove(hash);
    return this.serializeCookie('', 0);
  }

  private cookieHash(request: IncomingMessage): string | undefined {
    const prefix = this.config.cookieName + '=';
    const token = request.headers.cookie?.split(';').map(cookie => cookie.trim())
      .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return tokenHash(token);
    return undefined;
  }

  private serializeCookie(token: string, maxAge: number): string {
    const secure = this.config.secure ? '; Secure' : '';
    return `${this.config.cookieName}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict${secure}`;
  }
}
