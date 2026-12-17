import { INestApplication, ValidationPipe, VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { ApiErrorDto, ApiErrorFilter } from './api-error';

export function configure(app: INestApplication, frontendOrigin: string): void {
  const origin = new URL(frontendOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== frontendOrigin) {
    throw new Error('FRONTEND_ORIGIN deve ser uma origem HTTP(S) sem barra final.');
  }

  app.setGlobalPrefix('api');
  // The VM sends the names and locations of all declarations in one catalog.
  // Nest detects its default JSON middleware by function name. Keep the catalog parser scoped.
  const parseCatalog = require('express').json({ limit: '4mb' });
  app.use(['/api/cypress/agent/catalog', '/api/v1/cypress/agent/catalog'],
    function catalogBody(req: unknown, res: unknown, next: () => void) {
      return parseCatalog(req, res, next);
    });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: [VERSION_NEUTRAL, '1'] });
  app.enableCors({
    origin: [frontendOrigin], credentials: true, methods: ['GET', 'POST', 'DELETE'], allowedHeaders: ['Content-Type'],
  });
  app.use(helmet({
    contentSecurityPolicy: {
      directives: { scriptSrc: ["'self'", "'unsafe-inline'"], upgradeInsecureRequests: null },
    },
  }));
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new ApiErrorFilter());

  if (process.env.NODE_ENV !== 'production') {
    const options = new DocumentBuilder().setTitle('Cypress Hub').setVersion('1.0.0').build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, options, {
      extraModels: [ApiErrorDto],
    }));
  }
}
