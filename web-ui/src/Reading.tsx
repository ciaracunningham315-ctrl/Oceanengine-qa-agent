import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Evidence} from '../../shared/types';
import {businessText, displayMarkdown, evidenceMetadata} from './businessText';

type ReadingProps = {
  text: string;
  citations: Evidence[];
  onInspect?: (doc: string) => void;
  answer?: boolean;
};

export function Reading({text, citations, onInspect, answer = true}: ReadingProps) {
  return <Markdown remarkPlugins={[[remarkGfm, {singleTilde: false}]]} components={{
    a: ({href, children}) => {
      const source = href?.match(/^#source-(\d+)$/);
      const citation = source && citations[Number(source[1]) - 1];
      if (!citation) return <span>{children}</span>;
      return onInspect
        ? <button className="inline-citation" aria-label={'查看引用 ' + source[1]} onClick={() => onInspect(citation.doc_id)}>{children}</button>
        : <span className="inline-citation">{children}</span>;
    },
    img: ({alt}) => <span>{alt}</span>
  }}>{displayMarkdown(text, citations, answer)}</Markdown>;
}

export function CitationBody({item, citations}: {item: Evidence; citations: Evidence[]}) {
  const excerpts = item.excerpts?.length ? item.excerpts : [{quote: item.quote || item.text, section_path: item.section_path}];
  return <div className="citation-body">
    <small>{evidenceMetadata(item)}</small>
    {excerpts.map((excerpt, i) => {
      const section = Array.isArray(excerpt.section_path) ? excerpt.section_path.join(' / ') : excerpt.section_path;
      return <blockquote className="excerpt" key={i}>
        {section && <small>{businessText(section)}</small>}
        <div className="markdown"><Reading citations={citations} text={excerpt.quote || '此条资料没有附带原文片段。'} answer={false}/></div>
      </blockquote>;
    })}
    <details className="original-source">
      <summary>查看原文与资料编号</summary>
      <small>资料编号 · {item.doc_id}</small>
      {excerpts.map((excerpt, i) => <p key={i}>{excerpt.quote}</p>)}
    </details>
  </div>;
}
