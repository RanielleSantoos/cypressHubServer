import { PrismaService } from '../prisma.service';

export type Session = {
  tokenHash: string;
  evologUserId: string;
  expiresAt: Date;
};

export abstract class SessionStore {
  abstract has(tokenHash: string, now: Date): Promise<boolean>;
  abstract replace(session: Session, now: Date, previousHash?: string): Promise<void>;
  abstract remove(tokenHash: string): Promise<void>;
}

export class PostgresSessionStore implements SessionStore {
  constructor(private readonly prisma: PrismaService) {}

  async has(tokenHash: string, now: Date): Promise<boolean> {
    return (await this.prisma.hubSession.findFirst({
      where: { tokenHash, expiresAt: { gt: now } },
      select: { tokenHash: true },
    })) !== null;
  }

  async replace(session: Session, now: Date, previousHash?: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.hubSession.deleteMany({
        where: {
          OR: [{ expiresAt: { lte: now } }, ...(previousHash ? [{ tokenHash: previousHash }] : [])],
        },
      }),
      this.prisma.hubSession.create({ data: session }),
    ]);
  }

  async remove(tokenHash: string): Promise<void> {
    await this.prisma.hubSession.deleteMany({ where: { tokenHash } });
  }
}
