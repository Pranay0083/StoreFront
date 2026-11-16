import type { AgentUsageSummary } from '@storefront/contracts';
import type { ConversationRepository } from '../conversation.repository';
import { addUsage, noUsage } from './usage';

const DAY = 86_400_000;

export class AgentUsageService {
  constructor(private readonly conversations: ConversationRepository) {}

  async summary(days: number): Promise<AgentUsageSummary<Date>> {
    const since = new Date(Date.now() - days * DAY);
    since.setUTCHours(0, 0, 0, 0);
    const [daily, conversations] = await Promise.all([this.conversations.dailyUsage(since), this.conversations.usageByConversation(100)]);
    const totals = daily.reduce((t, d) => ({ ...addUsage(t, d), messages: t.messages + d.messages }), { ...noUsage(), messages: 0 });
    return { days, since: since.toISOString(), totals, daily, conversations };
  }
}
