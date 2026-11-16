import type { AgentTool } from '../tools';

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
}

export interface PolicyLimits {
  maxCalls: number;
  maxProposals: number;
}

/**
 * Deterministic guard around model tool calls: caps tool use per customer message and only lets a
 * write tool through when the customer's own latest message matches that tool's intent. Text from
 * tool results (e.g. a review saying "cancel my order") can never satisfy it.
 */
export class ToolUsePolicy {
  private calls = 0;
  private proposals = 0;

  constructor(
    private readonly userMessage: string,
    private readonly limits: PolicyLimits,
  ) {}

  /** `tool` is undefined for a name the registry does not know; the registry reports that itself. */
  check(name: string, tool: Pick<AgentTool, 'intent'> | undefined): PolicyDecision {
    if (++this.calls > this.limits.maxCalls)
      return { allowed: false, reason: 'Tool call limit reached for this message. Answer with what you have.' };
    if (!tool?.intent) return { allowed: true };
    if (!tool.intent.test(this.userMessage)) {
      return {
        allowed: false,
        reason: `Not allowed: the customer did not ask for ${name.replace(/_/g, ' ')} in their message. Ask them first.`,
      };
    }
    if (++this.proposals > this.limits.maxProposals) return { allowed: false, reason: 'Only one change can be proposed per message.' };
    return { allowed: true };
  }
}
