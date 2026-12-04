/** Identify a public-rule question preceded by a change to a team's own process. */
export function publicPolicyFocus(query: string): { context: string; question: string } | undefined {
  const parts = query.match(/^([^？?。；;]{3,180}?(?:之后|以后|后))[，,]\s*(.+)$/s);
  if (!parts) return undefined;
  const [, context, question] = parts;
  const internal = /内部|团队|组内|工单|我司|本组/;
  if (!internal.test(context) || internal.test(question)) return undefined;
  // Follow-up pronouns can still refer to the internal process itself.
  const explicitPublic = /官方|平台(?:规则|规定|政策|标准)|监管(?:规则|规定)/.test(question);
  const namedProduct = /(?:巨量|抖音|千川|本地推|小店随心推).{0,48}(?:投放|成本保障|积分规则)/s.test(question);
  if (!explicitPublic && !namedProduct) return undefined;
  const causalQuestion = /(?:是否|有(?:没有)|会(?:不会)?|也会(?:不会)?|是不是)(?:也)?(?:跟着|随之|因此|相应)(?:发生)?(?:变化|改变|变动|调整|变更|变)(?:了|吗|么)?(?=[？?，,。；;]|$)/;
  return { context, question: question.replace(causalQuestion, "按现行规则如何规定") };
}
