#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const ORIGIN = 'https://support.oceanengine.com';
const BASE_DIR = path.resolve(process.env.KB_MATERIALS_DIR || path.join(__dirname, '.runtime', 'collection'));
const DEFAULT_OUTPUT = path.join(BASE_DIR, '纯文本知识库');
const LEGACY_SEEDS_DIR = path.join(BASE_DIR, '原始文档');

// 四大模块配置：保底数、目标采集数及官方空间 ID（规则中心优先，显式兼容空 graph/list）
const MODULES = {
  global: { minimum: 20, target: 28, spaces: [{ sid: '171' }] },
  ocean_ad: { minimum: 35, target: 40, spaces: [{ sid: '195' }] },
  qianchuan: {
    minimum: 35,
    target: 38,
    spaces: [
      { sid: '295', graphs: [{ graphId: 395, graphName: '巨量千川规则中心' }] },
      { sid: '122' },
    ],
  },
  local_ads: { minimum: 30, target: 35, spaces: [{ sid: '174' }] },
};

const HIGH_VALUE_RE = /规则|规范|公告|治理|细则|总则|保障|赔付|处罚|申诉|资质|计费|定义|概述|限制|风险|合规|通知|协议|标准|权益|口碑分|体验分|政策|归因|指标|出价|预算|结算|发票|审核|封停|开户|保证金|常见问题|FAQ|原理|词典|名词|限流|拒审|追投|起量|托管|稳投|净成交|乘方|团购|线索|优必投|UBMax|oCPM|oCPC/i;
const UI_HEAVY_RE = /设计指南|版位设计|数据查看|怎么看|如何查看|创编|操作手册|操作指南|使用手册|使用指南|快速上手|图文素材|截图|示意|注销常见问题|样式展示|案例展示|模板|投放宝典|页面说明|产品介绍文档|界面/;
const RULE_SHORT_OK_RE = /规则|规范|公告|治理|细则|总则|保障|赔付|处罚|申诉|通知|协议|政策|计费|定义|概述|限制|风险|合规|标准|权益/;
const SCREENSHOT_COL_RE = /(?:示意图|页面示意|界面示意|产品示意|图示|示例图|操作示意|展示示意|截图|页面展示|样式示意|案例展示|样式展示|示意图\/说明)/;
const IMG_REF_RE = /如下图|如图所示|见下图|见图|红框|箭头|示意截图|示例图|样图/g;

function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      output: { type: 'string', default: DEFAULT_OUTPUT },
      concurrency: { type: 'string', default: '3' },
      'timeout-ms': { type: 'string', default: '28000' },
      'max-scan': { type: 'string', default: '180' },
      module: { type: 'string' },
    },
  });
  return {
    output: path.resolve(values.output),
    concurrency: Math.max(1, Math.min(4, Number(values.concurrency) || 3)),
    timeoutMs: Math.max(5000, Math.min(90000, Number(values['timeout-ms']) || 28000)),
    maxScan: Math.max(40, Math.min(600, Number(values['max-scan']) || 180)),
    onlyModule: values.module || null,
  };
}

function sanitizeFilename(name) {
  return String(name || 'untitled')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '－')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
}

