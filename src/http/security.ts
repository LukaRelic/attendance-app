import type { FastifyInstance } from 'fastify';
import { render } from './render.ts';
import type { Config } from '../config.ts';
import { t } from '../i18n/index.ts';

export function installSecurity(app: FastifyInstance, config: Config): void {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');

    const contentType = reply.getHeader('content-type');
    if (typeof contentType === 'string' && contentType.startsWith('text/html')) {
      reply.header('Cache-Control', 'no-store');
    }
    if (config.cookieSecure) {
      reply.header('Strict-Transport-Security', 'max-age=31536000');
    }
    return payload;
  });

  app.setErrorHandler(async (_error, request, reply) => {
    request.log.error('Unexpected request error');
    return render(reply.code(500), 'error', {
      title: t('common.error.title'),
      message: t('common.error.message')
    });
  });
}
