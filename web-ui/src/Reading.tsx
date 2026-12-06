import {createContext, useContext} from 'react';
import Markdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Evidence} from '../../shared/types';
import {businessText, citationName, displayMarkdown, evidenceMetadata, statusLabels} from './businessText';
import {projects} from './client';
import {InlineCitationHover} from './components/motion';

type ReadingProps = {
  text: string;
  citations: Evidence[];
  onInspect?: (doc: string) => void;
  answer?: boolean;
};

const ReadingSources = createContext<Pick<ReadingProps, 'citations' | 'onInspect'>>({citations: []});

function resolveStatusTone(status?: string): 'active' | 'pending' | 'deprecated' {
  if (status === 'deprecated') return 'deprecated';
  if (status === 'pending_confirmation' || status === 'pending_update') return 'pending';
  return 'active';
}

function resolveHoverExcerpt(citation: Evidence): string | undefined {
  const raw = citation.excerpts?.find(item => item.quote)?.quote || citation.quote || citation.text || '';
  const cleaned = businessText(raw)
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

const markdownComponents: Components = {
  a: function MarkdownLink({href, children}) {
    const {citations, onInspect} = useContext(ReadingSources);
    const source = href?.match(/^#source-(\d+)$/);
    const citationIndex = source ? Number(source[1]) - 1 : -1;
    const citation = citationIndex >= 0 ? citations[citationIndex] : undefined;
    if (!citation || !source) {
      // 保留普通外部链接的安全打开方式
      if (href && /^https?:\/\//i.test(href)) {
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      }
      return <span>{children}</span>;
    }

    if (!onInspect) {
      return <span className="inline-citation tabular">{children}</span>;
    }

    const statusLabel = Object.hasOwn(statusLabels, citation.status)
      ? statusLabels[citation.status]
      : undefined;

    return (
      <InlineCitationHover
        label={source[1]}
        title={citationName(citation, citationIndex)}
        project={projects[citation.project_id]}
        statusLabel={statusLabel}
        statusTone={resolveStatusTone(citation.status)}
        date={citation.effective_date ? `生效 ${citation.effective_date}` : undefined}
        excerpt={resolveHoverExcerpt(citation)}
        onOpenDetail={() => onInspect(citation.doc_id)}
      />
    );
  },
  img: ({alt}) => <span>{alt}</span>,
};

export function Reading({text, citations, onInspect, answer = true}: ReadingProps) {
  return (
    <ReadingSources.Provider value={{citations, onInspect}}>
      <Markdown remarkPlugins={[[remarkGfm, {singleTilde: false}]]} components={markdownComponents}>
        {displayMarkdown(text, citations, answer)}
      </Markdown>
    </ReadingSources.Provider>
  );
}

export function CitationBody({
  item,
  citations,
  excerptLimit,
  hideMetadata = false,
}: {
  item: Evidence;
  citations: Evidence[];
  excerptLimit?: number;
  hideMetadata?: boolean;
}) {
  const excerpts = item.excerpts?.length
    ? item.excerpts
    : [{quote: item.quote || item.text, section_path: item.section_path}];
  const shownExcerpts = excerptLimit === undefined ? excerpts : excerpts.slice(0, excerptLimit);

  return (
    <div className="citation-body">
      {!hideMetadata && <small className="citation-meta-line">{evidenceMetadata(item)}</small>}
      {shownExcerpts.map((excerpt, i) => {
        const section = Array.isArray(excerpt.section_path) ? excerpt.section_path.join(' / ') : excerpt.section_path;
        return (
          <blockquote className="excerpt" key={i}>
            {section && <small className="excerpt-section">{businessText(section)}</small>}
            <div className="markdown">
              <Reading citations={citations} text={excerpt.quote || '此条资料没有附带原文片段。'} answer={false} />
            </div>
          </blockquote>
        );
      })}
      <details className="original-source">
        <summary>
          {shownExcerpts.length < excerpts.length
            ? `溯源编号与全部 ${excerpts.length} 段原文`
            : '溯源编号与完整原文'}
        </summary>
        <div className="original-source-body">
          <small className="source-id-chip tabular">资料编号 · {item.doc_id}</small>
          {item.source_url?.startsWith('https://') && (
            <p className="source-external">
              <a href={item.source_url} target="_blank" rel="noreferrer">
                打开原始来源页面
              </a>
            </p>
          )}
          {excerpts.map((excerpt, i) => (
            <p className="source-raw-excerpt" key={i}>
              {excerpt.quote}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}