function textLength(text) {
  return (String(text || '').match(/[\p{L}\p{N}]/gu) || []).length;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function cleanZeroWidth(text) {
  return String(text || '').replace(/[\u200b\u200c\u200d\ufeff\ufffc]/g, '');
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.json();
}

// 读取已有种子 ID，用于在排序时优先保留赛题核心文档
async function readLegacySeedIds() {
  const map = new Map();
  for (const mod of Object.keys(MODULES)) {
    const set = new Set();
    try {
      const dir = path.join(LEGACY_SEEDS_DIR, mod);
      for (const name of await fs.readdir(dir)) {
        const m = name.match(/^(\d+)-/);
        if (m) set.add(m[1]);
      }
    } catch {}
    map.set(mod, set);
  }
  return map;
}

// 拉取四大模块官方目录树，并按“高密度规则优先、UI 截图页靠后”打分排序
async function fetchModuleCandidates(mod, config, legacyIds, globalSeenIds) {
  const seen = new Map();
  function walk(nodes, pathArr, spaceId, spacePriority) {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (n.mappingType === 2 && n.mappingId && /^\d+$/.test(String(n.mappingId))) {
        const id = String(n.mappingId);
        if (!seen.has(id) && !globalSeenIds.has(id)) {
          seen.set(id, {
            module: mod,
            id,
            spaceId,
            title: cleanZeroWidth(n.mappingName || '').trim() || id,
            categoryPath: pathArr.join(' / '),
            url: `${ORIGIN}/support/content/${id}?spaceId=${spaceId}`,
            spacePriority,
          });
        }
      }
      if (n.subTreeNodes?.length) {
        walk(n.subTreeNodes, [...pathArr, cleanZeroWidth(n.mappingName || '').trim()], spaceId, spacePriority);
      }
    }
  }

  for (let i = 0; i < config.spaces.length; i += 1) {
    const spaceCfg = config.spaces[i];
    const sid = spaceCfg.sid;
    const spacePriority = (config.spaces.length - i) * 15;
    let graphs = spaceCfg.graphs;
    if (!graphs) {
      const gl = await fetchJson(`${ORIGIN}/support/backend/content/graph/list?spaceId=${sid}`);
      graphs = gl?.data || [];
    }
    for (const g of graphs) {
      const tree = await fetchJson(`${ORIGIN}/support/backend/content/tree?spaceId=${sid}&graphId=${g.graphId}&level=0`);
      walk(tree?.data || [], [g.graphName || ''], sid, spacePriority);
    }
  }

  const list = Array.from(seen.values());
  for (const item of list) {
    let score = item.spacePriority;
    const full = `${item.title} ${item.categoryPath}`;
    if (HIGH_VALUE_RE.test(item.title)) score += 45;
    else if (HIGH_VALUE_RE.test(full)) score += 20;
    if (/规则|规范|公告|治理|保障|赔付|处罚|申诉|细则|总则|通知|合规|口碑分/.test(item.title)) score += 25;
    if (legacyIds.has(item.id)) score += 18;
    if (UI_HEAVY_RE.test(item.title)) score -= 50;
    if (/操作指引|操作步骤|投放指南|产品介绍/.test(item.categoryPath)) score -= 15;
    item.score = score;
  }
  list.sort((a, b) => b.score - a.score || Number(b.id) - Number(a.id));
  return list;
}

function blockText(block) {
  return cleanZeroWidth(
    Object.values(block.text?.initialAttributedTexts?.text || {}).join('\n')
  ).trim();
}

