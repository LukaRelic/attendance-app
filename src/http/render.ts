import { Eta } from 'eta';
import type { FastifyReply } from 'fastify';
import { fileURLToPath } from 'node:url';
import { t } from '../i18n/index.ts';

const eta = new Eta({
  views: fileURLToPath(new URL('../views/', import.meta.url)),
  cache: true
});

export interface RenderData {
  title?: string;
  message?: string;
  /** Only for pages without a session, such as the login form. */
  csrfToken?: string;
  [key: string]: unknown;
}

export function render(reply: FastifyReply, view: string, data: RenderData = {}): FastifyReply {
  const request = reply.request;
  const html = eta.render(view, {
    ...data,
    t,
    title: data.title ?? t('common.layout.title'),
    user: request.user ?? null,
    csrfToken: request.session?.csrfToken ?? data.csrfToken ?? ''
  });
  return reply.type('text/html; charset=utf-8').send(html);
}
