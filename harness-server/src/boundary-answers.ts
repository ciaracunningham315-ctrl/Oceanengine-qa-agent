import { projectById, registry } from "./config.js";
import { preparationChecklist } from "./conversation-guidance.js";
import type { Identity, ProjectId, PublicTitleMatch, Route, SharedTopic } from "./types.js";

const clarificationTopics: Record<SharedTopic, {
  difference: string;
  question?: string;
  guides: Partial<Record<ProjectId, string>>;
}> = {
  full_funnel: {
    difference: "千川和本地推都有「全域投放」，但成本保障的成交门槛、ROI 修改限制和回传核算时间分别适用各自的规则。",
    question: "如果方便，请同时说明是推直播、推商品还是门店投放，以及计划的出价方式。",
    guides: {
      qianchuan: "确认后按推直播或推商品的保障规则核对。",
      local_ads: "确认后按直播全域或门店全域的保障规则核对。",
    },
  },
  benefits: {
    difference: "各平台分别规定优惠权益类型、单笔订单叠加上限、中途终止后的退补方式，以及权益与发放账户的绑定范围。",
    question: "也请说明权益在后台显示的名称，便于判断是优惠券、红包还是补偿赠款。",
    guides: {
      ocean_ad: "核对巨量营销的券和红包。",
      qianchuan: "区分千川 PC 投放与随心推券。",
      local_ads: "区分订单券、折扣券与红包。",
    },
  },
  service_points: {
    difference: "封户分值、违规等级和考试撤销积分的适用条件，要按各业务线各自的服务积分规则核对。",
    question: "如果通知上标注了违规等级或扣分对象，请一起提供，便于区分账户积分和主体积分。",
    guides: {
      global: "核对巨量营销规则的账户与主体积分处置。",
      qianchuan: "核对千川积分规则及以考代罚的报名时限、考试次数和违规等级限制。",
      local_ads: "核对本地推服务积分规则的处置节点。",
    },
  },
  review_abuse: {
    difference: "两个平台分别发布了撞审治理公告，适用各自的服务管理和服务积分规则。送审和违规率的统计对象会影响违规分级及处置。",
    guides: {
      qianchuan: "从千川治理公告核对违规计划送审量、送审计划违规率和过审素材有效性。",
      local_ads: "从本地推治理公告核对违规素材送审量、送审素材违规率和过审素材有效性。",
    },
  },
  cost_protection: {
    difference: "保障周期、触发赔付的超成本比例和转化门槛随业务线、优化目标、出价产品及广告场景变化。",
    question: "请同时确认是普通转化成本出价还是 ROI 出价，是通投还是搜索，以及优化目标是获取线索、商品成交还是直播成交。",
    guides: {
      ocean_ad: "核对 oCPM/oCPC 成本保障规则，区分信息流和搜索。",
      qianchuan: "核对普通标准投放与 ROI 出价产品各自的成本保障规则。",
      local_ads: "核对手动出价下的线索投放和成交目标对应的成本保障规则。",
    },
  },
};

const focusGroups: [RegExp, string][] = [
  [/转化数|订单数|单量|多少单|满.{0,8}单|转化门槛|留资数/, "订单或转化数量门槛"],
  [/ROI|出价.{0,10}(?:改|调|多久)|(?:改|调).{0,10}出价/i, "出价或 ROI 修改限制"],
  [/回传|回流|统计周期|核算|到账/, "回传与核算周期"],
  [/优惠券|红包|叠加|退补/, "权益叠加与退补条件"],
  [/跨账户|转到.{0,10}账户|转让/, "跨账户使用条件"],
  [/积分|封停|封户|考试|申诉/, "违规处置与申诉条件"],
  [/撞审/, "违规认定、分级和处置"],
  [/活动时间|活动周期|活动期限/, "专项活动时间"],
  [/门槛|额度|最低.*消耗/, "适用门槛"],
  [/返点|抽佣|减免|服务费|分成/, "适用的费用或返还口径"],
  [/结算|账期/, "结算口径与周期"],
];

export function quotedPolicyNames(query: string): string[] {
  const quotedNames = /《([^《》\r\n]{2,120})》|“([^“”\r\n]{2,120})”|「([^「」\r\n]{2,120})」|『([^『』\r\n]{2,120})』|"([^"\r\n]{2,120})"/gu;
  const names = [...query.matchAll(quotedNames)].flatMap(match => match.slice(1).filter(Boolean).map(value => value.trim()));
  return [...new Set(names.filter(name => name.length >= 2))].slice(0, 4);
}

export function clarificationAnswer(route: Route, matches: PublicTitleMatch[] = []): string {
  const topic = route.shared_topic ? clarificationTopics[route.shared_topic] : undefined;
  const options = (route.options ?? []).map((option, index) => {
    const description = topic?.guides[option.project_id];
    return `${index + 1}. ${option.label}（${option.project_id}） · ${option.description}${description ? `。${description}` : ""}`;
  });
  const focus = focusGroups.filter(([pattern]) => pattern.test(route.query)).map(([, label]) => label);
  const next = focus.length ? `确认后，我会按该平台的现行规则核对${focus.join("、")}。` : "确认后，我会在对应业务线核对适用规则。";
  const catalogue = matches.map(({ term, documents }) => {
    const projects = [...new Set(documents.map(doc => projectLabel(doc.project_id)))];
    const summary = projects.length === 1
      ? `本轮候选的现行公开目录中，只有 ${projects[0]} 的文档标题匹配「${term}」。`
      : `本轮候选的现行公开目录中，以下项目的文档标题匹配「${term}」。`;
    const entries = documents.map(doc => {
      const dates = [doc.effective_date && `目录生效日 ${doc.effective_date}`,
        doc.updated_at && doc.updated_at !== doc.effective_date && `目录更新日 ${doc.updated_at}`].filter(Boolean);
      return [`- 《${doc.title}》`, doc.project_id, "现行（active）", ...dates, `文档编号 ${doc.doc_id}`].join(" · ");
    });
    return [summary, entries.join("\n")].join("\n\n");
  });
  return ["请确认您咨询的是哪个业务线。" + (topic?.difference ?? ""), options.join("\n"), ...catalogue, `${topic?.question ?? ""}${next}`].filter(Boolean).join("\n\n");
}