// 解析飞书文档块为干净 HTML，同时精确统计真实图片数和是否含示意图列
function parseDocx(root, records) {
  const active = new Set();
  let imageCount = 0;
  let hasScreenshotCol = false;

  function renderCellContent(id) {
    const block = records[id]?.data || records[id];
    if (!block || active.has(id) || block.hidden) return '';
    if (block.type === 'image' || block.type === 'board') {
      imageCount += 1;
      return '';
    }
    active.add(id);
    const text = escapeHtml(blockText(block));
    let out = '';
    if (block.type === 'table') {
      out = renderTable(block);
    } else {
      const childParts = (block.children || []).map(renderCellContent).filter(Boolean);
      const joinedChildren = childParts.join('<br>');
      if (block.type === 'bullet' || block.type === 'ordered') {
        const line = text ? `• ${text}` : '';
        out = [line, joinedChildren].filter(Boolean).join('<br>');
      } else {
        out = [text.replace(/\n/g, '<br>'), joinedChildren].filter(Boolean).join('<br>');
      }
    }
    active.delete(id);
    return out;
  }

  function renderTable(table) {
    const covered = new Set();
    const rows = table.rows_id || [];
    const cols = table.columns_id || [];
    const merged = Object.values(table.cell_set || {}).some(cell =>
      (cell.merge_info?.row_span || 1) > 1 || (cell.merge_info?.col_span || 1) > 1
    );
    const matrix = rows.map((row, rowIndex) => {
      const cells = cols.map((col, colIndex) => {
        if (covered.has(`${rowIndex}:${colIndex}`)) return '';
        const cell = table.cell_set?.[row + col];
        const height = Math.min(rows.length - rowIndex, cell?.merge_info?.row_span || 1);
        const width = Math.min(cols.length - colIndex, cell?.merge_info?.col_span || 1);
        for (let y = rowIndex; y < rowIndex + height; y += 1) {
          for (let x = colIndex; x < colIndex + width; x += 1) covered.add(`${y}:${x}`);
        }
        const tag = rowIndex === 0 && !merged ? 'th' : 'td';
        const span = `${height > 1 ? ` rowspan="${height}"` : ''}${width > 1 ? ` colspan="${width}"` : ''}`;
        const body = cell?.block_id ? renderCellContent(cell.block_id) : '';
        if (rowIndex === 0 && SCREENSHOT_COL_RE.test(body)) hasScreenshotCol = true;
        return `<${tag}${span}>${body}</${tag}>`;
      });
      return `<tr>${cells.join('')}</tr>`;
    });
    return `<table>${matrix.join('')}</table>`;
  }

  function render(id) {
    const block = records[id]?.data || records[id];
    if (!block) throw new Error(`正文分块尚未加载 (${id})`);
    if (active.has(id)) throw new Error(`正文分块循环引用 (${id})`);
    if (block.hidden) return '';
    if (block.type === 'image' || block.type === 'board') {
      imageCount += 1;
      return '';
    }
    active.add(id);
    const text = escapeHtml(blockText(block));
    const heading = /^heading([1-9])$/.exec(block.type);
    let output;
    if (block.type === 'table') {
      output = renderTable(block);
    } else {
      const children = (block.children || []).map(render).join('');
      if (heading) {
        const level = Math.min(6, Number(heading[1]) + 1);
        output = `<h${level}>${text}</h${level}>${children}`;
      } else if (block.type === 'page' || block.type === 'grid' || block.type === 'grid_column') {
        output = children;
      } else if (block.type === 'bullet') {
        output = `<ul><li>${text}${children}</li></ul>`;
      } else if (block.type === 'ordered') {
        output = `<ol><li>${text}${children}</li></ol>`;
      } else if (['quote', 'quote_container', 'callout'].includes(block.type)) {
        output = `<blockquote>${text ? `<p>${text}</p>` : ''}${children}</blockquote>`;
      } else if (block.type === 'divider') {
        output = `<hr>${children}`;
      } else if (block.type === 'code') {
        output = `<pre><code>${text}</code></pre>${children}`;
      } else {
        output = `${text ? `<p>${text.replace(/\n/g, '<br>')}</p>` : ''}${children}`;
      }
    }
    active.delete(id);
    return output;
  }

  const html = render(root);
  return { html, imageCount, hasScreenshotCol };
}

