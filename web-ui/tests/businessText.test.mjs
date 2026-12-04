import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({root, configFile: false, logLevel: 'silent',
  server: {middlewareMode: true, hmr: false}, optimizeDeps: {noDiscovery: true}});
after(() => vite.close());
const {businessText, displayMarkdown, evidenceMetadata} = await vite.ssrLoadModule('/src/businessText.ts');
const documents = [
  {doc_id: 'qianchuan:123', title: '成本保障规则', project_id: 'qianchuan', status: 'active',
    effective_date: '2026-09-16', authority_level: 'L1_official_doc'},
  {doc_id: 'qianchuan:234', title: '旧版规则', project_id: 'qianchuan', status: 'deprecated'}
];

test('role and permission labels preserve operational terms, email addresses and English words', () => {
  const shown = displayMarkdown('巨量千川（电商投放）（qianchuan）。权限范围为 public、general_ops。ROI、oCPM/oCPC、T-5、active users、interactive、owner@team.internal。', []);
  assert.match(shown, /巨量千川（电商投放）。可查看公开资料、通用运营资料/);
  assert.match(shown, /ROI、oCPM\/oCPC、T-5、active users、interactive、owner@team.internal/);
});

test('source references resolve across square brackets, inline code and key/value metadata', () => {
  const raw = '现行 [qianchuan:123]，旧版 `qianchuan:234`，`superseded_by=qianchuan:123`。\n\n### 引用出处\n- [qianchuan:123] 项目 qianchuan · 状态 active';
  const shown = displayMarkdown(raw, documents);
  assert.equal(shown, '现行 [1](#source-1)，旧版 [2](#source-2)，接替生效的资料为[1](#source-1)。');
  assert.equal(documents[0].doc_id, 'qianchuan:123');
  assert.equal(displayMarkdown('资料目录（文档编号 qianchuan:345）', []), '资料目录');
});

test('index and execution dates remain distinct and business numbers survive', () => {
  const shown = businessText('截至 as_of 2026-12-04，生效日期索引 2026-06-06，文件自 2026-01-01 生效。100~500000 元；2~3 次；15%。');
  assert.equal(shown, '截至2026-12-04，资料登记的生效日期 2026-06-06，文件自 2026-01-01 生效。100~500000 元；2~3 次；15%。');
  assert.match(evidenceMetadata(documents[0]), /资料登记的生效日期 2026-09-16/);
});

test('unverified references never become clickable citations', () => {
  assert.equal(displayMarkdown('群聊提到 sim:L3_CHAT_02；正式规则 [qianchuan:123]。', documents, false),
    '群聊提到 相关资料；正式规则 [1](#source-1)。');
});


test('project-scoped custom updates resolve to the supplying document', () => {
  const custom = {...documents[0], doc_id: 'custom:ocean_ad:pricing-v3'};
  assert.equal(displayMarkdown('内部更新 [custom:ocean_ad:pricing-v3]。', [custom]), '内部更新 [1](#source-1)。');
});
