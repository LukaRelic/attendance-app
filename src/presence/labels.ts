import { t } from '../i18n/index.ts';
import type { ReportState } from './repository.ts';

/** The German label of a resident's own report state. Never a mark state. */
export function reportStateLabel(state: ReportState): string {
  return state === 'left' ? t('presence.states.left') : t('presence.states.returned');
}
