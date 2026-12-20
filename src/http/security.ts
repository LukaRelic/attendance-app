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
    // With no-referrer, browsers send "Origin: null" with forms, and the CSRF check refuses them.
    reply.header('Referrer-Policy', 'same-origin');

    const contentType = reply.getHeader('content-type');
    if (typeof contentType === 'string' && contentType.startsWith('text/html')) {
      reply.header('Cache-Control', 'no-store');
    }
    if (config.cookieSecure) {
      reply.header('Strict-Transport-Security', 'max-age=31536000');
    }
    return payload;
  });

  app.setErrorHandler(async (error, request, reply) => {
    const statusCode = typeof error === 'object' && error !== null && 'statusCode' in error
      ? error.statusCode
      : undefined;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      // Malformed or oversized input, or a failed schema: no request data in the answer.
      return render(reply.code(400), 'error', {
        title: t('common.bad_request.title'),
        message: t('common.bad_request.message')
      });
    }
    request.log.error('Unexpected request error');
    return render(reply.code(500), 'error', {
      title: t('common.error.title'),
      message: t('common.error.message')
    });
  });
}
