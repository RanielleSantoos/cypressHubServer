import { Body, Controller, Get, Header, HttpCode, NotFoundException, Post, Req, Res } from '@nestjs/common';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WithoutHubSession } from './auth.guard';
import { AuthService } from './auth.service';

class LoginDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;
}

@WithoutHubSession()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('session')
  @Header('Cache-Control', 'no-store')
  async session(@Req() request: IncomingMessage): Promise<{ mode: string; authenticated: boolean }> {
    const mode = this.auth.config.mode;
    return { mode, authenticated: mode === 'evolog' && await this.auth.hasSession(request) };
  }

  @Post('login')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async login(
    @Req() request: IncomingMessage, @Res({ passthrough: true }) response: ServerResponse, @Body() input: LoginDto,
  ): Promise<void> {
    this.checkRequest(request);
    response.setHeader('Set-Cookie', await this.auth.login(request, input.email, input.password));
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async logout(@Req() request: IncomingMessage, @Res({ passthrough: true }) response: ServerResponse): Promise<void> {
    this.checkRequest(request);
    response.setHeader('Set-Cookie', await this.auth.logout(request));
  }

  private checkRequest(request: IncomingMessage): void {
    if (this.auth.config.mode !== 'evolog') throw new NotFoundException('Login corporativo ainda não habilitado.');
    this.auth.assertOrigin(request);
  }
}
