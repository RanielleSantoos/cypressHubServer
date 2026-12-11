import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AuthConfig } from './auth-config';

@Injectable()
export class EvologAuthenticator {
  constructor(private readonly config: AuthConfig) {}

  async verify(email: string, password: string): Promise<string | null> {
    try {
      const response = await fetch(this.config.validatorUrl!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + this.config.validatorToken,
        },
        body: JSON.stringify({ email, password }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        return null;
      }
      if (response.status === 200) {
        const result: { userId?: unknown; authenticationComplete?: unknown; hubAccess?: unknown } | null =
          await response.json();
        if (result?.authenticationComplete !== true || result.hubAccess !== true) return null;
        if (typeof result.userId === 'string' && result.userId.trim()
          && result.userId.length <= 200 && !result.userId.includes('\0')) {
          return result.userId;
        }
      } else {
        await response.body?.cancel();
      }
    } catch {
      // A resposta externa pode conter dados sensíveis.
    }
    throw new ServiceUnavailableException('A autenticação corporativa está indisponível.');
  }
}
