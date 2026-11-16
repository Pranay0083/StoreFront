import type { AgentActionStatus, AgentUsage } from '@storefront/contracts';
import { actionStatuses } from './actions/pending-action.model';
import {
  ConversationModel,
  type ConversationDocument,
  type ConversationMessage,
  type ConversationRecord,
  type MessageAction,
} from './conversation.model';

export interface DailyUsage extends AgentUsage {
  date: string;
  messages: number;
}

export interface ConversationUsageRow extends AgentUsage {
  conversationId: string;
  sessionId: string;
  userEmail: string | null;
  updatedAt: Date;
}

export type MessageView = Omit<ConversationMessage, 'action'> & { action?: MessageAction & { status: AgentActionStatus } };
export type ConversationView = Omit<ConversationRecord, 'messages'> & { messages: MessageView[] };

const actionIds = (messages: ConversationMessage[]) => messages.flatMap(m => (m.action ? [m.action.id] : []));

/** A conversation as staff review it: the full transcript plus what the customer saw. */
export interface ConversationTranscript {
  _id: ConversationRecord['_id'];
  sessionId: string;
  userName: string | null;
  userEmail: string | null;
  channel: ConversationRecord['channel'];
  /** Messages shown to the customer (tool results excluded). */
  messageCount: number;
  toolCallCount: number;
  /** Start of the customer's latest message. */
  preview: string;
  messages: MessageView[];
  createdAt: Date;
  updatedAt: Date;
}

export class ConversationRepository {
  async findOrStart(sessionId: string): Promise<ConversationDocument> {
    return (await ConversationModel.findOne({ sessionId })) ?? new ConversationModel({ sessionId, channel: 'widget', messages: [] });
  }

  async findBySession(sessionId: string): Promise<ConversationView | null> {
    const convo = await ConversationModel.findOne({ sessionId }).lean<ConversationRecord>();
    return convo ? (await this.withActionStatus([convo]))[0] : null;
  }

  async recent(limit = 100): Promise<ConversationView[]> {
    return this.withActionStatus(await ConversationModel.find().sort({ updatedAt: -1 }).limit(limit).lean<ConversationRecord[]>());
  }

  /** Current status of every action the conversation's messages proposed. */
  actionStatuses(messages: ConversationMessage[]): Promise<Map<string, AgentActionStatus>> {
    return actionStatuses(actionIds(messages));
  }

  async recentTranscripts(limit = 100): Promise<ConversationTranscript[]> {
    return (await this.recent(limit)).map(c => {
      const visible = c.messages.filter(m => m.role !== 'tool');
      const lastUser = [...visible].reverse().find(m => m.role === 'user');
      return {
        _id: c._id,
        sessionId: c.sessionId,
        userName: c.userName || null,
        userEmail: c.userEmail || null,
        channel: c.channel,
        messageCount: visible.length,
        toolCallCount: c.messages.length - visible.length,
        preview: (lastUser?.content || '').slice(0, 120),
        messages: c.messages,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      };
    });
  }

  /**
   * Fills in each proposal's status from its pending action. Conversations written before statuses
   * moved there still carry their own copy; a proposal whose record was purged reads as expired.
   */
  private async withActionStatus(convos: ConversationRecord[]): Promise<ConversationView[]> {
    const statuses = await this.actionStatuses(convos.flatMap(c => c.messages));
    return convos.map(c => ({
      ...c,
      messages: c.messages.map(({ action, ...m }) => {
        if (!action) return m;
        const legacy = (action as { status?: AgentActionStatus }).status;
        return {
          ...m,
          action: { id: action.id, type: action.type, summary: action.summary, status: statuses.get(action.id) ?? legacy ?? 'expired' },
        };
      }),
    }));
  }

  async usageByConversation(limit = 100): Promise<ConversationUsageRow[]> {
    const rows = await ConversationModel.find({ 'usage.llmCalls': { $gt: 0 } }, { sessionId: 1, userEmail: 1, usage: 1, updatedAt: 1 })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean<ConversationRecord[]>();
    return rows.map(r => ({
      conversationId: String(r._id),
      sessionId: r.sessionId,
      userEmail: r.userEmail ?? null,
      inputTokens: r.usage?.inputTokens ?? 0,
      outputTokens: r.usage?.outputTokens ?? 0,
      costUsd: r.usage?.costUsd ?? 0,
      llmCalls: r.usage?.llmCalls ?? 0,
      updatedAt: r.updatedAt,
    }));
  }

  dailyUsage(since: Date): Promise<DailyUsage[]> {
    return ConversationModel.aggregate<DailyUsage>([
      { $match: { updatedAt: { $gte: since } } },
      { $unwind: '$messages' },
      { $match: { 'messages.usage': { $exists: true }, 'messages.at': { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$messages.at' } },
          inputTokens: { $sum: '$messages.usage.inputTokens' },
          outputTokens: { $sum: '$messages.usage.outputTokens' },
          costUsd: { $sum: '$messages.usage.costUsd' },
          llmCalls: { $sum: '$messages.usage.llmCalls' },
          messages: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: '$_id', inputTokens: 1, outputTokens: 1, costUsd: 1, llmCalls: 1, messages: 1 } },
    ]);
  }
}
