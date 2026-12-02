import { moduleLogger } from '../../../core/logger';
import type { AgentTool } from '../tools';

const log = moduleLogger('agent.policy');

interface PolicyDecision {
  allowed: boolean;
  reason?: string;
}

interface PolicyLimits {
  maxCalls: number;
  maxProposals: number;
}

export interface ToolUsePolicy {
  /** `tool` is undefined for a name the registry does not know; the registry reports that itself. */
  check(name: string, tool: Pick<AgentTool, 'intent'> | undefined): PolicyDecision;
}

/**
 * Deterministic guard around model tool calls: caps tool use per customer message and only lets a
 * write tool through when the customer's own latest message matches that tool's intent. Text from
 * tool results (e.g. a review saying "cancel my order") can never satisfy it. One policy per message:
 * it counts the calls and proposals made so far.
 */
export function toolUsePolicy(userMessage: string, limits: PolicyLimits): ToolUsePolicy {
  let calls = 0;
  let proposals = 0;
  return {
    check(name, tool) {
      if (++calls > limits.maxCalls) return refuse(name, 'Tool call limit reached for this message. Answer with what you have.');
      if (!tool?.intent) return { allowed: true };
      if (!tool.intent.test(userMessage)) {
        return refuse(name, `Not allowed: the customer did not ask for ${name.replace(/_/g, ' ')} in their message. Ask them first.`);
      }
      if (++proposals > limits.maxProposals) return refuse(name, 'Only one change can be proposed per message.');
      return { allowed: true };
    },
  };
}

function refuse(name: string, reason: string): PolicyDecision {
  log.debug({ tool: name, reason }, 'Policy: tool call refused');
  return { allowed: false, reason };
}
