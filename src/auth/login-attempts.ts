import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

const windowMs = 5 * 60_000;
const maxAccounts = 10_000;
const maxAttempts = 10;

@Injectable()
export class LoginAttempts {
  private readonly accounts = new Map<string, { count: number; until: number }>();
  private nextCleanup = 0;

  consume(email: string): void {
    const now = Date.now();
    if (now >= this.nextCleanup) {
      for (const [key, attempt] of this.accounts) {
        if (attempt.until <= now) this.accounts.delete(key);
      }
      this.nextCleanup = now + 60_000;
    }

    const key = createHash('sha256').update(email.toLowerCase()).digest('hex');
    const attempt = this.accounts.get(key);
    if (attempt && attempt.until > now) {
      if (attempt.count >= maxAttempts) this.reject();
      attempt.count++;
      return;
    }
    if (!attempt && this.accounts.size >= maxAccounts) this.reject();
    this.accounts.set(key, { count: 1, until: now + windowMs });
  }

  private reject(): never {
    throw new HttpException('Muitas tentativas de login. Aguarde alguns minutos.', HttpStatus.TOO_MANY_REQUESTS);
  }
}
