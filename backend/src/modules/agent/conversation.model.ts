import { AGENT_ACTION_TYPES, type AgentActionType, type AgentMessageUsage, type AgentUsage } from '@storefront/contracts';
import mongoose, { Schema, type HydratedDocument, type Types } from 'mongoose';

export type MessageRole = 'user' | 'assistant' | 'tool';

/** The proposal an assistant message made. Its status lives on the pending action, not here. */
export interface MessageAction {
  id: string;
  type: AgentActionType;
  summary: string;
}

export interface ConversationMessage {
  role: MessageRole;
  content: string;
  toolName?: string;
  usage?: AgentMessageUsage;
  action?: MessageAction;
  at: Date;
}

export interface ConversationRecord {
  _id: Types.ObjectId;
  sessionId: string;
  userId?: Types.ObjectId | string;
  userEmail?: string;
  userName?: string;
  channel: 'widget';
  messages: ConversationMessage[];
  /** Rolling summary of the turns before `summarizedThrough` (an index into `messages`). */
  summary?: string;
  summarizedThrough: number;
  usage: AgentUsage;
  createdAt: Date;
  updatedAt: Date;
}

export type ConversationDocument = HydratedDocument<ConversationRecord>;

const usageFields = {
  inputTokens: { type: Number, default: 0 },
  outputTokens: { type: Number, default: 0 },
  costUsd: { type: Number, default: 0 },
  llmCalls: { type: Number, default: 0 },
};

const totalsSchema = new Schema(usageFields, { _id: false });
const messageUsageSchema = new Schema({ provider: String, model: String, latencyMs: Number, ...usageFields }, { _id: false });
const messageActionSchema = new Schema({ id: String, type: { type: String, enum: AGENT_ACTION_TYPES }, summary: String }, { _id: false });

const conversationSchema = new Schema<ConversationRecord>(
  {
    sessionId: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    userEmail: String,
    userName: String,
    channel: { type: String, enum: ['widget'], default: 'widget' },
    messages: [
      {
        role: { type: String, enum: ['user', 'assistant', 'tool'], required: true },
        content: { type: String, default: '' },
        toolName: String,
        usage: { type: messageUsageSchema, required: false },
        action: { type: messageActionSchema, required: false },
        at: { type: Date, default: Date.now },
      },
    ],
    summary: String,
    summarizedThrough: { type: Number, default: 0 },
    usage: { type: totalsSchema, default: () => ({}) },
  },
  { timestamps: true },
);

conversationSchema.index({ updatedAt: -1 });

export const ConversationModel = mongoose.model<ConversationRecord>('Conversation', conversationSchema);
