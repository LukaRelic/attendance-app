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
  [key: string]: unknown;
}

export function render(reply: FastifyReply, view: string, data: RenderData = {}): FastifyReply {
  const html = eta.render(view, {
    ...data,
    t,
    title: data.title ?? t('common.layout.title'),
    user: null,
    csrfToken: ''
  });
  return reply.type('text/html; charset=utf-8').send(html);
}