// 构造洁净化 Markdown 转换器：普通矩形表一律转为标准 Markdown 表格，合并单元格表输出精简 HTML
function makeCleanConverter() {
  const Turndown = require('turndown');
  const { gfm } = require('turndown-plugin-gfm');
  const converter = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  converter.use(gfm);
  converter.remove(['script', 'style', 'button', 'svg', 'iframe', 'noscript', 'img']);

  function cellToInlineText(node) {
    const raw = converter.turndown(node.innerHTML || '');
    return cleanZeroWidth(raw)
      .replace(/\r\n/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .join('<br>')
      .replace(/(?<!\\)\|/g, '\\|');
  }

  converter.addRule('cleanTables', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from(node.getElementsByTagName('tr'));
      const cellsMatrix = rows
        .map(row => Array.from(row.childNodes).filter(c => /^(TD|TH)$/.test(c.nodeName)))
        .filter(r => r.length > 0);
      if (!cellsMatrix.length) return '';

      const hasMergedOrNestedTable = Array.from(node.getElementsByTagName('*')).some(el =>
        el.nodeName === 'TABLE' ||
        Number(el.getAttribute('rowspan')) > 1 ||
        Number(el.getAttribute('colspan')) > 1
      );
      const colCount = cellsMatrix[0].length;
      const uniform = cellsMatrix.every(r => r.length === colCount);

      if (!hasMergedOrNestedTable && uniform && colCount > 0) {
        const textMatrix = cellsMatrix.map(r => r.map(cellToInlineText));
        const header = `| ${textMatrix[0].join(' | ')} |`;
        const sep = `| ${textMatrix[0].map(() => '---').join(' | ')} |`;
        const bodyRows = textMatrix.slice(1).map(r => `| ${r.join(' | ')} |`);
        return `\n\n${[header, sep, ...bodyRows].join('\n')}\n\n`;
      }

      // 含合并单元格时，剥离嵌套噪音标签，输出精简 HTML 表格
      const cleanRows = cellsMatrix.map(r => {
        const tds = r.map(cell => {
          const tag = cell.nodeName.toLowerCase();
          const rs = Number(cell.getAttribute('rowspan')) > 1 ? ` rowspan="${cell.getAttribute('rowspan')}"` : '';
          const cs = Number(cell.getAttribute('colspan')) > 1 ? ` colspan="${cell.getAttribute('colspan')}"` : '';
          const inner = escapeHtml(cellToInlineText(cell).replace(/\\\|/g, '|')).replace(/&lt;br&gt;/g, '<br>');
          return `<${tag}${rs}${cs}>${inner}</${tag}>`;
        });
        return `<tr>${tds.join('')}</tr>`;
      });
      return `\n\n<table>${cleanRows.join('')}</table>\n\n`;
    },
  });

  return converter;
}

async function readDocxFromFrame(frame) {
  return frame.evaluate(() => {
    const initial = window.DATA?.clientVars?.data;
    const cache = window.docxClientvarFetchManager?._clientvarMap;
    const slices = [initial, ...Array.from(cache?.values?.() || [], item => item.data)]
      .filter(item => item?.block_map);
    if (!slices.length) return null;
    return {
      root: slices[0].id || slices[0].block_sequence?.[0],
      records: Object.assign({}, ...slices.map(item => item.block_map)),
    };
  });
}

async function readNativeFromPage(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.knowledge-content-main');
    if (!root || root.querySelector('#lark-doc-dom, canvas')) return null;
    const hasContentIframe = Array.from(root.querySelectorAll('iframe')).some(item => {
      const src = (item.getAttribute('src') || '').trim();
      return !item.classList.contains('tb-scrollable-stunt') && src &&
        !/^(?:(?:https?:)?\/\/)?about:blank(?:#.*)?$/i.test(src);
    });
    if (hasContentIframe) return null;
    if (root.querySelector('.render-knowledge-empty, [aria-busy="true"]')) return null;

    // 统计原生正文中的实质图片数量（排除极小图标）
    const imageCount = Array.from(root.querySelectorAll('img')).filter(img => {
      const w = img.naturalWidth || Number(img.getAttribute('width')) || 0;
      const h = img.naturalHeight || Number(img.getAttribute('height')) || 0;
      return (w === 0 && h === 0) || w > 40 || h > 40;
    }).length;

    const firstRowCells = Array.from(root.querySelectorAll('table tr:first-child th, table tr:first-child td'));
    const hasScreenshotCol = firstRowCells.some(c =>
      /(?:示意图|页面示意|界面示意|产品示意|图示|示例图|操作示意|展示示意|截图|页面展示|样式示意|案例展示|样式展示)/.test(c.textContent || '')
    );

    const copy = root.cloneNode(true);
    for (const item of copy.querySelectorAll('script,style,button,svg,iframe,img,[hidden],[aria-hidden="true"]')) item.remove();
    for (const line of copy.querySelectorAll('.ace-line,h1,h2,h3,h4,h5,h6')) {
      const heading = /^(?:H)([1-6])$/.exec(line.tagName) ||
        /(?:^|\s)heading-h([1-6])(?:\s|$)/.exec(line.className);
      const tag = heading ? `h${Math.min(6, Number(heading[1]) + 1)}` : 'p';
      if (!line.querySelector('table,ul,ol,div,p,h1,h2,h3,h4,h5,h6')) {
        const replacement = document.createElement(tag);
        replacement.append(...line.childNodes);
        line.replaceWith(replacement);
      }
    }
    for (const item of copy.querySelectorAll('*')) {
      for (const attr of Array.from(item.attributes)) {
        if (!['href', 'rowspan', 'colspan', 'start'].includes(attr.name)) {
          item.removeAttribute(attr.name);
        } else if (attr.name === 'href') {
          try {
            const url = new URL(attr.value, location.href);
            if (['http:', 'https:'].includes(url.protocol)) item.setAttribute('href', url.href);
            else item.removeAttribute('href');
          } catch { item.removeAttribute('href'); }
        }
      }
    }
    return { html: copy.innerHTML, text: copy.textContent || '', imageCount, hasScreenshotCol };
  });
}

