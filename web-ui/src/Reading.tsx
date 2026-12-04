import {createContext, useContext} from 'react';
import Markdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Evidence} from '../../shared/types';
import {businessText, displayMarkdown, evidenceMetadata} from './businessText';

type ReadingProps = {
  text: string;
  citations: Evidence[];
  onInspect?: (doc: string) => void;
  answer?: boolean;
};

const ReadingSources = createContext<Pick<ReadingProps, 'citations' | 'onInspect'>>({citations: []});

const markdownComponents: Components = {
  a: function MarkdownLink({href, children}) {
    const {citations, onInspect} = useContext(ReadingSources);
    const source = href?.match(/^#source-(\d+)$/);
    const citation = source && citations[Number(source[1]) - 1];
    if (!citation) return <span>{children}</span>;
    return onInspect
      ? <button type="button" className="inline-citation" aria-label={'查看引用 ' + source[1]} onClick={() => onInspect(citation.doc_id)}>{children}</button>
      : <span className="inline-citation">{children}</span>;
  },
  img: ({alt}) => <span>{alt}</span>
};

export function Reading({text, citations, onInspect, answer = true}: ReadingProps) {
  return <ReadingSources.Provider value={{citations, onInspect}}>
    <Markdown remarkPlugins={[[remarkGfm, {singleTilde: false}]]} components={markdownComponents}>
      {displayMarkdown(text, citations, answer)}
    </Markdown>
  </ReadingSources.Provider>;
}

export function CitationBody({item, citations, excerptLimit}: {item: Evidence; citations: Evidence[]; excerptLimit?: number}) {
  const excerpts = item.excerpts?.length ? item.excerpts : [{quote: item.quote || item.text, section_path: item.section_path}];
  const shownExcerpts = excerptLimit === undefined ? excerpts : excerpts.slice(0, excerptLimit);
  return <div className="citation-body">
    <small>{evidenceMetadata(item)}</small>
    {shownExcerpts.map((excerpt, i) => {
      const section = Array.isArray(excerpt.section_path) ? excerpt.section_path.join(' / ') : excerpt.section_path;
      return <blockquote className="excerpt" key={i}>
        {section && <small>{businessText(section)}</small>}
        <div className="markdown"><Reading citations={citations} text={excerpt.quote || '此条资料没有附带原文片段。'} answer={false}/></div>
      </blockquote>;
    })}
    <details className="original-source">
      <summary>{shownExcerpts.length < excerpts.length ? `查看全部 ${excerpts.length} 段原文与资料编号` : '查看原文与资料编号'}</summary>
      <small>资料编号 · {item.doc_id}</small>
      {item.source_url?.startsWith('https://') && <p>
        <a href={item.source_url} target="_blank" rel="noreferrer">打开来源页面</a>
      </p>}
      {excerpts.map((excerpt, i) => <p key={i}>{excerpt.quote}</p>)}
    </details>
  </div>;
}