const publicTopicGroups: [RegExp, RegExp][] = [
  [/赔付|成本|保障|补贴|特批|白名单/, /成本保障/],
  [/券|返点|返还|费用|服务费|补贴|协议/, /优惠.*(?:权益|规则)/],
  [/服务积分|封户|以考代罚|扣分/, /服务积分/],
  [/申诉|审核建议/, /申诉/],
];

function publicTopics(projects: readonly ProjectId[], query: string): string[] {
  const relevant = publicTopicGroups.filter(([pattern]) => pattern.test(query)).map(([, topic]) => topic);
  const topics = projects.flatMap(project => projectById.get(project)?.core_topics ?? []);
  return [...new Set(topics.filter(topic => relevant.some(pattern => pattern.test(topic))))].slice(0, 2);
}

function projectLabel(id: ProjectId): string {
  const name = projectById.get(id)?.name;
  return name && name !== id ? `${name}（${id}）` : id;
}

function contact(project: ProjectId, probeOwner?: string | null): string {
  const registered = registry.projects.find(({ owner }) => owner === probeOwner || owner.split("（", 1)[0] === probeOwner)
    ?? projectById.get(project);
  if (!registered) return "对应规则负责人";
  return registered.owner + (registered.owner_contact ? `（${registered.owner_contact}）` : "");
}

export function aclDeniedAnswer(route: Route, identity: Identity, probeOwner: string | null): string {
  const scope = route.projects.map(projectLabel).join("、");
  const roleLabel = Object.hasOwn(registry.roles, identity.role) ? registry.roles[identity.role].label : undefined;
  const role = roleLabel ? `${roleLabel}（${identity.role}）` : identity.role;
  const project = route.projects[0] ?? "global";
  const topics = publicTopics(route.projects, route.query);
  const paragraphs = [
    `您当前会话的角色为 ${role}，权限范围为 ${identity.acl.join("、")}。当前权限无法提供${scope ? ` ${scope} 范围内的` : ""}受限业务条款及具体参数。`,
    `如确有业务需要，请向 ${contact(project, probeOwner)} 提交内部权限申请，注明用途、所需资料范围和使用人，由资料负责人按内部流程审批。`,
  ];
  if (topics.length) paragraphs.push(`可另行从公开规则核对${topics.map(topic => `《${topic}》`).join("、")}的适用口径。`);
  return paragraphs.join("\n\n");
}

export function insufficientEvidenceAnswer(route: Route, searchedProjects: readonly ProjectId[]): string {
  const searched = searchedProjects.map(projectLabel).join("、");
  const topics = publicTopics(searchedProjects, route.query);
  const missing = focusGroups.filter(([pattern]) => pattern.test(route.query)).map(([, label]) => label);
  const requested = missing.length ? `（${missing.join("、")}）` : "";
  const project = route.projects[0] ?? "global";
  const owner = contact(project);
  const scope = route.external_scope;
  if (route.intent === "out_of_scope" && !scope) {
    const covered = registry.projects.map(({ project_id }) => projectLabel(project_id)).join("、");
    return [
      "当前问题不属于团队业务知识库覆盖范围，暂无法在知识库中核实。",
      `好有效目前专注解答 ${covered} 的业务规则、项目口径差异、版本沿革及投放排查问题。如需查询具体业务规则，请说明对应的业务线和核对条件。`,
    ].join("\n\n");
  }
  const paragraphs: string[] = [];
  if (searched) {
    paragraphs.push(`在 ${searched} 的可访问知识库资料中，未找到可核实这项问题${requested}的有效依据。`);
  }
  if (scope && route.intent === "out_of_scope") {
    paragraphs.push(`当前知识库覆盖${registry.projects.map(({ project_id }) => projectLabel(project_id)).join("、")}，尚未纳入 ${scope} 的规则，无法核实本次所问的政策细节${requested}。`);
  } else if (scope && project === "qianchuan") {
    paragraphs.push(`千川知识库公开的成本保障资料覆盖国内巨量千川及小店随心推投放。${scope} 的站点、币种和保障政策应以该平台的官方规则为准。`);
  } else if (topics.length) {
    paragraphs.push(`现有资料可用于核对${topics.map(topic => `《${topic}》`).join("、")}的一般规定。具体活动或专项条件需要对应的正式说明。`);
  }
  if (scope) {
    paragraphs.push(`请从 ${scope} 官方规则中心或帮助中心核对对应站点的现行规则，或向该平台的业务对接团队确认。`);
  }
  const checklist = preparationChecklist(route.query);
  if (checklist) paragraphs.push(checklist);
  paragraphs.push(`如已有正式公告或经授权的资料，可联系 ${owner} 核实正式口径并反馈补充知识库。建议附上来源链接和适用条件。`);
  return paragraphs.join("\n\n");
}