async function fetchOneArticle(page, item, timeoutMs, converter) {
  const response = await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  const landed = new URL(page.url());
  if (!response?.ok() || landed.origin !== ORIGIN || !new RegExp(`/content/${item.id}/?$`).test(landed.pathname)) {
    throw new Error(`页面无法访问 (HTTP ${response?.status() ?? '未知'})`);
  }
  const deadline = Date.now() + timeoutMs;
  let lastErr = '正文加载超时';

  while (Date.now() < deadline) {
    const frame = page.frames().find(f => {
      try {
        const u = new URL(f.url() || 'about:blank');
        return /(^|\.)larkoffice\.com$/.test(u.hostname) && /^\/(docx|wiki)\//.test(u.pathname);
      } catch { return false; }
    });
    if (frame) {
      try {
        const doc = await readDocxFromFrame(frame);
        if (doc?.root) {
          const parsed = parseDocx(doc.root, doc.records);
          return finalize(parsed.html, parsed.imageCount, parsed.hasScreenshotCol, page, item, converter);
        }
      } catch (e) { lastErr = e.message; }
      await frame.evaluate(() => {
        const root = document.querySelector('.docx-page-block');
        for (let el = root; el; el = el.parentElement) {
          if (el.scrollHeight > el.clientHeight + 50) el.scrollTop += el.clientHeight;
        }
      }).catch(() => {});
    } else {
      const native = await readNativeFromPage(page).catch(() => null);
      if (native?.text.trim()) {
        return finalize(native.html, native.imageCount, native.hasScreenshotCol, page, item, converter);
      }
    }
    await new Promise(r => setTimeout(r, 400));
  }
  throw new Error(lastErr);
}

