import type { AgentActionStatus, ConversationTranscript, ConversationUsageRow, DailyUsage, TranscriptMessage } from '@storefront/contracts';
import type { Types } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { actionStatuses as statusesOf } from './actions/pending-action.model';
import { ConversationModel, type ConversationDocument, type ConversationMessage, type ConversationRecord } from './conversation.model';

const log = moduleLogger('agent.conversations');

type MessageView = TranscriptMessage<Date>;
type ConversationView = Omit<ConversationRecord, 'messages'> & { messages: MessageView[] };

const actionIds = (messages: ConversationMessage[]) => messages.flatMap(m => (m.action ? [m.action.id] : []));

/** The session's conversation, or a new unsaved one; the agent saves it once the reply is ready. */
export async function findOrStart(sessionId: string): Promise<ConversationDocument> {
  log.debug({ sessionId }, 'DB conversations.findOne: loading the conversation for the session');
  const existing = await ConversationModel.findOne({ sessionId });
  log.debug({ sessionId, found: !!existing, messages: existing?.messages.length ?? 0 }, 'DB conversations.findOne: done');
  return existing ?? new ConversationModel({ sessionId, channel: 'widget', messages: [] });
}

export async function findBySession(sessionId: string): Promise<ConversationView | null> {
  log.debug({ sessionId }, 'DB conversations.findOne: loading the transcript for the session');
  const convo = await ConversationModel.findOne({ sessionId }).lean<ConversationRecord>();
  log.debug({ sessionId, found: !!convo }, 'DB conversations.findOne: done');
  return convo ? (await withActionStatus([convo]))[0] : null;
}

export async function recent(limit = 100): Promise<ConversationView[]> {
  log.debug({ limit }, 'DB conversations.find: loading the most recently updated conversations');
  const convos = await ConversationModel.find().sort({ updatedAt: -1 }).limit(limit).lean<ConversationRecord[]>();
  log.debug({ count: convos.length }, 'DB conversations.find: done');
  return withActionStatus(convos);
}

/** Current status of every action the conversation's messages proposed. */
export function actionStatuses(messages: ConversationMessage[]): Promise<Map<string, AgentActionStatus>> {
  const ids = actionIds(messages);
  log.debug({ actions: ids.length }, 'Conversations: looking up the status of each proposed action');
  return statusesOf(ids);
}

export async function recentTranscripts(limit = 100): Promise<ConversationTranscript<Date, Types.ObjectId>[]> {
  return (await recent(limit)).map(c => {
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
async function withActionStatus(convos: ConversationRecord[]): Promise<ConversationView[]> {
  const statuses = await actionStatuses(convos.flatMap(c => c.messages));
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

export async function usageByConversation(limit = 100): Promise<ConversationUsageRow<Date>[]> {
  log.debug({ limit }, 'DB conversations.find: loading token usage per conversation');
  const rows = await ConversationModel.find({ 'usage.llmCalls': { $gt: 0 } }, { sessionId: 1, userEmail: 1, usage: 1, updatedAt: 1 })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean<ConversationRecord[]>();
  log.debug({ count: rows.length }, 'DB conversations.find: done');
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

export async function dailyUsage(since: Date): Promise<DailyUsage[]> {
  log.debug({ since }, 'DB conversations.aggregate: summing token usage per day');
  const days = await ConversationModel.aggregate<DailyUsage>([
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
  log.debug({ days: days.length }, 'DB conversations.aggregate: done');
  return days;
}
