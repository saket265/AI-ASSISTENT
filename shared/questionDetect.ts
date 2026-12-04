const BACKCHANNEL_REGEX =
  /^(yeah|yes|yep|no|nope|ok|okay|sure|right|got it|uh-huh|mm-hmm|thank you|thanks|cool|great|nice|alright|hello|hi|bye)[.!?\s]*$/i;

const QUESTION_STARTER_REGEX =
  /^(what|why|how|when|where|who|whom|which|can|could|would|will|do|did|does|have|has|had|is|are|was|were|tell me|walk me through|explain|describe|design|architect|implement|write|build|solve|compare|contrast|give me an example|how would you|what if|suppose|imagine)\b/i;

/**
 * Determines whether a spoken transcript segment is likely an actionable question
 * or prompt that should trigger Auto Answer.
 */
export function isActionableQuestion(rawText: string): boolean {
  const text = rawText.trim();
  if (text.length < 12) return false;
  if (BACKCHANNEL_REGEX.test(text)) return false;

  if (text.includes('?')) return true;
  if (QUESTION_STARTER_REGEX.test(text)) return true;

  const embedded =
    /\b(tell me about|walk me through|can you explain|how do you|how would you|what is the|what are the|why did you|design a|implement a|difference between)\b/i;
  return embedded.test(text);
}