async function finalize(html, imageCount, hasScreenshotCol, page, item, converter) {
  const body = cleanZeroWidth(converter.turndown(html))
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const plain = body.replace(/<[^>]+>/g, ' ').replace(/[#*|`>\-]/g, ' ');
  const chars = textLength(plain);
  const imgRefs = (body.match(IMG_REF_RE) || []).length;
  const titleEl = await page.locator('.knowledge-content-title').first().textContent({ timeout: 1200 }).catch(() => null);
  const updateEl = await page.locator('.knowledge-content-update-time span').first().textContent({ timeout: 1200 }).catch(() => null);
  const title = cleanZeroWidth(titleEl?.trim() || item.title).replace(/[\r\n]+/g, ' ');
  const updated = updateEl?.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?/)?.[0] || null;
  const contentHash = crypto.createHash('sha1').update(plain.replace(/\s+/g, '').slice(0, 1200)).digest('hex');
  return { title, updated, body, chars, imageCount, hasScreenshotCol, imgRefs, contentHash };
}

// 档位 1 质量门禁：优先 A0（绝对 0 图片）；仅在保底不足时允许 A1（极低图高密度纯规则）
function classifyArticle(article, item) {
  const minChars = RULE_SHORT_OK_RE.test(article.title) ? 350 : 500;
  if (!article.body || article.chars < minChars) {
    return { tier: 'REJECT', reason: `正文过短(${article.chars}字 < ${minChars})` };
  }
  if (article.hasScreenshotCol) {
    return { tier: 'REJECT', reason: '含示意图列' };
  }
  if (article.imageCount === 0 && article.imgRefs <= 2) {
    return { tier: 'A0_zero_image', reason: '绝对零图纯文' };
  }
  if (article.imageCount <= 2 && article.chars >= 2000 && article.imgRefs <= 3) {
    return { tier: 'A1_low_image_rule', reason: `高密度长文(${article.chars}字, 仅${article.imageCount}张非核心配图)` };
  }
  return { tier: 'REJECT', reason: `图片偏多或图文依赖(图=${article.imageCount}, 图引用=${article.imgRefs}, ${article.chars}字)` };
}

function buildMarkdown(item, article, tier) {
  const fields = {
    module: item.module,
    source_id: item.id,
    source_url: item.url,
    source_updated_at: article.updated,
    category_path: item.categoryPath || null,
    document_type: 'source_pure_text',
    quality_tier: tier,
    source_image_count: article.imageCount,
  };
  const header = Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
  return `---\n${header}\n---\n\n# ${article.title}\n\n${article.body}\n`;
}

async function atomicWrite(filepath, content) {
  const tmp = `${filepath}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, filepath);
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  if (options.onlyModule && !MODULES[options.onlyModule]) {
    throw new Error(`未知模块: ${options.onlyModule}`);
  }
  const targetModules = options.onlyModule ? [options.onlyModule] : Object.keys(MODULES);

  await fs.mkdir(options.output, { recursive: true });

  const globalSeenIds = new Set();
  const globalSeenHashes = new Set();
  const finalRecords = [];
  const rejectedSamples = [];
  const moduleSummary = {};

  // 单模块重跑时，保留其他已达标模块的落盘文件与报告记录，并载入去重集合
  if (options.onlyModule) {
    try {
      const prev = JSON.parse(await fs.readFile(path.join(options.output, 'report.json'), 'utf8'));
      for (const [m, info] of Object.entries(prev.modules || {})) {
        if (m !== options.onlyModule) moduleSummary[m] = info;
      }
      for (const rec of prev.results || []) {
        if (rec.module !== options.onlyModule) {
          finalRecords.push(rec);
          globalSeenIds.add(String(rec.id));
          try {
            const raw = await fs.readFile(path.join(options.output, rec.file), 'utf8');
            const body = raw.replace(/^---[\s\S]*?---\s*/, '');
            const plain = body.replace(/<[^>]+>/g, ' ').replace(/[#*|`>\-]/g, ' ');
            const h = crypto.createHash('sha1').update(plain.replace(/\s+/g, '').slice(0, 1200)).digest('hex');
            globalSeenHashes.add(h);
          } catch {}
        }
      }
    } catch {}
  }

  for (const mod of targetModules) {
    const dir = path.join(options.output, mod);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
  }

  const legacyIds = await readLegacySeedIds();
  const converter = makeCleanConverter();
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });

    for (const mod of targetModules) {
      const cfg = MODULES[mod];
      const candidates = await fetchModuleCandidates(mod, cfg, legacyIds.get(mod) || new Set(), globalSeenIds);
      const scanLimit = Math.min(candidates.length, options.maxScan);
      console.log(`\n=== 开始筛选模块 [${mod}]：目录候选 ${candidates.length} 篇（最多扫描 ${scanLimit} 篇），保底 ${cfg.minimum}，目标 ${cfg.target} ===`);

      const acceptedA0 = [];
      const fallbackA1 = [];
      let cursor = 0;
      let stopped = false;

      await Promise.all(Array.from({ length: options.concurrency }, async () => {
        while (!stopped) {
          const idx = cursor++;
          if (idx >= scanLimit) break;
          const item = candidates[idx];
          if (globalSeenIds.has(item.id)) continue;

          const page = await context.newPage();
          try {
            const article = await fetchOneArticle(page, item, options.timeoutMs, converter);
            if (globalSeenHashes.has(article.contentHash)) {
              rejectedSamples.push({ module: mod, id: item.id, title: item.title, reason: '与已入库正文重复' });
              continue;
            }
            const judge = classifyArticle(article, item);
            if (judge.tier === 'A0_zero_image') {
              if (acceptedA0.length < cfg.target) {
                globalSeenIds.add(item.id);
                globalSeenHashes.add(article.contentHash);
                acceptedA0.push({ item, article, tier: judge.tier });
                console.log(`[${mod}] +A0 (${acceptedA0.length}/${cfg.target}) ${item.id} | ${article.chars}字 | 0图 | ${article.title}`);
                if (acceptedA0.length >= cfg.target) stopped = true;
              }
            } else if (judge.tier === 'A1_low_image_rule') {
              fallbackA1.push({ item, article, tier: judge.tier });
              console.log(`[${mod}] ~A1备选(${fallbackA1.length}) ${item.id} | ${article.chars}字 | ${article.imageCount}图 | ${article.title}`);
            } else {
              rejectedSamples.push({ module: mod, id: item.id, title: article.title, reason: judge.reason });
            }
          } catch (err) {
            rejectedSamples.push({ module: mod, id: item.id, title: item.title, reason: err.message });
          } finally {
            await page.close();
          }
        }
      }));

      // 仅当 A0 绝对零图文档不足保底/目标时，按字数从高到低补入 A1 备选文档
      const chosen = [...acceptedA0];
      if (chosen.length < cfg.minimum && fallbackA1.length > 0) {
        fallbackA1.sort((a, b) => a.article.imageCount - b.article.imageCount || b.article.chars - a.article.chars);
        for (const cand of fallbackA1) {
          if (chosen.length >= cfg.minimum) break;
          if (globalSeenIds.has(cand.item.id) || globalSeenHashes.has(cand.article.contentHash)) continue;
          globalSeenIds.add(cand.item.id);
          globalSeenHashes.add(cand.article.contentHash);
          chosen.push(cand);
          console.log(`[${mod}] +A1补足 (${chosen.length}/${cfg.minimum}) ${cand.item.id} | ${cand.article.chars}字 | ${cand.article.imageCount}图 | ${cand.article.title}`);
        }
      }

      // 落盘本模块文档
      for (const entry of chosen) {
        const filename = `${entry.item.id}-${sanitizeFilename(entry.article.title)}.md`;
        const target = path.join(options.output, mod, filename);
        await atomicWrite(target, buildMarkdown(entry.item, entry.article, entry.tier));
        finalRecords.push({
          module: mod,
          id: entry.item.id,
          title: entry.article.title,
          url: entry.item.url,
          tier: entry.tier,
          chars: entry.article.chars,
          image_count: entry.article.imageCount,
          file: path.relative(options.output, target),
        });
      }

      const a0Count = chosen.filter(x => x.tier === 'A0_zero_image').length;
      const a1Count = chosen.filter(x => x.tier === 'A1_low_image_rule').length;
      moduleSummary[mod] = {
        minimum: cfg.minimum,
        target: cfg.target,
        total: chosen.length,
        a0_zero_image: a0Count,
        a1_low_image_rule: a1Count,
        scanned: Math.min(cursor, scanLimit),
        passed: chosen.length >= cfg.minimum,
      };
      console.log(`=== 模块 [${mod}] 完成：共 ${chosen.length} 篇（A0 零图 ${a0Count} 篇，A1 备选 ${a1Count} 篇），达标=${chosen.length >= cfg.minimum} ===`);
    }
  } finally {
    await browser.close();
  }

  const total = finalRecords.length;
  const totalA0 = finalRecords.filter(r => r.tier === 'A0_zero_image').length;
  const totalA1 = finalRecords.filter(r => r.tier === 'A1_low_image_rule').length;
  const passed = total >= 120 && Object.values(moduleSummary).every(m => m.passed);
  const report = {
    mode: 'pure_text_tier1',
    total,
    minimum: 120,
    total_a0_zero_image: totalA0,
    total_a1_low_image_rule: totalA1,
    passed,
    modules: moduleSummary,
    results: finalRecords,
    rejected_count: rejectedSamples.length,
    rejected_samples: rejectedSamples.slice(0, 80),
  };

  await atomicWrite(path.join(options.output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('\n=== 最终汇总 ===');
  console.log(JSON.stringify({ total, totalA0, totalA1, passed, modules: moduleSummary }, null, 2));
  process.exitCode = passed ? 0 : 1;
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
