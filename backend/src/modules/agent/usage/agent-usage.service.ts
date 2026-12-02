import type { AgentUsageSummary } from '@storefront/contracts';
import { moduleLogger } from '../../../core/logger';
import * as conversations from '../conversation.repository';
import { addUsage, noUsage } from './usage';

const log = moduleLogger('agent.usage');

const DAY = 86_400_000;

/** Token use and estimated cost of the assistant over the last `days` days, per day and per conversation. */
export async function summary(days: number): Promise<AgentUsageSummary<Date>> {
  const since = new Date(Date.now() - days * DAY);
  since.setUTCHours(0, 0, 0, 0);
  log.debug({ days, since }, 'Usage: summing the assistant’s token use per day and per conversation');
  const [daily, perConversation] = await Promise.all([conversations.dailyUsage(since), conversations.usageByConversation(100)]);
  const totals = daily.reduce((t, d) => ({ ...addUsage(t, d), messages: t.messages + d.messages }), { ...noUsage(), messages: 0 });
  log.debug({ days: daily.length, conversations: perConversation.length, llmCalls: totals.llmCalls }, 'Usage: done');
  return { days, since: since.toISOString(), totals, daily, conversations: perConversation };
}
